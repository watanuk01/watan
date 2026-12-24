/**
 * Restaurant Analytics & P&L Service
 *
 * Aggregates 100% live Firestore metrics per restaurant (or across all restaurants)
 * for Super Admin without any simulated or estimated figures:
 *   - EPOS Sales Revenue & Order Counts (`epos_events`)
 *   - Recipe-based Food Cost / COGS & Consumption (`epos_events` + `menu_items` + `inventory_items`)
 *   - Inventory Valuation (`restaurant_inventory` synced with CK master costs)
 *   - Purchases & Stock in Transit (`orders` + `purchase_orders`)
 *   - Recorded Wastage (`waste_events`)
 *   - Near-Expiry Batches (`inventory_batches`)
 *   - Unmapped EPOS Items (`epos_unmapped_items`)
 *   - Operating Expenses — Payroll, Utilities, Other Operating (`restaurant_expenses`) & Petty Cash (`petty_cash_purchases`)
 */

import {
    collection,
    doc,
    getDocs,
    addDoc,
    updateDoc,
    deleteDoc,
    query,
    where,
    orderBy,
    limit,
    Timestamp,
    serverTimestamp,
} from 'firebase/firestore';
import { db } from '../firebase';
import { createLondonDate, parseDateSafe } from '../utils/dateUtils';
import { resolveRestaurantIds } from './restaurantInventoryService';
import { MENU_CATEGORIES } from './menuService';
import { logAuditEvent } from './auditService';
import { fetchWatanStaffPayroll } from './watanstaffService';

const EPOS_EVENTS = 'epos_events';
const EPOS_UNMAPPED = 'epos_unmapped_items';
const REST_INVENTORY = 'restaurant_inventory';
const CK_ITEMS = 'inventory_items';
const MENU_ITEMS = 'menu_items';
const ORDERS = 'orders';
const PURCHASE_ORDERS = 'purchase_orders';
const WASTE_EVENTS = 'waste_events';
const BATCHES = 'inventory_batches';
const REST_EXPENSES = 'restaurant_expenses';
const PETTY_CASH = 'petty_cash_purchases';
const USERS = 'users';

export const EXPENSE_CATEGORIES = [
    {
        key: 'payroll',
        label: 'Payroll Expenses',
        subcategories: ['Wages', 'Employer NI', 'Pension', 'Bonuses / Overtime'],
        hint: 'Wages, Employer NI, Pension',
    },
    {
        key: 'utilities',
        label: 'Utilities Expenses',
        subcategories: ['Electricity', 'Gas', 'Water', 'Waste / Broadband'],
        hint: 'Electricity, Gas, Water',
    },
    {
        key: 'other',
        label: 'Other Operating Expenses',
        subcategories: ['Rent', 'Repairs & Maintenance', 'Cleaning', 'Insurance', 'Marketing', 'Other'],
        hint: 'Rent, repairs, cleaning, insurance...',
    },
];

export const ANALYTICS_DATE_PRESETS = [
    { id: 'today', label: 'Today' },
    { id: 'yesterday', label: 'Yesterday' },
    { id: 'this_week', label: 'This Week' },
    { id: 'last_week', label: 'Last Week' },
    { id: 'last_14d', label: 'Last 14 Days' },
    { id: 'this_month', label: 'This Month' },
    { id: 'last_month', label: 'Last Month' },
    { id: 'custom', label: 'Custom Range' },
];

const MENU_CAT_LABEL_MAP = MENU_CATEGORIES.reduce((acc, c) => {
    acc[c.value] = c.label;
    return acc;
}, {});

const IN_TRANSIT_STATUSES = new Set([
    'pending',
    'confirmed',
    'preparing',
    'ready_for_pickup',
    'assigned',
    'picked_up',
    'out_for_delivery',
    'in_transit',
]);

/** Extract London (UK) calendar date parts for a Date */
export const getLondonDateParts = (d = new Date()) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/London',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    }).formatToParts(d);
    const num = (t) => parseInt(parts.find(p => p.type === t)?.value || '0', 10);
    const weekday = parts.find(p => p.type === 'weekday')?.value || 'Mon';
    return { year: num('year'), month: num('month') - 1, day: num('day'), weekday };
};

export const getAnalyticsDateRange = (presetId, customFrom = '', customTo = '') => {
    const now = new Date();
    const { year, month, day, weekday } = getLondonDateParts(now);
    const todayEnd = createLondonDate(year, month, day, 23, 59, 59, 999);
    const dayIndexMap = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
    const dowFromMon = dayIndexMap[weekday] ?? 0;

    let from;
    let to = todayEnd;

    switch (presetId) {
        case 'today':
            from = createLondonDate(year, month, day, 0, 0, 0, 0);
            break;
        case 'yesterday':
            from = createLondonDate(year, month, day - 1, 0, 0, 0, 0);
            to = createLondonDate(year, month, day - 1, 23, 59, 59, 999);
            break;
        case 'this_week':
            from = createLondonDate(year, month, day - dowFromMon, 0, 0, 0, 0);
            break;
        case 'last_week':
            from = createLondonDate(year, month, day - dowFromMon - 7, 0, 0, 0, 0);
            to = createLondonDate(year, month, day - dowFromMon - 1, 23, 59, 59, 999);
            break;
        case 'last_14d':
            from = createLondonDate(year, month, day - 13, 0, 0, 0, 0);
            break;
        case 'this_month':
            from = createLondonDate(year, month, 1, 0, 0, 0, 0);
            break;
        case 'last_month': {
            const firstOfPrev = createLondonDate(year, month - 1, 1, 0, 0, 0, 0);
            const lastOfPrev = createLondonDate(year, month, 0, 23, 59, 59, 999);
            from = firstOfPrev;
            to = lastOfPrev;
            break;
        }
        case 'custom': {
            if (customFrom) {
                const [fy, fm, fd] = customFrom.split('-').map(Number);
                from = createLondonDate(fy, fm - 1, fd, 0, 0, 0, 0);
            } else {
                from = createLondonDate(year, month, day - 13, 0, 0, 0, 0);
            }
            if (customTo) {
                const [ty, tm, td] = customTo.split('-').map(Number);
                to = createLondonDate(ty, tm - 1, td, 23, 59, 59, 999);
            }
            break;
        }
        default:
            from = createLondonDate(year, month, day - 13, 0, 0, 0, 0);
    }

    const durationMs = Math.max(86400000, to.getTime() - from.getTime() + 1);
    const prevTo = new Date(from.getTime() - 1);
    const prevFrom = new Date(from.getTime() - durationMs);

    return { from, to, prevFrom, prevTo };
};

const toLondonDateKey = (date) => {
    const { year, month, day } = getLondonDateParts(date);
    return `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const toIsoWeekKey = (date) => {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
    return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
};

/** Fetch canonical list of managed & non-managed restaurants for the filter dropdown */
export const fetchAnalyticsRestaurants = async () => {
    const q = query(
        collection(db, USERS),
        where('role', 'in', ['restaurant_manager', 'restaurant_manager_non_managed'])
    );
    const snap = await getDocs(q);
    return snap.docs
        .map(d => {
            const u = d.data();
            const displayName = (u.restaurant_name || u.name || u.email || d.id).trim();
            return {
                id: d.id,
                restaurant_id: u.restaurant_id || d.id,
                name: displayName,
                role: u.role,
                email: u.email || '',
                status: u.status || 'active',
            };
        })
        .filter(r => r.status !== 'deleted')
        .sort((a, b) => a.name.localeCompare(b.name));
};

/** Build a set of known lowercase IDs/names for fast restaurant matching */
const buildRestaurantMatcher = async (restaurantId, restaurants) => {
    if (!restaurantId || restaurantId === 'all') {
        return { isAll: true, matches: () => true, aliasSet: new Set() };
    }
    const candidates = await resolveRestaurantIds(restaurantId).catch(() => [restaurantId]);
    const restObj = restaurants.find(r => r.id === restaurantId || r.restaurant_id === restaurantId);
    const aliasSet = new Set(candidates.map(x => String(x).toLowerCase().trim()));
    if (restObj) {
        aliasSet.add(String(restObj.id).toLowerCase().trim());
        if (restObj.restaurant_id) aliasSet.add(String(restObj.restaurant_id).toLowerCase().trim());
        if (restObj.name) aliasSet.add(String(restObj.name).toLowerCase().trim());
    }
    const matches = (docRestId, docRestName) => {
        const rid = (docRestId || '').toString().toLowerCase().trim();
        const rname = (docRestName || '').toString().toLowerCase().trim();
        if (rid && aliasSet.has(rid)) return true;
        if (rname && aliasSet.has(rname)) return true;
        return false;
    };
    return { isAll: false, matches, aliasSet };
};

/** Query EPOS events strictly within [fromDate, toDate], scoped if composite index exists */
const fetchEposInWindow = async (fromDate, toDate, restaurantId, aliasSet) => {
    // Expand Firestore query window by ±1 day on received_at to catch order_date boundary items, then filter strictly
    const qFrom = new Date(fromDate.getTime() - 86400000);
    const qTo = new Date(toDate.getTime() + 86400000);

    const runDateRangeQuery = async (scopedId) => {
        const constraints = [
            where('received_at', '>=', Timestamp.fromDate(qFrom)),
            where('received_at', '<=', Timestamp.fromDate(qTo)),
        ];
        if (scopedId) constraints.unshift(where('restaurant_id', '==', scopedId));
        const snap = await getDocs(query(collection(db, EPOS_EVENTS), ...constraints));
        return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    };

    let rawDocs = [];
    if (restaurantId && restaurantId !== 'all') {
        try {
            rawDocs = await runDateRangeQuery(restaurantId);
        } catch (err) {
            if (err.code === 'failed-precondition' || err.message?.includes('index')) {
                rawDocs = await runDateRangeQuery(null);
            } else {
                throw err;
            }
        }
    } else {
        rawDocs = await runDateRangeQuery(null);
    }

    return rawDocs.filter(ev => {
        if (restaurantId && restaurantId !== 'all') {
            const rid = (ev.restaurant_id || '').toLowerCase().trim();
            const rname = (ev.restaurant_name || '').toLowerCase().trim();
            if (!aliasSet.has(rid) && !aliasSet.has(rname)) return false;
        }
        const evDate = parseDateSafe(ev.order_date) || parseDateSafe(ev.received_at);
        return evDate && evDate >= fromDate && evDate <= toDate;
    });
};

// ══════════════════════════════════════════════════════════
// OPERATING EXPENSES CRUD (real records in restaurant_expenses)
// ══════════════════════════════════════════════════════════

export const addRestaurantExpense = async (payload) => {
    const ref = await addDoc(collection(db, REST_EXPENSES), {
        restaurant_id: payload.restaurant_id,
        restaurant_name: payload.restaurant_name || '',
        category: payload.category || 'other', // 'payroll' | 'utilities' | 'other'
        sub_category: payload.sub_category || '',
        amount: Number(payload.amount) || 0,
        expense_date: payload.expense_date instanceof Date
            ? Timestamp.fromDate(payload.expense_date)
            : Timestamp.fromDate(parseDateSafe(payload.expense_date) || new Date()),
        description: (payload.description || '').trim(),
        created_by: payload.created_by || '',
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
    });
    await logAuditEvent({
        action: 'restaurant_expense_added',
        category: 'finance',
        module: 'restaurant_analytics',
        entity_type: 'restaurant_expense',
        entity_id: ref.id,
        entity_label: `${payload.restaurant_name || payload.restaurant_id} — ${payload.category} (£${Number(payload.amount || 0).toFixed(2)})`,
        details: `Recorded £${Number(payload.amount || 0).toFixed(2)} ${payload.category} expense for ${payload.restaurant_name || payload.restaurant_id}`,
    });
    return ref.id;
};

export const updateRestaurantExpense = async (expenseId, payload) => {
    const patch = {
        ...payload,
        amount: payload.amount != null ? Number(payload.amount) : undefined,
        updated_at: serverTimestamp(),
    };
    if (payload.expense_date) {
        patch.expense_date = payload.expense_date instanceof Date
            ? Timestamp.fromDate(payload.expense_date)
            : Timestamp.fromDate(parseDateSafe(payload.expense_date) || new Date());
    }
    Object.keys(patch).forEach(k => patch[k] === undefined && delete patch[k]);
    await updateDoc(doc(db, REST_EXPENSES, expenseId), patch);
};

export const deleteRestaurantExpense = async (expenseId) => {
    await deleteDoc(doc(db, REST_EXPENSES, expenseId));
    await logAuditEvent({
        action: 'restaurant_expense_deleted',
        category: 'finance',
        module: 'restaurant_analytics',
        entity_type: 'restaurant_expense',
        entity_id: expenseId,
        entity_label: expenseId,
        details: `Deleted restaurant expense record ${expenseId}`,
    });
};

// ══════════════════════════════════════════════════════════
// MASTER ANALYTICS LOADER
// ══════════════════════════════════════════════════════════

export const fetchRestaurantAnalyticsData = async ({
    restaurantId = 'all',
    presetId = 'last_14d',
    customFrom = '',
    customTo = '',
    restaurantsList = null,
}) => {
    const restaurants = restaurantsList || await fetchAnalyticsRestaurants();
    const { from, to, prevFrom, prevTo } = getAnalyticsDateRange(presetId, customFrom, customTo);
    const { isAll, matches, aliasSet } = await buildRestaurantMatcher(restaurantId, restaurants);

    const ordersPromise = Promise.all([
        getDocs(query(collection(db, ORDERS), where('status', 'in', Array.from(IN_TRANSIT_STATUSES)))),
        getDocs(query(collection(db, ORDERS), where('delivered_at', '>=', Timestamp.fromDate(prevFrom)))),
        getDocs(query(collection(db, ORDERS), where('created_at', '>=', Timestamp.fromDate(prevFrom)))),
    ]).then(([transitSnap, delivSnap, createdSnap]) => {
        const seen = new Map();
        [transitSnap, delivSnap, createdSnap].forEach(s => s.docs.forEach(d => seen.set(d.id, d)));
        return { docs: Array.from(seen.values()) };
    }).catch(() => getDocs(collection(db, ORDERS)));

    const activeRestObjForWs = isAll
        ? null
        : restaurants.find(r => r.id === restaurantId || r.restaurant_id === restaurantId);

    // Fetch all required collections in parallel (strictly bounded windows)
    const [
        ckSnap,
        restInvSnap,
        menuSnap,
        ordersSnap,
        poSnap,
        wasteSnap,
        latestWasteSnap,
        unmappedSnap,
        batchesSnap,
        expensesSnap,
        pettyCashSnap,
        eposWindowEvents,
        watanstaffData,
    ] = await Promise.all([
        getDocs(collection(db, CK_ITEMS)),
        getDocs(collection(db, REST_INVENTORY)),
        getDocs(collection(db, MENU_ITEMS)),
        ordersPromise,
        getDocs(collection(db, PURCHASE_ORDERS)),
        getDocs(query(
            collection(db, WASTE_EVENTS),
            where('created_at', '>=', Timestamp.fromDate(prevFrom)),
            where('created_at', '<=', Timestamp.fromDate(to))
        )),
        getDocs(query(
            collection(db, WASTE_EVENTS),
            orderBy('created_at', 'desc'),
            limit(20)
        )).catch(() => ({ docs: [] })),
        getDocs(collection(db, EPOS_UNMAPPED)),
        getDocs(query(collection(db, BATCHES), where('status', '==', 'available'))),
        getDocs(collection(db, REST_EXPENSES)).catch(() => ({ docs: [] })),
        getDocs(collection(db, PETTY_CASH)).catch(() => ({ docs: [] })),
        fetchEposInWindow(prevFrom, to, restaurantId, aliasSet),
        fetchWatanStaffPayroll({
            isAllRestaurants: isAll,
            restaurantName: activeRestObjForWs?.name || '',
            from,
            to,
            prevFrom,
            prevTo,
        }),
    ]);

    // ── Lookup maps ──
    const ckById = {};
    ckSnap.docs.forEach(d => { ckById[d.id] = { id: d.id, ...d.data() }; });

    const restNameById = {};
    const canonicalRestByAlias = {};
    restaurants.forEach(r => {
        restNameById[r.id] = r.name;
        canonicalRestByAlias[r.id.toLowerCase()] = r;
        if (r.restaurant_id) canonicalRestByAlias[r.restaurant_id.toLowerCase()] = r;
        canonicalRestByAlias[r.name.toLowerCase()] = r;
    });

    const resolveCanonicalRestaurant = (rid, rname) => {
        const k1 = (rid || '').toLowerCase().trim();
        const k2 = (rname || '').toLowerCase().trim();
        return canonicalRestByAlias[k1] || canonicalRestByAlias[k2] || null;
    };

    const menuById = {};
    menuSnap.docs.forEach(d => { menuById[d.id] = { id: d.id, ...d.data() }; });

    // Live inventory valuation + item_id lookup per restaurant
    const liveInvCostByItemId = {};
    let inventoryValuation = 0;
    const stockedItemIds = new Set();

    restInvSnap.docs.forEach(d => {
        const inv = d.data();
        const ckMaster = inv.item_id ? ckById[inv.item_id] : null;
        const unitCost = ckMaster ? (Number(ckMaster.cost_price) || 0) : (Number(inv.cost_price) || 0);
        if (inv.item_id && liveInvCostByItemId[inv.item_id] == null) {
            liveInvCostByItemId[inv.item_id] = unitCost;
        }
        if (matches(inv.restaurant_id, inv.restaurant_name)) {
            const stock = Number(inv.current_stock) || 0;
            inventoryValuation += stock * unitCost;
            if (inv.item_id && stock > 0) stockedItemIds.add(inv.item_id);
        }
    });
    inventoryValuation = Math.round(inventoryValuation * 100) / 100;

    // ── Near-Expiry Batches (next 72h & 24h) ──
    const now = new Date();
    const in24h = new Date(now.getTime() + 24 * 3600000);
    const in72h = new Date(now.getTime() + 72 * 3600000);
    let nearExpiry3dCount = 0;
    let nearExpiry24hCount = 0;
    const nearExpiryBatchesList = [];

    batchesSnap.docs.forEach(d => {
        const b = d.data();
        if ((Number(b.remaining_qty) || 0) <= 0) return;
        const exp = parseDateSafe(b.expiry_date);
        if (!exp || exp < now || exp > in72h) return;
        // Scope by batch restaurant_id if set, or by whether selected restaurant carries that item_id in stock
        if (!isAll) {
            if (b.restaurant_id) {
                if (!matches(b.restaurant_id, b.restaurant_name)) return;
            } else if (b.item_id && !stockedItemIds.has(b.item_id)) {
                return;
            }
        }
        nearExpiry3dCount++;
        if (exp <= in24h) nearExpiry24hCount++;
        nearExpiryBatchesList.push({ id: d.id, ...b, expiry_date: exp });
    });

    // ── Unmapped EPOS Items ──
    let unmappedItemsCount = 0;
    const unmappedItemsList = [];
    unmappedSnap.docs.forEach(d => {
        const u = d.data();
        if (!matches(u.restaurant_id, u.restaurant_name)) return;
        unmappedItemsCount++;
        unmappedItemsList.push({ id: d.id, ...u });
    });

    // ── Orders: Purchases (Delivered) & Stock in Transit ──
    let currentPurchases = 0;
    let prevPurchases = 0;
    let stockInTransitValue = 0;
    let stockInTransitCount = 0;

    ordersSnap.docs.forEach(d => {
        const o = d.data();
        if (!matches(o.restaurant_id, o.restaurant_name)) return;
        const orderVal = Number(o.total ?? o.subtotal ?? 0) || 0;

        if (IN_TRANSIT_STATUSES.has(o.status)) {
            stockInTransitCount++;
            stockInTransitValue += orderVal;
        }
        if (o.status === 'delivered') {
            const dt = parseDateSafe(o.delivered_at) || parseDateSafe(o.created_at);
            if (!dt) return;
            if (dt >= from && dt <= to) currentPurchases += orderVal;
            else if (dt >= prevFrom && dt <= prevTo) prevPurchases += orderVal;
        }
    });

    // Restaurant-level Purchase Orders received
    poSnap.docs.forEach(d => {
        const p = d.data();
        if (!p.restaurant_id) return; // Skip CK supplier POs unless all/explicitly linked
        if (!matches(p.restaurant_id, p.restaurant_name)) return;
        if (p.status !== 'received' && p.status !== 'partially_received') return;
        const dt = parseDateSafe(p.received_at) || parseDateSafe(p.created_at);
        if (!dt) return;
        const val = Number(p.received_total ?? p.total_amount ?? 0) || 0;
        if (dt >= from && dt <= to) currentPurchases += val;
        else if (dt >= prevFrom && dt <= prevTo) prevPurchases += val;
    });

    // ── Waste Events (Current vs Previous Period & Daily Buckets) ──
    let currentWaste = 0;
    let prevWaste = 0;
    let currentWasteCount = 0;
    const dailyWasteMap = {};
    const wasteByRestMap = {};
    const wasteRecords = [];

    const matchWasteDoc = (w) => {
        if (!w || w.status === 'deleted') return false;
        if (w.location_type === 'central_kitchen' && !isAll) return false;
        if (!isAll && !matches(w.location_id, w.location_name)) return false;
        // For "All Restaurants", exclude central_kitchen waste unless restaurant-attributed
        if (isAll && w.location_type !== 'restaurant') return false;
        return true;
    };

    wasteSnap.docs.forEach(d => {
        const w = d.data();
        if (!matchWasteDoc(w)) return;

        const dt = parseDateSafe(w.created_at);
        if (!dt) return;
        const val = Number(w.total_value ?? w.estimated_value ?? 0) || 0;

        if (dt >= from && dt <= to) {
            currentWaste += val;
            currentWasteCount++;
            const dk = toLondonDateKey(dt);
            dailyWasteMap[dk] = (dailyWasteMap[dk] || 0) + val;

            const canon = resolveCanonicalRestaurant(w.location_id, w.location_name);
            const rKey = canon?.id || (w.location_name || w.location_id || 'Other');
            wasteByRestMap[rKey] = (wasteByRestMap[rKey] || 0) + val;
            wasteRecords.push({
                id: d.id,
                item_name: w.item_name || 'Unknown Item',
                location_name: canon?.name || w.location_name || 'Unknown',
                category: w.category || 'other',
                quantity: Number(w.quantity) || 0,
                item_unit: w.item_unit || '',
                total_value: val,
                created_at: dt,
            });
        } else if (dt >= prevFrom && dt <= prevTo) {
            prevWaste += val;
        }
    });
    wasteRecords.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));

    let lastWasteEvent = null;
    for (const d of (latestWasteSnap?.docs || [])) {
        const w = d.data();
        if (!matchWasteDoc(w)) continue;
        const dt = parseDateSafe(w.created_at);
        if (!dt) continue;
        const canon = resolveCanonicalRestaurant(w.location_id, w.location_name);
        lastWasteEvent = {
            dateText: dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
            locationName: canon?.name || w.location_name || 'Restaurant',
            itemName: w.item_name || '',
            value: Number(w.total_value ?? w.estimated_value ?? 0) || 0,
        };
        break;
    }

    // ── Operating Expenses (`restaurant_expenses` + restaurant-scoped `petty_cash_purchases`) ──
    let payrollExp = 0;
    let utilitiesExp = 0;
    let otherExp = 0;
    let prevTotalExp = 0;
    const prevExpByCat = { payroll: 0, utilities: 0, other: 0 };
    const dailyExpMap = {};
    const expenseRecordsCurrent = [];

    expensesSnap.docs.forEach(d => {
        const ex = d.data();
        if (!matches(ex.restaurant_id, ex.restaurant_name)) return;
        const dt = parseDateSafe(ex.expense_date) || parseDateSafe(ex.created_at);
        if (!dt) return;
        const amt = Number(ex.amount) || 0;
        const cat = ['payroll', 'utilities', 'other'].includes(ex.category) ? ex.category : 'other';

        if (dt >= from && dt <= to) {
            if (cat === 'payroll') payrollExp += amt;
            else if (cat === 'utilities') utilitiesExp += amt;
            else otherExp += amt;

            const dk = toLondonDateKey(dt);
            dailyExpMap[dk] = (dailyExpMap[dk] || 0) + amt;

            const canon = resolveCanonicalRestaurant(ex.restaurant_id, ex.restaurant_name);
            expenseRecordsCurrent.push({
                id: d.id,
                ...ex,
                restaurant_name: canon?.name || ex.restaurant_name || ex.restaurant_id,
                expense_date: dt,
                amount: amt,
                category: cat,
                source: 'expense',
            });
        } else if (dt >= prevFrom && dt <= prevTo) {
            prevTotalExp += amt;
            prevExpByCat[cat] += amt;
        }
    });

    // Include restaurant-specific petty cash purchases into Other Operating if linked to a restaurant
    pettyCashSnap.docs.forEach(d => {
        const pc = d.data();
        const pcRestId = pc.restaurant_id || '';
        const pcRestName = pc.customer?.restaurant_name || pc.restaurant_name || '';
        if (!pcRestId && pcRestName.toLowerCase().includes('central kitchen')) return;
        if (!matches(pcRestId, pcRestName)) return;
        if (!pcRestId && isAll) return;

        const dt = parseDateSafe(pc.invoice_date) || parseDateSafe(pc.created_at);
        if (!dt) return;
        const amt = Number(pc.grand_total ?? pc.total ?? 0) || 0;
        if (amt <= 0) return;

        if (dt >= from && dt <= to) {
            otherExp += amt;
            const dk = toLondonDateKey(dt);
            dailyExpMap[dk] = (dailyExpMap[dk] || 0) + amt;
            expenseRecordsCurrent.push({
                id: `pc_${d.id}`,
                restaurant_id: pcRestId,
                restaurant_name: pcRestName || 'Restaurant',
                category: 'other',
                sub_category: `Petty Cash (${pc.payment_method || 'Cash'})`,
                description: pc.invoice_number ? `Petty Cash ${pc.invoice_number}` : 'Petty Cash Purchase',
                expense_date: dt,
                amount: amt,
                source: 'petty_cash',
                readOnly: true,
            });
        } else if (dt >= prevFrom && dt <= prevTo) {
            prevTotalExp += amt;
            prevExpByCat.other += amt;
        }
    });

    // Merge live WatanStaff attendance-based payroll into Payroll Expenses & daily chart buckets
    if (watanstaffData?.connected && !watanstaffData.needsAuth) {
        payrollExp += Number(watanstaffData.totalPay) || 0;
        prevExpByCat.payroll += Number(watanstaffData.prevTotalPay) || 0;
        prevTotalExp += Number(watanstaffData.prevTotalPay) || 0;
        Object.entries(watanstaffData.dailyPayrollMap || {}).forEach(([dk, val]) => {
            dailyExpMap[dk] = (dailyExpMap[dk] || 0) + (Number(val) || 0);
        });
    }

    const totalOperatingExpenses = payrollExp + utilitiesExp + otherExp;

    // ── EPOS Sales, Recipe Food Cost, Consumption Cost, Category Breakdown, Daily/Weekly Trends ──
    let currentSales = 0;
    let currentFoodCost = 0;
    let currentStockConsumption = 0;
    let currentEposOrders = 0;
    let prevSales = 0;
    let prevFoodCost = 0;

    const dailySeriesMap = {};
    const categoryCostMap = {};
    const locationMap = {};
    const weeklyLocationTrendMap = {}; // weekKey -> { week, [locName]: { sales, cost } }

    // Pre-seed daily buckets for clean continuous charts in [from, to]
    const totalDays = Math.min(92, Math.max(1, Math.ceil((to.getTime() - from.getTime()) / 86400000)));
    for (let i = 0; i < totalDays; i++) {
        const dt = new Date(from.getTime() + i * 86400000);
        const dk = toLondonDateKey(dt);
        if (!dailySeriesMap[dk]) {
            dailySeriesMap[dk] = { dateKey: dk, label: dk.slice(5), sales: 0, foodCost: 0 };
        }
    }

    for (const ev of eposWindowEvents) {
        const evDate = parseDateSafe(ev.order_date) || parseDateSafe(ev.received_at);
        if (!evDate) continue;

        const isCurrent = evDate >= from && evDate <= to;
        const isPrev = evDate >= prevFrom && evDate <= prevTo;
        if (!isCurrent && !isPrev) continue;

        const results = ev.processing_result?.results || [];
        let evSales = 0;
        let evFoodCost = 0;
        let evConsumption = 0;

        for (const r of results) {
            if (r.status !== 'processed') continue;
            const qtySold = Number(r.quantity_sold) || 0;
            if (qtySold <= 0) continue;

            const mi = r.menu_item_id ? menuById[r.menu_item_id] : null;
            const portionName = (r.portion || '').toLowerCase().trim();
            const matchedPortion = mi?.portions?.find(p => (p.name || '').toLowerCase().trim() === portionName) || mi?.portions?.[0];

            const unitSell = r.portion_selling_price != null
                ? Number(r.portion_selling_price)
                : (Number(matchedPortion?.selling_price) || 0);
            const unitCost = matchedPortion?.cost_price != null
                ? Number(matchedPortion.cost_price)
                : (Number(r.portion_cost_price) || 0);

            const lineSales = unitSell * qtySold;
            const lineCost = unitCost * qtySold;
            evSales += lineSales;
            evFoodCost += lineCost;

            let lineConsumption = 0;
            for (const d of (r.deductions || [])) {
                const req = Number(d.required) || 0;
                const invCost = (d.item_id && liveInvCostByItemId[d.item_id] != null)
                    ? liveInvCostByItemId[d.item_id]
                    : (d.item_id && ckById[d.item_id] ? (Number(ckById[d.item_id].cost_price) || 0) : (Number(d.cost_price) || 0));
                lineConsumption += req * invCost;
            }
            evConsumption += lineConsumption > 0 ? lineConsumption : lineCost;

            if (isCurrent) {
                const rawCat = r.menu_item_category || mi?.category || 'other';
                const catLabel = MENU_CAT_LABEL_MAP[rawCat] || rawCat.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
                if (!categoryCostMap[catLabel]) categoryCostMap[catLabel] = { category: catLabel, foodCost: 0, sales: 0 };
                categoryCostMap[catLabel].foodCost += lineCost;
                categoryCostMap[catLabel].sales += lineSales;
            }
        }

        // If event only had order_total and no processed result selling prices
        if (evSales === 0 && Number(ev.order_total) > 0 && results.length === 0) {
            evSales = Number(ev.order_total) || 0;
        }

        if (isCurrent) {
            currentEposOrders++;
            currentSales += evSales;
            currentFoodCost += evFoodCost;
            currentStockConsumption += evConsumption;

            const dk = toLondonDateKey(evDate);
            if (!dailySeriesMap[dk]) dailySeriesMap[dk] = { dateKey: dk, label: dk.slice(5), sales: 0, foodCost: 0 };
            dailySeriesMap[dk].sales += evSales;
            dailySeriesMap[dk].foodCost += evFoodCost;

            const canon = resolveCanonicalRestaurant(ev.restaurant_id, ev.restaurant_name);
            const locKey = canon?.id || ev.restaurant_id || ev.restaurant_name || 'Unknown';
            const locName = canon?.name || ev.restaurant_name || ev.restaurant_id || 'Unknown';

            if (!locationMap[locKey]) {
                locationMap[locKey] = {
                    id: locKey,
                    name: locName,
                    orders: 0,
                    totalSales: 0,
                    ingredientCost: 0,
                    wastage: wasteByRestMap[locKey] || 0,
                };
            }
            locationMap[locKey].orders++;
            locationMap[locKey].totalSales += evSales;
            locationMap[locKey].ingredientCost += evFoodCost;

            const wk = totalDays <= 14 ? dk.slice(5) : toIsoWeekKey(evDate);
            if (!weeklyLocationTrendMap[wk]) weeklyLocationTrendMap[wk] = { period: wk, _locations: {} };
            if (!weeklyLocationTrendMap[wk]._locations[locName]) {
                weeklyLocationTrendMap[wk]._locations[locName] = { sales: 0, cost: 0 };
            }
            weeklyLocationTrendMap[wk]._locations[locName].sales += evSales;
            weeklyLocationTrendMap[wk]._locations[locName].cost += evFoodCost;
        } else if (isPrev) {
            prevSales += evSales;
            prevFoodCost += evFoodCost;
        }
    }

    // Also include restaurants with wastage only (0 EPOS orders) in locationMap
    Object.entries(wasteByRestMap).forEach(([rKey, wVal]) => {
        if (!locationMap[rKey]) {
            locationMap[rKey] = {
                id: rKey,
                name: restNameById[rKey] || rKey,
                orders: 0,
                totalSales: 0,
                ingredientCost: 0,
                wastage: wVal,
            };
        }
    });

    // ── Computed Metrics & Deltas ──
    const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const pctDelta = (curr, prev) => {
        if (!prev || prev === 0) return null;
        return Math.round(((curr - prev) / prev) * 1000) / 10;
    };

    const foodCostPct = currentSales > 0 ? (currentFoodCost / currentSales) * 100 : 0;
    const prevFoodCostPct = prevSales > 0 ? (prevFoodCost / prevSales) * 100 : 0;
    const grossProfitBeforeWaste = currentSales - currentFoodCost; // Photo 2 & 3 Gross Profit
    const overviewGrossProfit = currentSales - currentFoodCost - currentWaste; // Photo 1 "Sales - food cost - wastage"
    const grossMarginPct = currentSales > 0 ? (grossProfitBeforeWaste / currentSales) * 100 : 0;
    const prevGrossProfit = prevSales - prevFoodCost;
    const prevGrossMarginPct = prevSales > 0 ? (prevGrossProfit / prevSales) * 100 : 0;

    const netOperatingProfit = grossProfitBeforeWaste - totalOperatingExpenses - currentWaste;
    const prevNetOperatingProfit = prevGrossProfit - prevTotalExp - prevWaste;
    const netOperatingMarginPct = currentSales > 0 ? (netOperatingProfit / currentSales) * 100 : 0;
    const wastagePctOfSales = currentSales > 0 ? (currentWaste / currentSales) * 100 : 0;
    const avgOrderValue = currentEposOrders > 0 ? currentSales / currentEposOrders : 0;

    // ── Build Daily Series for Financials Charts (Photos 4 & 5) ──
    const dailyChartData = Object.values(dailySeriesMap)
        .sort((a, b) => a.dateKey.localeCompare(b.dateKey))
        .map(d => {
            const wastage = dailyWasteMap[d.dateKey] || 0;
            const opEx = dailyExpMap[d.dateKey] || 0;
            const gp = d.sales - d.foodCost;
            const opProfit = gp - opEx - wastage;
            return {
                dateKey: d.dateKey,
                label: d.label,
                sales: round2(d.sales),
                foodCost: round2(d.foodCost),
                grossProfit: round2(gp),
                operatingExpenses: round2(opEx),
                operatingProfit: round2(opProfit),
                wastage: round2(wastage),
            };
        });

    // ── Profitability Location Breakdown & Margin Trend (Photo 2) ──
    const locationRows = Object.values(locationMap)
        .map(loc => {
            const gp = loc.totalSales - loc.ingredientCost;
            const gmPct = loc.totalSales > 0 ? (gp / loc.totalSales) * 100 : 0;
            const fcPct = loc.totalSales > 0 ? (loc.ingredientCost / loc.totalSales) * 100 : 0;
            return {
                ...loc,
                totalSales: round2(loc.totalSales),
                ingredientCost: round2(loc.ingredientCost),
                grossProfit: round2(gp),
                grossMarginPct: Math.round(gmPct * 10) / 10,
                foodCostPct: Math.round(fcPct * 10) / 10,
                wastage: round2(loc.wastage),
            };
        })
        .sort((a, b) => b.totalSales - a.totalSales);

    const trendLocations = locationRows.slice(0, 8).map(l => l.name);
    const marginTrendData = Object.keys(weeklyLocationTrendMap)
        .sort()
        .map(period => {
            const row = { period };
            trendLocations.forEach(locName => {
                const entry = weeklyLocationTrendMap[period]._locations[locName];
                if (entry && entry.sales > 0) {
                    row[locName] = Math.round(((entry.sales - entry.cost) / entry.sales) * 1000) / 10;
                }
            });
            return row;
        });

    // ── Expense Category Distribution Donut (Photo 4) ──
    const expenseDistribution = [
        { name: 'Payroll', value: round2(payrollExp), color: '#6366f1' },
        { name: 'Utilities', value: round2(utilitiesExp), color: '#0ea5e9' },
        { name: 'Other Operating', value: round2(otherExp), color: '#f59e0b' },
        { name: 'Wastage', value: round2(currentWaste), color: '#ef4444' },
    ].filter(x => x.value > 0);

    // ── Food Cost by Menu Category Table (Photo 5 — strictly from real EPOS + recipes) ──
    const categoryRows = Object.values(categoryCostMap)
        .map(c => ({
            category: c.category,
            foodCost: round2(c.foodCost),
            sales: round2(c.sales),
            shareOfFoodCost: currentFoodCost > 0 ? Math.round((c.foodCost / currentFoodCost) * 1000) / 10 : 0,
            pctOfTotalSales: currentSales > 0 ? Math.round((c.foodCost / currentSales) * 1000) / 10 : 0,
        }))
        .sort((a, b) => b.foodCost - a.foodCost);

    const activeRestaurantObj = isAll
        ? null
        : restaurants.find(r => r.id === restaurantId || r.restaurant_id === restaurantId);

    return {
        meta: {
            restaurantId,
            restaurantName: isAll ? 'All Restaurants' : (activeRestaurantObj?.name || restaurantId),
            from,
            to,
            prevFrom,
            prevTo,
            eposEventsMatched: currentEposOrders,
        },
        overview: {
            foodCostPct: Math.round(foodCostPct * 10) / 10,
            foodCostPctDiff: Math.round((foodCostPct - prevFoodCostPct) * 10) / 10,
            targetFoodCostPct: 30,
            onTarget: foodCostPct <= 30,
            totalEposSales: round2(currentSales),
            eposOrdersCount: currentEposOrders,
            salesDeltaPct: pctDelta(currentSales, prevSales),
            totalPurchases: round2(currentPurchases),
            purchasesDeltaAmount: round2(currentPurchases - prevPurchases),
            foodCost: round2(currentFoodCost),
            inventoryValuation,
            stockConsumption: round2(currentStockConsumption),
            wastageValue: round2(currentWaste),
            wasteEventsCount: currentWasteCount,
            lastWasteEvent,
            wasteRecords,
            wastagePctOfSales: Math.round(wastagePctOfSales * 10) / 10,
            wastageDeltaAmount: round2(currentWaste - prevWaste),
            grossProfit: round2(overviewGrossProfit),
            grossMarginAfterWastePct: currentSales > 0 ? Math.round((overviewGrossProfit / currentSales) * 1000) / 10 : 0,
            nearExpiry3dCount,
            nearExpiry24hCount,
            nearExpiryBatchesList,
            stockInTransitValue: round2(stockInTransitValue),
            stockInTransitCount,
            unmappedItemsCount,
            unmappedItemsList,
        },
        profitability: {
            totalSales: round2(currentSales),
            ingredientCost: round2(currentFoodCost),
            grossProfit: round2(grossProfitBeforeWaste),
            avgGrossMarginPct: Math.round(grossMarginPct * 10) / 10,
            locationRows,
            trendLocations,
            marginTrendData,
        },
        financials: {
            totalSales: round2(currentSales),
            eposOrdersCount: currentEposOrders,
            avgOrderValue: round2(avgOrderValue),
            salesDeltaPct: pctDelta(currentSales, prevSales),
            foodCostCogs: round2(currentFoodCost),
            foodCostPct: Math.round(foodCostPct * 10) / 10,
            foodCostPctDelta: Math.round((foodCostPct - prevFoodCostPct) * 10) / 10,
            grossProfit: round2(grossProfitBeforeWaste),
            grossMarginPct: Math.round(grossMarginPct * 10) / 10,
            grossMarginDelta: Math.round((grossMarginPct - prevGrossMarginPct) * 10) / 10,
            payrollExpenses: round2(payrollExp),
            payrollDeltaPct: pctDelta(payrollExp, prevExpByCat.payroll),
            watanstaff: watanstaffData,
            utilitiesExpenses: round2(utilitiesExp),
            utilitiesDeltaPct: pctDelta(utilitiesExp, prevExpByCat.utilities),
            otherOperatingExpenses: round2(otherExp),
            otherDeltaPct: pctDelta(otherExp, prevExpByCat.other),
            foodWastageCost: round2(currentWaste),
            wasteEventsCount: currentWasteCount,
            lastWasteEvent,
            wastagePctOfSales: Math.round(wastagePctOfSales * 100) / 100,
            wastagePctDelta: currentSales > 0 && prevSales > 0
                ? Math.round((wastagePctOfSales - (prevWaste / prevSales) * 100) * 10) / 10
                : null,
            totalOperatingExpenses: round2(totalOperatingExpenses),
            opExDeltaPct: pctDelta(totalOperatingExpenses, prevTotalExp),
            netOperatingProfit: round2(netOperatingProfit),
            netOperatingMarginPct: Math.round(netOperatingMarginPct * 10) / 10,
            netProfitDeltaPct: pctDelta(netOperatingProfit, prevNetOperatingProfit),
            dailyChartData,
            expenseDistribution,
            categoryRows,
            expenseRecords: expenseRecordsCurrent.sort((a, b) => (b.expense_date || 0) - (a.expense_date || 0)),
        },
    };
};
