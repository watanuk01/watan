/**
 * Analytics Service — v2 with date/restaurant filter support
 * All client-side aggregation over Firestore collections:
 *   orders, inventory_items, inventory_batches, waste_events
 *
 * Filter object: { dateFrom: Date, dateTo: Date, restaurantId?: string, restaurantName?: string }
 */

import { collection, getDocs, query, where, Timestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { cachedQuery, getCachedData, setCachedData, invalidateCache } from '../utils/queryCache';

export const formatCurrency = (n) =>
    `£${Number(n || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// ─── Date helpers ───
export const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const startOfWeek = () => {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - d.getDay()); return d;
};
export const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); d.setHours(0, 0, 0, 0); return d; };
export const endOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; };

export const toDate = (ts) => {
    if (!ts) return null;
    if (ts.toDate) return ts.toDate();
    if (ts instanceof Date) return ts;
    return new Date(ts);
};

/**
 * Preset filter presets
 * Returns { label, dateFrom, dateTo }
 */
export const DATE_PRESETS = [
    { id: 'today', label: 'Today', days: 0 },
    { id: 'yesterday', label: 'Yesterday', days: 1 },
    { id: '7d', label: 'Last 7 Days', days: 7 },
    { id: '15d', label: 'Last 15 Days', days: 15 },
    { id: '30d', label: 'Last 30 Days', days: 30 },
    { id: 'custom', label: 'Custom', days: null },
];

export const getPresetDates = (presetId) => {
    const today = new Date();
    const from = startOfDay(today);
    switch (presetId) {
        case 'today': return { dateFrom: from, dateTo: endOfDay(today) };
        case 'yesterday': {
            const y = daysAgo(1);
            return { dateFrom: startOfDay(y), dateTo: endOfDay(y) };
        }
        case '7d': return { dateFrom: daysAgo(7), dateTo: endOfDay(today) };
        case '15d': return { dateFrom: daysAgo(15), dateTo: endOfDay(today) };
        case '30d':
        default: return { dateFrom: daysAgo(30), dateTo: endOfDay(today) };
    }
};

// ════════════════════════════════════════════════════════
// CORE DATA FETCHERS (cached + windowed per session)
// ════════════════════════════════════════════════════════
let _restaurantListCache = null;
const _windowInflight = new Map();

export const clearCache = () => {
    _restaurantListCache = null;
    _windowInflight.clear();
    invalidateCache('analytics');
};

export const resolveVendorName = (data) => {
    if (!data) return null;
    let name = null;

    if (typeof data.vendor === 'string') name = data.vendor;
    else if (data.vendor && typeof data.vendor === 'object') name = data.vendor.name || data.vendor.label || data.vendor.vendor_name;

    if (!name && typeof data.vendor_name === 'string') name = data.vendor_name;
    if (!name && typeof data.supplier_name === 'string') name = data.supplier_name;
    if (!name && typeof data.supplier === 'string') name = data.supplier;
    else if (!name && data.supplier && typeof data.supplier === 'object') name = data.supplier.name || data.supplier.label;

    if (!name && data.vendorDetails) {
        name = typeof data.vendorDetails === 'object' ? (data.vendorDetails.name || data.vendorDetails.vendor_name) : data.vendorDetails;
    }
    if (!name && data.supplierDetails) {
        name = typeof data.supplierDetails === 'object' ? (data.supplierDetails.name || data.supplierDetails.supplier_name) : data.supplierDetails;
    }

    if (!name && data.items && Array.isArray(data.items) && data.items.length > 0) {
        for (const item of data.items) {
            if (typeof item.vendor === 'string') { name = item.vendor; break; }
            if (item.vendor && typeof item.vendor === 'object' && item.vendor.name) { name = item.vendor.name; break; }
            if (item.vendor_name) { name = item.vendor_name; break; }
            if (item.supplier) { name = typeof item.supplier === 'string' ? item.supplier : item.supplier.name; break; }
        }
    }

    if (!name) return null;
    const str = String(name).trim();
    const lower = str.toLowerCase();

    // Exclude internal non-vendor names
    if (!str || lower.includes('central kitchen') || ['unknown', 'n/a', 'none', 'null', 'undefined'].includes(lower)) {
        return null;
    }

    // Capitalize vendor names cleanly (e.g. 'atlantic' -> 'Atlantic', 'pickstock' -> 'Pickstock')
    return str.charAt(0).toUpperCase() + str.slice(1);
};

// Detects primary animal/meat classification for cuts, portions, and cooked items.
export const detectMeatType = (row) => {
    if (!row) return null;
    const text = (typeof row === 'string'
        ? row
        : `${row.cut_name || ''} ${row.item_name || row.name || ''} ${row.category_name || row.category || ''} ${row.species || ''} ${row.animal_type || ''} ${row.meat_type || ''}`
    ).toLowerCase();

    if (/mutton/.test(text)) return 'Mutton';
    if (/lamb|sheep|hindshank|handshank|backstrp|backstrap|cannon|saddle|rack|maicha|paya|nehari|nihari|chops/.test(text)) return 'Lamb';
    if (/chicken|poultry|wings|thigh|drumstick|boti|tikka/.test(text)) return 'Chicken';
    if (/beef|cow|steak|veal|brisket|sirloin|ribeye|rump/.test(text)) return 'Beef';
    if (/goat/.test(text)) return 'Goat';
    if (/fish|prawn|salmon|cod|seafood/.test(text)) return 'Seafood';
    if (/\bfat\b/.test(text)) return 'Fat';
    return null;
};

// A few legacy inventory records were saved as raw_meat although they are
// grocery ingredients. They must not be included in a meat-flow report.
const isKnownNonMeatFood = (item) => /\b(channa|chickpea|chickpeas)\b/i
    .test(String(item?.item_name || item?.name || item?.cut_name || ''));

// Groups raw meat into a human-readable type for the operational meat-flow report.
export const getMeatType = (row = {}) => {
    const detected = detectMeatType(row);
    if (detected) return detected;

    const fallback = typeof row === 'string' ? row : (row.category_name || row.category || row.item_name || row.cut_name);
    if (fallback && !['raw meat', 'meat', 'uncategorized', 'general', 'other raw meat'].includes(String(fallback).toLowerCase().trim())) {
        return fallback;
    }
    return 'Raw Meat (General)';
};

/**
 * Checks whether an item, batch, or PO line is raw meat.
 * Cross-references category, item master list, parent documents, and naming.
 */
export const isRawMeat = (item, parentDoc = null, itemMap = null) => {
    if (!item) return false;
    if (isKnownNonMeatFood(item)) return false;
    const masterCandidate = itemMap?.get(item.item_id || item.id);
    if (isKnownNonMeatFood(masterCandidate)) return false;
    const itType = String(item.item_type || item.type || '').toLowerCase().trim();
    if (itType === 'raw_meat') return true;
    if (itType === 'cooked_meat') return false;

    if (parentDoc?.is_butcher_po || parentDoc?.is_butcher_inventory || item.is_butcher_po || item.is_butcher_inventory) return true;
    if (parentDoc?.po_number && String(parentDoc.po_number).startsWith('MPO')) return true;

    const cat = String(item.category_name || item.category || '').toLowerCase().trim();
    if (cat.includes('raw meat') || cat === 'raw_meat' || cat === 'meat') return true;

    const itemId = item.item_id || item.id;
    if (itemId && itemMap && itemMap.has(itemId)) {
        const master = itemMap.get(itemId);
        if (isKnownNonMeatFood(master)) return false;
        const mType = String(master.item_type || master.type || '').toLowerCase().trim();
        if (mType === 'raw_meat') return true;
        const mCat = String(master.category_name || master.category || '').toLowerCase().trim();
        if (mCat.includes('raw meat') || mCat === 'meat') return true;
    }

    const name = String(item.item_name || item.name || item.cut_name || '').toLowerCase().trim();
    if (/lamb|mutton|chicken|beef|goat|carcass|veal|steer|heifer|hindshank|handshank|backstrp|backstrap|cannon|shank|chop|rib|loin|saddle|shoulder|leg|neck|breast|flank|tenderloin|sirloin|rump|mince|keema/.test(name)) {
        if (/cooked|fried|grilled|shawarma|wrap|burger|biryani|curry|box|meal/.test(name)) return false;
        return true;
    }

    return false;
};

/**
 * Procurement -> CK orders -> live batch balance, grouped by meat type.
 * Accurately supports Date range, Restaurant, Vendor, and Meat Type filters.
 */
export const fetchMeatFlowAnalytics = async (filters = {}) => {
    try {
        const [purchaseOrders, orders, batches, inventoryItems, eposEvents] = await Promise.all([
            getPurchaseOrders(),
            getOrders(),
            getBatches(),
            getInventoryItems(),
            getEpos(filters),
        ]);

    const itemMap = new Map((inventoryItems || []).map(item => [item.id, item]));
    const batchById = new Map((batches || []).map(batch => [batch.id, batch]));
    const poById = new Map((purchaseOrders || []).map(po => [po.id, po]));

    const normalize = str => String(str || '').toLowerCase().trim();

    const inRange = (dateVal) => {
        if (!filters.dateFrom && !filters.dateTo) return true;
        if (!dateVal) return false;
        const d = toDate(dateVal);
        if (!d || isNaN(d.getTime())) return false;
        const ts = d.getTime();
        if (filters.dateFrom && ts < filters.dateFrom.getTime()) return false;
        if (filters.dateTo && ts > filters.dateTo.getTime()) return false;
        return true;
    };

    const vendorMatches = (recordVendor, targetVendor) => {
        if (!targetVendor) return true;
        if (!recordVendor) return false;
        const r = normalize(recordVendor);
        const t = normalize(targetVendor);
        return r === t || r.includes(t) || t.includes(r);
    };

    const restaurantMatches = (record, targetId, targetName) => {
        if (!targetId && !targetName) return true;
        const rid = normalize(record.restaurant_id || record.location_id || record.id);
        const rname = normalize(record.restaurant_name || record.location_name || record.name);
        const tid = normalize(targetId);
        const tname = normalize(targetName);

        if (tid && (rid === tid || rname === tid || rid.includes(tid) || tid.includes(rid))) return true;
        if (tname && (rname === tname || rid === tname || rname.includes(tname) || tname.includes(rname))) return true;
        return false;
    };

    const typeMatches = type => !filters.meatType || type === filters.meatType;

    const rows = new Map();
    const add = (type, key, quantity) => {
        if (!typeMatches(type)) return;
        if (!rows.has(type)) rows.set(type, {
            meat_type: type,
            procured_kg: 0,
            all_time_procured_kg: 0,
            ordered_kg: 0,
            remaining_kg: 0,
            procured_cost: 0,
            transfer_cost: 0,
            epos_sold_kg: 0,
            epos_sales: 0,
        });
        rows.get(type)[key] += Number(quantity) || 0;
    };

    const isSpecificRestaurant = Boolean(filters.restaurantId || filters.restaurantName);
    // Only received POs are physical stock. Pending/cancelled POs must not
    // inflate procurement. The second clause keeps legacy received records.
    const isReceivedPurchaseOrder = po => {
        const status = normalize(po.status);
        return ['received', 'partially_received', 'partially received'].includes(status)
            || (!status && Boolean(po.received_at));
    };
    // Stock leaves CK at ready-for-pickup; pending/cancelled orders have not
    // been dispatched (or their batch deductions were reversed).
    const isDispatchedOrder = order => ['ready_for_pickup', 'assigned', 'out_for_delivery', 'delivered', 'completed']
        .includes(normalize(order.status));

    // ── 1. Procurement: Purchases from Vendors (weight + cost) ──
    purchaseOrders.forEach(po => {
        if (!isReceivedPurchaseOrder(po)) return;
        const poVendor = resolveVendorName(po);
        if (!vendorMatches(poVendor, filters.vendorName)) return;

        // Restaurant scope:
        // Central Kitchen is the procurement hub. If a specific restaurant is selected,
        // only include POs explicitly placed for that restaurant.
        if (isSpecificRestaurant) {
            const hasRest = po.restaurant_id || po.restaurant_name;
            if (!hasRest || !restaurantMatches(po, filters.restaurantId, filters.restaurantName)) return;
        }

        // Report against the actual receipt date, rather than PO creation or
        // expected-delivery dates.
        const poDate = po.received_at || po.created_at;
        const isPeriod = inRange(poDate);

        (po.items || []).forEach(item => {
            if (!isRawMeat(item, po, itemMap)) return;
            const qty = Number(item.received_quantity ?? item.quantity ?? item.weight_kg ?? item.weight ?? 0);
            if (qty > 0) {
                const meatType = getMeatType(item);
                add(meatType, 'all_time_procured_kg', qty);
                if (isPeriod) {
                    add(meatType, 'procured_kg', qty);
                    // Vendor cost = qty × unit price (received_price takes precedence)
                    const unitCost = Number(item.received_price ?? item.unit_price ?? item.price ?? item.cost_price ?? 0);
                    add(meatType, 'procured_cost', qty * unitCost);
                }
            }
        });
    });

    // ── 2. Restaurant Orders: Orders placed by restaurants to CK (weight + transfer cost) ──
    orders.forEach(order => {
        if (!isDispatchedOrder(order)) return;
        const orderDate = order.ready_at || order.dispatched_at || order.delivered_at || order.created_at || order.order_date || order.date;
        if (!inRange(orderDate)) return;

        if (!restaurantMatches(order, filters.restaurantId, filters.restaurantName)) return;

        const handledItemIds = new Set();

        // 2A. Check batch allocations (traceability)
        (order.batch_allocations || []).forEach(allocation => {
            // The allocation is authoritative even if a vendor filter later
            // excludes it; otherwise the fallback line can double-count it.
            if (allocation.item_id) handledItemIds.add(allocation.item_id);
            const refs = allocation.batches || [];
            refs.forEach(ref => {
                const batch = batchById.get(ref.batch_id);
                const bVendor = resolveVendorName(batch)
                    || (batch?.parent_batch_id && resolveVendorName(batchById.get(batch.parent_batch_id)))
                    || (batch?.po_id && resolveVendorName(poById.get(batch.po_id)))
                    || (batch?.item_id && resolveVendorName(itemMap.get(batch.item_id)))
                    || (allocation?.item_id && resolveVendorName(itemMap.get(allocation.item_id)));

                if (!vendorMatches(bVendor, filters.vendorName)) return;

                const isRaw = isRawMeat(batch || allocation, order, itemMap);
                const mt = detectMeatType(batch || allocation) || (isRaw ? getMeatType(batch || allocation) : null);
                if (!mt) return;

                const qty = Number(ref.quantity_deducted ?? ref.quantity ?? 0);
                if (qty > 0) {
                    if (isRaw) {
                        add(mt, 'ordered_kg', qty);
                    }
                    // Transfer cost: price CK charges to restaurant
                    const transferPrice = Number(
                        allocation.unit_price ?? allocation.price ?? allocation.cost_price
                        ?? ref.unit_price ?? ref.price
                        ?? batch?.selling_price ?? batch?.cost_price ?? batch?.unit_price
                        ?? 0
                    );
                    add(mt, 'transfer_cost', qty * transferPrice);

                    if (isSpecificRestaurant) {
                        const unitVendorCost = Number(batch?.cost_price ?? batch?.unit_price ?? allocation?.cost_price ?? 0);
                        add(mt, 'procured_cost', qty * unitVendorCost);
                        add(mt, 'procured_kg', qty);
                    }
                }
            });
        });

        // 2B. Fallback to order.items for unallocated or pending orders
        (order.items || []).forEach(item => {
            if (handledItemIds.has(item.item_id)) return;

            const master = item.item_id ? itemMap.get(item.item_id) : null;
            const itemVendor = resolveVendorName(item) || resolveVendorName(master);
            if (!vendorMatches(itemVendor, filters.vendorName)) return;

            const isRaw = isRawMeat(item, order, itemMap);
            const mt = detectMeatType(item) || detectMeatType(master) || (isRaw ? getMeatType(item) : null);
            if (!mt) return;

            const qty = Number(item.base_quantity ?? item.quantity ?? 0);
            if (qty > 0) {
                if (isRaw) {
                    add(mt, 'ordered_kg', qty);
                }
                // Transfer cost from order line items
                const transferPrice = Number(item.selling_price ?? item.unit_price ?? item.price ?? master?.selling_price ?? master?.cost_price ?? 0);
                add(mt, 'transfer_cost', qty * transferPrice);

                if (isSpecificRestaurant) {
                    const unitVendorCost = Number(item.cost_price ?? master?.cost_price ?? master?.price ?? 0);
                    add(mt, 'procured_cost', qty * unitVendorCost);
                    add(mt, 'procured_kg', qty);
                }
            }
        });
    });

    // ── 3. Current Live Remaining Balance (Physical stock in batches) ──
    batches.forEach(batch => {
        if (!isRawMeat(batch, null, itemMap)) return;

        // If specific restaurant selected, only match batches stored at that restaurant
        if (isSpecificRestaurant) {
            if (!restaurantMatches(batch, filters.restaurantId, filters.restaurantName)) return;
        }

        const bVendor = resolveVendorName(batch)
            || (batch.parent_batch_id && resolveVendorName(batchById.get(batch.parent_batch_id)))
            || (batch.po_id && resolveVendorName(poById.get(batch.po_id)))
            || (batch.item_id && resolveVendorName(itemMap.get(batch.item_id)));

        if (!vendorMatches(bVendor, filters.vendorName)) return;

        const rem = Number(batch.remaining_weight_kg ?? batch.remaining_qty ?? batch.quantity ?? 0);
        if (rem > 0) {
            add(getMeatType(batch), 'remaining_kg', rem);
        }
    });

    // ── 3B. EPOS Sales: Restaurant POS revenue & sold meat weight ──
    (eposEvents || []).forEach(ev => {
        const evDate = ev.order_date || ev.received_at || ev.event_date || ev.created_at;
        if (!inRange(evDate)) return;

        if (!restaurantMatches(ev, filters.restaurantId, filters.restaurantName)) return;

        const results = ev.processing_result?.results || [];
        if (results.length > 0) {
            results.forEach(r => {
                let mt = detectMeatType(r.menu_item || r.epos_item_name);
                if (!mt && r.deductions?.length) {
                    for (const d of r.deductions) {
                        const dMt = detectMeatType(d);
                        if (dMt) { mt = dMt; break; }
                    }
                }
                if (!mt || !typeMatches(mt)) return;

                const qtySold = Number(r.quantity_sold ?? 1);
                const unitPrice = Number(r.portion_selling_price ?? 0);
                const revenue = qtySold * unitPrice;

                // Meat weight in kg from recipe deductions
                let meatKg = 0;
                if (r.deductions?.length) {
                    r.deductions.forEach(d => {
                        const dMt = detectMeatType(d);
                        if (dMt !== mt && d.item_type !== 'cooked_meat' && d.item_type !== 'raw_meat') return;
                        const req = Number(d.required || 0);
                        const u = (d.unit || '').toLowerCase();
                        if (u === 'kg') meatKg += req;
                        else if (u === 'g' || u === 'grams') meatKg += req / 1000;
                        else if (u === 'portions' || u === 'pcs') meatKg += req * 0.35;
                        else meatKg += req > 1 ? req * 0.35 : req;
                    });
                }
                // Do not invent a 350g portion when no mapped recipe deduction
                // exists. Revenue can still be reported, but sold meat weight
                // must remain unavailable until the recipe is mapped.

                if (meatKg > 0) add(mt, 'epos_sold_kg', meatKg);
                if (revenue > 0) add(mt, 'epos_sales', revenue);
            });
        } else {
            // Fallback for unprocessed line items
            const lineItems = ev.items || ev.line_items || ev.raw_payload?.line_items || [];
            lineItems.forEach(item => {
                const mt = detectMeatType(item.epos_item_name || item.item_name || item.name);
                if (!mt || !typeMatches(mt)) return;

                const qty = Number(item.quantity ?? item.qty ?? 1);
                const price = Number(item.unit_price ?? item.price ?? item.selling_price ?? 0);
                const revenue = Number(item.total ?? item.line_total ?? (qty * price));
                // An unmapped EPOS line has no defensible meat-weight value.
                const meatKg = 0;

                if (meatKg > 0) add(mt, 'epos_sold_kg', meatKg);
                if (revenue > 0) add(mt, 'epos_sales', revenue);
            });
        }
    });

    // ── 4. Build Vendor & Meat Type Option Lists (Unfiltered by vendor/type) ──
    const vendorSet = new Set();
    const meatTypeSet = new Set(['Lamb', 'Chicken', 'Beef', 'Mutton', 'Goat']);

    purchaseOrders.forEach(po => {
        const v = resolveVendorName(po);
        const hasMeat = (po.items || []).some(i => isRawMeat(i, po, itemMap));
        if (v && (hasMeat || po.is_butcher_po || (po.po_number && String(po.po_number).startsWith('MPO')))) vendorSet.add(v);
        (po.items || []).filter(i => isRawMeat(i, po, itemMap)).forEach(i => meatTypeSet.add(getMeatType(i)));
    });

    batches.forEach(b => {
        if (isRawMeat(b, null, itemMap)) {
            const v = resolveVendorName(b)
                || (b.parent_batch_id && resolveVendorName(batchById.get(b.parent_batch_id)))
                || (b.po_id && resolveVendorName(poById.get(b.po_id)));
            if (v) vendorSet.add(v);
            meatTypeSet.add(getMeatType(b));
        }
    });

    inventoryItems.forEach(item => {
        if (isRawMeat(item, null, null)) {
            const v = resolveVendorName(item);
            if (v) vendorSet.add(v);
            meatTypeSet.add(getMeatType(item));
        }
    });

    const vendors = [...vendorSet].filter(Boolean).sort();
    const meatTypes = [...meatTypeSet].filter(Boolean).sort();

    // ── 5. Prepare Output Rows with Full Inventory Reconciliation & Margins ──
    const outputRows = [...rows.values()]
        .map(row => {
            // Derived from a live snapshot, not a recorded opening stocktake.
            // Do not clamp negatives: they expose missing movements instead of
            // making the report appear reconciled.
            const opening_stock_kg = row.remaining_kg - row.procured_kg + row.ordered_kg;
            const period_balance_kg = row.procured_kg - row.ordered_kg;
            const baseCost = isSpecificRestaurant && row.transfer_cost > 0 ? row.transfer_cost : row.procured_cost;
            const margin = row.epos_sales - baseCost;
            const margin_pct = baseCost > 0 ? ((margin / baseCost) * 100) : 0;
            return {
                ...row,
                opening_stock_kg,
                period_balance_kg,
                margin,
                margin_pct,
            };
        })
        .filter(row => {
            if (filters.meatType) return true;
            if (filters.vendorName) {
                return row.procured_kg > 0 || row.ordered_kg > 0 || row.remaining_kg > 0 || row.all_time_procured_kg > 0;
            }
            return row.procured_kg > 0 || row.ordered_kg > 0 || row.remaining_kg > 0 || row.all_time_procured_kg > 0 || row.epos_sales > 0;
        })
        .sort((a, b) => a.meat_type.localeCompare(b.meat_type));

        console.log('[fetchMeatFlowAnalytics] Generated report:', {
            filters,
            rowCount: outputRows.length,
            vendorsCount: vendors.length,
            meatTypesCount: meatTypes.length,
            rows: outputRows,
        });

        return {
            vendors,
            meatTypes,
            rows: outputRows,
        };
    } catch (err) {
        console.error('fetchMeatFlowAnalytics failed:', err);
        return {
            vendors: [],
            meatTypes: [],
            rows: [],
        };
    }
};

const ANALYTICS_TTL = 60 * 1000;

/**
 * Window-aware cached Firestore query.
 * Reuses any fresh cached or in-flight result whose `fromMs` is older/wider
 * than the requested `minDate`, and coalesces initial Dashboard mount callers
 * onto at most an 8-day floor so Today/Yesterday metrics + all charts share ONE query.
 */
const cachedWindowedQuery = async (cacheKey, minDate, fetcherFn, ttlMs = ANALYTICS_TTL) => {
    let fromMs = 0;
    if (minDate) {
        const floorMs = daysAgo(8).getTime();
        fromMs = Math.min(startOfDay(minDate).getTime(), floorMs);
    }

    const cached = getCachedData(cacheKey, ttlMs);
    if (cached && cached.fromMs <= fromMs) {
        return cached.data;
    }

    const inflight = _windowInflight.get(cacheKey);
    if (inflight && inflight.fromMs <= fromMs) {
        return inflight.promise;
    }

    const effectiveDate = fromMs > 0 ? new Date(fromMs) : null;
    const promise = (async () => {
        try {
            const data = await fetcherFn(effectiveDate);
            const latest = getCachedData(cacheKey, ttlMs);
            if (!latest || latest.fromMs >= fromMs) {
                setCachedData(cacheKey, { fromMs, data });
            }
            return data;
        } finally {
            const cur = _windowInflight.get(cacheKey);
            if (cur && cur.promise === promise) {
                _windowInflight.delete(cacheKey);
            }
        }
    })();

    _windowInflight.set(cacheKey, { fromMs, promise });
    return promise;
};

const getWindowFromDate = (filters, extraDays = 2) => {
    if (!filters?.dateFrom) return null;
    const d = toDate(filters.dateFrom);
    if (!d || isNaN(d.getTime())) return null;
    return new Date(startOfDay(d).getTime() - extraDays * 86400000);
};

const mapOrderDocAnalytics = (d) => {
    const data = d.data();
    const dateVal = data.created_at || data.createdAt || data.order_date || data.orderDate || data.date || data.timestamp || data.updated_at;
    return {
        id: d.id,
        ...data,
        created_at: toDate(dateVal),
    };
};

const getOrders = (minDate = null) => cachedWindowedQuery('analytics:orders:win', minDate, async (fromDate) => {
    const q = fromDate
        ? query(collection(db, 'orders'), where('created_at', '>=', Timestamp.fromDate(fromDate)))
        : collection(db, 'orders');
    const snap = await getDocs(q);
    return snap.docs.map(mapOrderDocAnalytics);
}, ANALYTICS_TTL);

const getPendingDeliveryOrders = () => cachedQuery('analytics:orders:pending', async () => {
    const snap = await getDocs(query(
        collection(db, 'orders'),
        where('status', 'in', ['ready_for_pickup', 'out_for_delivery'])
    ));
    return snap.docs.map(mapOrderDocAnalytics);
}, { ttlMs: ANALYTICS_TTL });

const getWaste = () => cachedQuery('analytics:waste', async () => {
    const snap = await getDocs(collection(db, 'waste_events'));
    return snap.docs.map(d => ({ id: d.id, ...d.data(), created_at: toDate(d.data().created_at) }));
}, { ttlMs: ANALYTICS_TTL });

const getEpos = async (filters = {}) => {
    try {
        const constraints = [];
        if (filters.restaurantId) {
            constraints.push(where('restaurant_id', '==', filters.restaurantId));
        }
        if (filters.dateFrom) {
            const fromD = filters.dateFrom instanceof Date ? filters.dateFrom : new Date(filters.dateFrom);
            constraints.push(where('received_at', '>=', Timestamp.fromDate(fromD)));
        }
        if (filters.dateTo) {
            const toD = filters.dateTo instanceof Date ? filters.dateTo : new Date(filters.dateTo);
            const endD = new Date(toD);
            if (endD.getHours() === 0 && endD.getMinutes() === 0) endD.setHours(23, 59, 59, 999);
            constraints.push(where('received_at', '<=', Timestamp.fromDate(endD)));
        }

        try {
            const q = query(collection(db, 'epos_events'), ...constraints);
            const snap = await getDocs(q);
            return snap.docs.map(d => {
                const data = d.data();
                const dateVal = data.order_date || data.received_at || data.created_at || data.event_date || data.timestamp;
                return { id: d.id, ...data, received_at: toDate(dateVal) };
            });
        } catch (err) {
            // A missing composite index must not turn a valid report into a
            // partial one. Read all events and let the report's date/location
            // filters apply below.
            console.warn('Constrained EPOS query fallback:', err.message);
            const snap = await getDocs(collection(db, 'epos_events'));
            return snap.docs.map(d => {
                const data = d.data();
                const dateVal = data.order_date || data.received_at || data.created_at || data.event_date || data.timestamp;
                return { id: d.id, ...data, received_at: toDate(dateVal) };
            });
        }
    } catch (err) {
        console.warn('getEpos failed gracefully:', err);
        return [];
    }
};

const getPurchaseOrders = () => cachedQuery('analytics:po', async () => {
    const snap = await getDocs(collection(db, 'purchase_orders'));

    return snap.docs.map(d => {
        const data = d.data();

        // Try named fields first (snake_case and camelCase variants)
        let dateVal = data.created_at || data.createdAt
            || data.order_date || data.orderDate
            || data.expected_delivery_date || data.expectedDeliveryDate
            || data.received_at || data.receivedAt
            || data.date || data.timestamp
            || data.updated_at || data.updatedAt;

        // If no named field found, scan ALL fields for the first Firestore Timestamp
        if (!dateVal) {
            for (const key of Object.keys(data)) {
                const v = data[key];
                if (v && typeof v === 'object' && typeof v.toDate === 'function') {
                    dateVal = v;
                    break;
                }
            }
        }

        // If still nothing, try any ISO date string field
        if (!dateVal) {
            for (const key of Object.keys(data)) {
                const v = data[key];
                if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
                    dateVal = v;
                    break;
                }
            }
        }

        return {
            id: d.id,
            ...data,
            created_at: toDate(dateVal),
        };
    });
}, { ttlMs: ANALYTICS_TTL });

const mapBatchDocAnalytics = (d) => {
    const data = d.data();
    const dateVal = data.created_at || data.received_at || data.production_date || data.date || data.expiry_date;
    return {
        id: d.id,
        ...data,
        remaining_qty: data.remaining_qty != null ? Number(data.remaining_qty) : Number(data.remaining_weight_kg ?? data.quantity ?? 0),
        created_at: toDate(dateVal),
        expiry_date: toDate(data.expiry_date),
    };
};

const getBatches = () => cachedQuery('analytics:batches', async () => {
    const snap = await getDocs(collection(db, 'inventory_batches'));
    return snap.docs.map(mapBatchDocAnalytics);
}, { ttlMs: ANALYTICS_TTL });

const getActiveBatches = () => cachedQuery('analytics:batches:active', async () => {
    const snap = await getDocs(query(
        collection(db, 'inventory_batches'),
        where('status', 'in', ['available', 'active'])
    ));
    return snap.docs.map(mapBatchDocAnalytics);
}, { ttlMs: ANALYTICS_TTL });

const getInventoryItems = () => cachedQuery('analytics:items', async () => {
    const snap = await getDocs(query(collection(db, 'inventory_items'), where('status', '==', 'active')));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}, { ttlMs: ANALYTICS_TTL });

const getProductions = (minDate = null) => cachedWindowedQuery('analytics:productions:win', minDate, async (fromDate) => {
    const q = fromDate
        ? query(collection(db, 'productions'), where('created_at', '>=', Timestamp.fromDate(fromDate)))
        : collection(db, 'productions');
    const snap = await getDocs(q);
    return snap.docs.map(d => ({
        id: d.id,
        ...d.data(),
        created_at: toDate(d.data().created_at),
        completed_at: toDate(d.data().completed_at),
    }));
}, ANALYTICS_TTL);

// Helper to match a restaurant across UID, slug (watan_southall), and trimmed name aliases
const slugNorm = (s) => String(s || '').trim().toLowerCase().replace(/[\s_-]+/g, '');

const matchesRestaurantFilter = (recordId, recordName, targetId, targetName, aliasMap = null) => {
    if (!targetId && !targetName) return true;
    const rid = String(recordId || '').trim().toLowerCase();
    const rname = String(recordName || '').trim().toLowerCase();
    const tid = String(targetId || '').trim().toLowerCase();
    const tname = String(targetName || '').trim().toLowerCase();

    const targetAliases = new Set([tid, tname].filter(Boolean));
    if (aliasMap) {
        const extra = (tid && aliasMap.get(tid)) || (tname && aliasMap.get(tname));
        if (extra) extra.forEach(a => targetAliases.add(a));
    }

    if (rid && targetAliases.has(rid)) return true;
    if (rname && targetAliases.has(rname)) return true;

    const ridNorm = slugNorm(rid);
    const rnameNorm = slugNorm(rname);
    const tidNorm = slugNorm(tid);
    const tnameNorm = slugNorm(tname);
    if (tidNorm && (ridNorm === tidNorm || rnameNorm === tidNorm)) return true;
    if (tnameNorm && (rnameNorm === tnameNorm || ridNorm === tnameNorm)) return true;
    return false;
};

// Apply filters to an array of records (must have created_at as Date)
const applyFilters = (rows, { dateFrom, dateTo, restaurantId, restaurantName } = {}, aliasMap = null) =>
    rows.filter(r => {
        const ca = r.created_at;

        // If date filters are active, exclude records with no date
        if ((dateFrom || dateTo) && !ca) return false;

        if (dateFrom && ca && ca < dateFrom) return false;
        if (dateTo && ca && ca > dateTo) return false;

        if (restaurantId || restaurantName) {
            const rid = r.restaurant_id || r.location_id || r.id || '';
            const rname = r.restaurant_name || r.location_name || r.name || '';
            if (rid || rname) {
                if (!matchesRestaurantFilter(rid, rname, restaurantId, restaurantName, aliasMap)) return false;
            }
            // If record has no restaurant field (e.g. Central Kitchen PO), include it as shared CK supply
        }

        return true;
    });

// ════════════════════════════════════════════════════════
// CK DASHBOARD METRICS
// ════════════════════════════════════════════════════════

const getInvoices = (minDate = null) => cachedWindowedQuery('analytics:invoices:win', minDate, async (fromDate) => {
    const q = fromDate
        ? query(collection(db, 'invoices'), where('created_at', '>=', Timestamp.fromDate(fromDate)))
        : collection(db, 'invoices');
    const snap = await getDocs(q);
    return snap.docs.map(d => {
        const data = d.data();
        return {
            id: d.id,
            ...data,
            invoice_date: toDate(data.invoice_date),
            created_at: toDate(data.created_at),
        };
    });
}, ANALYTICS_TTL);

export const fetchDashboardMetrics = async (filters = {}) => {
    const todayStart = startOfDay();
    const weekStart = startOfWeek();
    const now = new Date();
    const in48h = new Date(now.getTime() + 48 * 3600 * 1000);

    // Compute tightest window needed while preserving Today/Week stat cards accurately
    let minDataDate = null;
    if (filters.dateFrom) {
        const df = startOfDay(toDate(filters.dateFrom));
        const earliestStat = new Date(Math.min(df.getTime(), weekStart.getTime(), todayStart.getTime()));
        minDataDate = new Date(earliestStat.getTime() - 2 * 86400000);
    }
    const invoiceMinDate = minDataDate ? new Date(minDataDate.getTime() - 5 * 86400000) : null;

    const [items, orders, pendingOrderDocs, waste, activeBatches, invoices, allProductions] = await Promise.all([
        getInventoryItems(),
        getOrders(minDataDate),
        getPendingDeliveryOrders(),
        getWaste(),
        getActiveBatches(),
        getInvoices(invoiceMinDate),
        getProductions(minDataDate),
    ]);

    // Filter orders/waste by date range & restaurant
    const filteredOrders = applyFilters(orders, filters);
    const filteredWaste = applyFilters(waste, filters);

    // ─── Inventory (never filtered by restaurant — CK-level) ───
    let inventoryValue = 0, lowStockCount = 0;
    items.forEach(item => {
        inventoryValue += (item.current_stock || 0) * (item.cost_price || 0);
        if (item.current_stock <= (item.low_stock_threshold || item.min_stock || 0)) lowStockCount++;
    });

    // ─── Orders ───
    let ordersInRange = 0, orderValueInRange = 0;
    let ordersToday = 0, orderValueToday = 0;
    let ordersWeek = 0, orderValueWeek = 0;
    const pendingDeliveryIds = new Set();

    // Always compute today/week from unfiltered window; merge active deliveries across all dates
    orders.forEach(o => {
        const ca = o.created_at;
        if (ca >= todayStart) { ordersToday++; orderValueToday += o.total || 0; }
        if (ca >= weekStart) { ordersWeek++; orderValueWeek += o.total || 0; }
        if (o.status === 'ready_for_pickup' || o.status === 'out_for_delivery') {
            pendingDeliveryIds.add(o.id);
        }
    });
    pendingOrderDocs.forEach(o => {
        if (o.status === 'ready_for_pickup' || o.status === 'out_for_delivery') {
            pendingDeliveryIds.add(o.id);
        }
    });
    const pendingDeliveries = pendingDeliveryIds.size;
    filteredOrders.forEach(o => { ordersInRange++; orderValueInRange += o.total || 0; });

    // ─── Waste ───
    let wasteToday = 0, wasteWeek = 0, wasteInRange = 0;
    waste.forEach(w => {
        const ca = w.created_at;
        const val = w.total_value || w.estimated_value || 0;
        if (ca >= todayStart) wasteToday += val;
        if (ca >= weekStart) wasteWeek += val;
    });
    filteredWaste.forEach(w => { wasteInRange += w.total_value || w.estimated_value || 0; });

    // ─── Near-expiry batches (available/active with remaining stock) ───
    const nearExpiryBatches = activeBatches
        .filter(b =>
            (b.status === 'active' || b.status === 'available') &&
            (b.remaining_qty == null || b.remaining_qty > 0) &&
            b.expiry_date && b.expiry_date > now && b.expiry_date <= in48h
        )
        .sort((a, b) => a.expiry_date - b.expiry_date)
        .slice(0, 8);

    // ─── Recent orders (filtered) ───
    const recentOrders = [...filteredOrders]
        .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
        .slice(0, 5);

    // ─── Revenue from Invoices (Restaurant Billing) ───
    const filteredInvoices = invoices.filter(inv => {
        const invDate = inv.invoice_date || inv.created_at;
        if (filters.dateFrom && invDate && invDate < filters.dateFrom) return false;
        if (filters.dateTo && invDate && invDate > filters.dateTo) return false;

        if (filters.restaurantId || filters.restaurantName) {
            const invRestId = inv.customer?.restaurant_id || '';
            const invRestName = inv.customer?.restaurant_name || inv.customer?.name || '';
            if (!matchesRestaurantFilter(invRestId, invRestName, filters.restaurantId, filters.restaurantName)) {
                return false;
            }
        }

        if (inv.status === 'void') return false;
        return true;
    });

    let totalRevenue = 0, paidRevenue = 0, pendingRevenue = 0;
    filteredInvoices.forEach(inv => {
        const amount = inv.grand_total || 0;
        totalRevenue += amount;
        if (inv.status === 'paid') {
            paidRevenue += amount;
        } else {
            pendingRevenue += amount;
        }
    });

    // ─── Production Cost (CK-level, not restaurant-specific) ───
    // Sum total_ingredient_cost from completed productions in the date range (from deduplicated cache)
    let productionCost = 0;
    let productionCount = 0;
    allProductions.forEach(p => {
        if (p.status !== 'completed') return;
        const pDate = p.completed_at || p.created_at;
        if (filters.dateFrom && pDate && pDate < filters.dateFrom) return;
        if (filters.dateTo && pDate && pDate > filters.dateTo) return;
        productionCost += p.total_ingredient_cost || 0;
        productionCount++;
    });

    return {
        inventoryValue,
        lowStockCount,
        ordersToday,
        orderValueToday,
        ordersWeek,
        orderValueWeek,
        ordersInRange,
        orderValueInRange,
        pendingDeliveries,
        wasteToday,
        wasteWeek,
        wasteInRange,
        nearExpiryBatches,
        recentOrders,
        totalRevenue: Math.round(totalRevenue * 100) / 100,
        paidRevenue: Math.round(paidRevenue * 100) / 100,
        pendingRevenue: Math.round(pendingRevenue * 100) / 100,
        invoiceCount: filteredInvoices.length,
        productionCost: Math.round(productionCost * 100) / 100,
        productionCount,
    };
};

// ════════════════════════════════════════════════════════
// CHART DATA — all accept filters
// ════════════════════════════════════════════════════════

/** Inventory value grouped by category (pie) — not filterable by date */
export const fetchInventoryByCategory = async () => {
    const items = await getInventoryItems();
    const map = {};
    items.forEach(item => {
        const cat = item.category_name || 'Uncategorised';
        const val = (item.current_stock || 0) * (item.cost_price || 0);
        map[cat] = (map[cat] || 0) + val;
    });
    return Object.entries(map)
        .map(([name, value]) => ({ name, value: Math.round(value * 100) / 100 }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 8);
};

/** Daily order volume — respects date range + restaurant filters */
export const fetchDailyOrderVolume = async (filters = {}) => {
    const { dateFrom = daysAgo(30), dateTo = endOfDay() } = filters;
    const allOrders = await getOrders(getWindowFromDate({ ...filters, dateFrom }, 2));
    const filtered = applyFilters(allOrders, filters);

    // Build day map between dateFrom → dateTo
    const dayMap = {};
    const cursor = new Date(dateFrom);
    while (cursor <= dateTo) {
        const key = cursor.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
        dayMap[key] = { date: key, orders: 0, value: 0 };
        cursor.setDate(cursor.getDate() + 1);
    }

    filtered.forEach(o => {
        const ca = o.created_at;
        if (!ca) return;
        const key = ca.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
        if (dayMap[key]) {
            dayMap[key].orders++;
            dayMap[key].value = Math.round((dayMap[key].value + (o.total || 0)) * 100) / 100;
        }
    });

    return Object.values(dayMap);
};



/**
 * Item Daily Trend — top N items' daily quantities over the date range.
 * Returns: [{ date: '01 May', 'Chicken Tikka': 12, 'Lamb Biryani': 8, ... }, ...]
 * Plus: { itemNames: ['Chicken Tikka', 'Lamb Biryani', ...] }
 */
export const fetchItemDailyTrend = async (limit = 5, filters = {}) => {
    const { dateFrom = daysAgo(30), dateTo = endOfDay() } = filters;
    const allOrders = await getOrders(getWindowFromDate({ ...filters, dateFrom }, 2));
    const filtered = applyFilters(allOrders, filters);

    // Step 1: Find top N items by total quantity
    const totals = {};
    filtered.forEach(o => {
        (o.items || []).forEach(item => {
            const name = item.item_name;
            if (!name) return;
            totals[name] = (totals[name] || 0) + (item.quantity || 0);
        });
    });
    const topItemNames = Object.entries(totals)
        .sort(([, a], [, b]) => b - a)
        .slice(0, limit)
        .map(([name]) => name);

    if (topItemNames.length === 0) return { data: [], itemNames: [] };

    // Step 2: Build day → item quantity map
    const dayMap = {};
    const cursor = new Date(dateFrom);
    while (cursor <= dateTo) {
        const key = cursor.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
        dayMap[key] = { date: key };
        topItemNames.forEach(name => { dayMap[key][name] = 0; });
        cursor.setDate(cursor.getDate() + 1);
    }

    filtered.forEach(o => {
        const ca = o.created_at;
        if (!ca) return;
        const key = ca.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
        if (!dayMap[key]) return;
        (o.items || []).forEach(item => {
            if (topItemNames.includes(item.item_name)) {
                dayMap[key][item.item_name] += item.quantity || 0;
            }
        });
    });

    return {
        data: Object.values(dayMap),
        itemNames: topItemNames,
    };
};

/**
 * Item × Restaurant Matrix — cross-tab of items by restaurants.
 * Returns: { items: [{ name, total, restaurants: { restName: qty } }], restaurantNames: [...] }
 * Always shows ALL restaurants (ignores restaurant filter) but returns the filtered one for highlighting.
 */
export const fetchItemRestaurantMatrix = async (limit = 15, filters = {}) => {
    const allOrders = await getOrders(getWindowFromDate(filters, 2));
    // Only apply date filters (show all restaurants always)
    const { restaurantId, restaurantName, ...dateFilters } = filters;
    const filtered = applyFilters(allOrders, dateFilters);

    // Build item → restaurant → quantity map
    const itemMap = {};
    const restaurantSet = new Set();

    filtered.forEach(o => {
        const restName = o.restaurant_name || 'Unknown';
        restaurantSet.add(restName);

        (o.items || []).forEach(item => {
            const name = item.item_name;
            if (!name) return;
            if (!itemMap[name]) itemMap[name] = { name, total: 0, restaurants: {} };
            itemMap[name].total += item.quantity || 0;
            itemMap[name].restaurants[restName] = (itemMap[name].restaurants[restName] || 0) + (item.quantity || 0);
        });
    });

    const restaurantNames = [...restaurantSet].sort();
    const items = Object.values(itemMap)
        .sort((a, b) => b.total - a.total)
        .slice(0, limit)
        .map(item => ({
            ...item,
            total: Math.round(item.total * 10) / 10,
            restaurants: Object.fromEntries(
                Object.entries(item.restaurants).map(([k, v]) => [k, Math.round(v * 10) / 10])
            ),
        }));

    // Find max quantity for heatmap color scaling
    let maxQty = 0;
    items.forEach(item => {
        Object.values(item.restaurants).forEach(v => { if (v > maxQty) maxQty = v; });
    });

    return {
        items,
        restaurantNames,
        maxQty,
        highlightRestaurant: restaurantName || null,
    };
};

/** Top restaurants by total order value — respects date filters only */
export const fetchTopRestaurants = async (limit = 5, filters = {}) => {
    const allOrders = await getOrders(getWindowFromDate(filters, 2));
    // Don't apply restaurant filter here (we're comparing across restaurants)
    const { restaurantId, restaurantName, ...dateFilters } = filters;
    const filtered = applyFilters(allOrders, dateFilters);
    const map = {};
    filtered.forEach(o => {
        const name = o.restaurant_name || 'Unknown';
        if (!map[name]) map[name] = { name, orders: 0, value: 0 };
        map[name].orders++;
        map[name].value = Math.round((map[name].value + (o.total || 0)) * 100) / 100;
    });
    return Object.values(map).sort((a, b) => b.value - a.value).slice(0, limit);
};

/** Waste by category — respects filters */
export const fetchWasteByCategory = async (filters = {}) => {
    const allWaste = await getWaste();
    const filtered = applyFilters(allWaste, filters);
    const map = {};
    filtered.forEach(w => {
        const cat = w.category || 'Other';
        const val = w.total_value || w.estimated_value || 0;
        map[cat] = (map[cat] || 0) + val;
    });
    return Object.entries(map)
        .map(([name, value]) => ({ name, value: Math.round(value * 100) / 100 }))
        .sort((a, b) => b.value - a.value);
};

// ════════════════════════════════════════════════════════
// COMPARATIVE ANALYTICS (5.10.2)
// ════════════════════════════════════════════════════════

export const fetchRestaurantComparison = async (filters = {}) => {
    const { restaurantId, restaurantName, ...dateFilters } = filters;
    const [allOrders, allWaste, allEpos, restaurantList] = await Promise.all([
        getOrders(getWindowFromDate(dateFilters, 2)),
        getWaste(),
        getEpos(dateFilters),
        fetchRestaurantList(),
    ]);
    const filteredOrders = applyFilters(allOrders, dateFilters);
    const filteredWaste = applyFilters(allWaste, dateFilters);
    const map = {};

    // Initialize map with all active restaurants so table always lists all branches
    restaurantList.forEach(r => {
        const name = r.restaurant_name || r.name;
        if (name && !map[name]) {
            map[name] = { name, orders: 0, orderValue: 0, wasteValue: 0, itemsOrdered: {}, wasteItems: {} };
        }
    });

    filteredOrders.forEach(o => {
        const name = o.restaurant_name || 'Unknown';
        if (!map[name]) map[name] = { name, orders: 0, orderValue: 0, wasteValue: 0, itemsOrdered: {}, wasteItems: {} };
        map[name].orders++;
        map[name].orderValue += o.total || 0;
        (o.items || []).forEach(item => {
            const iname = item.item_name;
            if (!iname) return;
            if (!map[name].itemsOrdered[iname]) map[name].itemsOrdered[iname] = { name: iname, quantity: 0, value: 0 };
            map[name].itemsOrdered[iname].quantity += item.quantity || 0;
            map[name].itemsOrdered[iname].value += item.line_total || 0;
        });
    });

    filteredWaste.forEach(w => {
        const name = w.location_name || 'Unknown';
        const isRestaurantWaste = w.location_type === 'restaurant' || map[name];
        if (!isRestaurantWaste) return;
        if (!map[name]) map[name] = { name, orders: 0, orderValue: 0, wasteValue: 0, itemsOrdered: {}, wasteItems: {} };
        const val = w.total_value || w.estimated_value || 0;
        map[name].wasteValue += val;
        const wname = w.item_name || w.category || 'Unknown';
        if (!map[name].wasteItems[wname]) map[name].wasteItems[wname] = { name: wname, value: 0, quantity: 0 };
        map[name].wasteItems[wname].value += val;
        map[name].wasteItems[wname].quantity += w.quantity || 0;
    });

    // Fetch EPOS events for all restaurants (cross-restaurant aggregation)
    // Apply date filters to EPOS events using converted Date objects
    let eposMap = {};
    allEpos.forEach(data => {
        // Date-filter EPOS events
        const ed = data.received_at ? toDate(data.received_at)
            : data.order_date ? toDate(data.order_date)
            : data.created_at ? toDate(data.created_at)
            : null;
        if (!ed || isNaN(ed.getTime())) return;
        if (dateFilters.dateFrom && ed < dateFilters.dateFrom) return;
        if (dateFilters.dateTo && ed > dateFilters.dateTo) return;

        let saleValue = 0;
        const results = data.processing_result?.results || [];
        results.forEach(r => {
            if (r.status === 'processed') {
                const price = Number(r.portion_selling_price || r.price) || 0;
                const qty = Number(r.quantity_sold || r.quantity) || 0;
                saleValue += price * qty;
            }
        });
        // Fallback for events without processing_result
        if (saleValue === 0) {
            saleValue = Number(data.total_amount || data.grand_total || data.total || data.order_total) || 0;
        }
        if (saleValue === 0 && data.line_items) {
            (data.line_items || []).forEach(li => {
                saleValue += (Number(li.total || li.price) || 0) * (Number(li.quantity) || 1);
            });
        }

        const rId = (data.restaurant_id || data._restaurant_id || '').toLowerCase().trim();
        const rName = (data.restaurant_name || data.location_name || rId).toLowerCase().trim();

        if (rName) eposMap[rName] = (eposMap[rName] || 0) + saleValue;
        if (rId && rId !== rName) eposMap[rId] = (eposMap[rId] || 0) + saleValue;
    });

    let resultList = Object.values(map);

    // If a specific restaurant is selected in the filter dropdown, filter to only that restaurant
    if (restaurantId || restaurantName) {
        resultList = resultList.filter(r => {
            if (restaurantName && r.name === restaurantName) return true;
            const found = restaurantList.find(rl => rl.restaurant_name === r.name);
            if (found && restaurantId && (found.restaurant_id === restaurantId || found.id === restaurantId)) return true;
            return false;
        });
    }

    return resultList.map(r => {
        const nameKey = (r.name || '').toLowerCase().trim();
        const idKey = (r.restaurant_id || r.id || '').toLowerCase().trim();
        let rawEposSale = eposMap[nameKey] ?? eposMap[idKey] ?? 0;
        if (!rawEposSale && nameKey) {
            Object.keys(eposMap).forEach(key => {
                if (key && (key.includes(nameKey) || nameKey.includes(key))) {
                    rawEposSale += eposMap[key];
                }
            });
        }
        const eposSaleValue = Math.round(rawEposSale * 100) / 100;
        const topItemsList = Object.values(r.itemsOrdered)
            .sort((a, b) => b.quantity - a.quantity)
            .slice(0, 10);
        const topWasteList = Object.values(r.wasteItems)
            .sort((a, b) => b.value - a.value)
            .slice(0, 5);
        return {
            name: r.name,
            orders: r.orders,
            orderValue: Math.round(r.orderValue * 100) / 100,
            avgOrderValue: r.orders > 0 ? Math.round((r.orderValue / r.orders) * 100) / 100 : 0,
            wasteValue: Math.round(r.wasteValue * 100) / 100,
            wastePercent: r.orderValue > 0 ? Math.round((r.wasteValue / r.orderValue) * 1000) / 10 : 0,
            topItem: topItemsList[0]?.name || '—',
            eposSaleValue,
            difference: Math.round((eposSaleValue - Math.round(r.orderValue * 100) / 100) * 100) / 100,
            topItemsList,
            topWasteList,
        };
    }).sort((a, b) => b.orderValue - a.orderValue);
};

/** Top N ordered items — respects filters, includes comparative previous period metrics */
export const fetchTopOrderedItems = async (limit = 500, filters = {}) => {
    // Calculate matching previous period filters up-front so one windowed query covers both periods
    let prevFilters = { ...filters };
    if (filters.dateFrom && filters.dateTo) {
        const fromTs = filters.dateFrom.getTime();
        const toTs = filters.dateTo.getTime();
        const duration = Math.max(toTs - fromTs, 86400000);
        prevFilters.dateFrom = new Date(fromTs - duration);
        prevFilters.dateTo = new Date(fromTs - 1);
    } else {
        prevFilters.dateFrom = daysAgo(60);
        prevFilters.dateTo = daysAgo(30);
    }

    const minFrom = getWindowFromDate(prevFilters, 2);
    const allOrders = await getOrders(minFrom);
    const currentFiltered = applyFilters(allOrders, filters);
    const prevFiltered = applyFilters(allOrders, prevFilters);

    const map = {};
    const categorySet = new Set();

    // 1. Current Period
    currentFiltered.forEach(o => {
        (o.items || []).forEach(item => {
            const iname = item.item_name || item.name || item.title || item.product_name;
            if (!iname) return;
            const cat = item.category_name || item.category || 'Uncategorised';
            categorySet.add(cat);

            const unitPrice = Number(item.selling_price || item.price || item.unit_price || item.cost_price || 0);

            if (!map[iname]) {
                map[iname] = {
                    name: iname,
                    price: unitPrice,
                    quantity: 0,
                    value: 0,
                    prevQuantity: 0,
                    prevValue: 0,
                    unit: item.unit || item.base_unit || 'units',
                    category: cat,
                };
            }

            const qty = Number(item.quantity || item.qty || 1);
            const val = Number(item.line_total ?? item.total ?? ((unitPrice || map[iname].price || 0) * qty));

            map[iname].quantity += qty;
            map[iname].value += val;

            if (map[iname].price === 0 && qty > 0 && val > 0) {
                map[iname].price = val / qty;
            }

            if (item.unit) map[iname].unit = item.unit;
            if (cat && cat !== 'Uncategorised') map[iname].category = cat;
        });
    });

    // 2. Previous Period
    prevFiltered.forEach(o => {
        (o.items || []).forEach(item => {
            const iname = item.item_name || item.name || item.title || item.product_name;
            if (!iname) return;
            const cat = item.category_name || item.category || 'Uncategorised';
            categorySet.add(cat);

            const unitPrice = Number(item.selling_price || item.price || item.unit_price || item.cost_price || 0);
            const qty = Number(item.quantity || item.qty || 1);
            const val = Number(item.line_total ?? item.total ?? (unitPrice * qty));

            if (!map[iname]) {
                map[iname] = {
                    name: iname,
                    price: unitPrice || (qty > 0 ? val / qty : 0),
                    quantity: 0,
                    value: 0,
                    prevQuantity: 0,
                    prevValue: 0,
                    unit: item.unit || item.base_unit || 'units',
                    category: cat,
                };
            }

            map[iname].prevQuantity += qty;
            map[iname].prevValue += val;
        });
    });

    const items = Object.values(map)
        .map(i => {
            const quantity = Math.round(i.quantity * 100) / 100;
            const prevQuantity = Math.round(i.prevQuantity * 100) / 100;
            const diff = Math.round((quantity - prevQuantity) * 100) / 100;

            let growthPct = 0;
            if (prevQuantity > 0) {
                growthPct = Math.round(((quantity - prevQuantity) / prevQuantity) * 1000) / 10;
            } else if (quantity > 0) {
                growthPct = 100;
            }

            const computedPrice = i.price > 0 ? i.price : (quantity > 0 ? i.value / quantity : 0);

            return {
                ...i,
                price: Math.round(computedPrice * 100) / 100,
                quantity,
                prevQuantity,
                difference: diff,
                growthPct,
                value: Math.round(i.value * 100) / 100,
                prevValue: Math.round(i.prevValue * 100) / 100,
            };
        })
        .sort((a, b) => b.quantity - a.quantity)
        .slice(0, limit);

    return { items, categories: [...categorySet].sort() };
};

// resolveVendorName moved to top of file

const getRecordTotalValue = (data) => {
    // 1. Direct header value
    let val = Number(
        data.total_amount ?? data.total ?? data.grand_total ?? data.amount ??
        data.total_value ?? data.total_cost ?? data.value ?? data.subtotal ?? 0
    );

    // 2. If header value is 0, check line items
    if (val === 0 && data.items && Array.isArray(data.items) && data.items.length > 0) {
        val = data.items.reduce((sum, it) => {
            const lineTotal = Number(it.total ?? it.line_total ?? it.subtotal ?? 0);
            if (lineTotal > 0) return sum + lineTotal;

            const qty = Number(it.received_quantity ?? it.quantity ?? it.qty ?? it.initial_quantity ?? 1);
            const price = Number(it.received_price ?? it.unit_price ?? it.price ?? it.cost_price ?? it.purchase_price ?? it.cost ?? 0);
            return sum + (qty * price);
        }, 0);
    }

    // 3. For inventory batch documents (single item batch)
    if (val === 0) {
        const qty = Number(data.initial_quantity ?? data.current_quantity ?? data.quantity ?? data.received_quantity ?? 0);
        const price = Number(data.cost_price ?? data.unit_price ?? data.price ?? data.purchase_price ?? data.cost ?? 0);
        val = qty * price;
    }

    return val;
};

export const fetchVendorAnalysis = async (filters = {}) => {
    const [purchaseOrders, batches, invoices] = await Promise.all([
        getPurchaseOrders(),
        getBatches(),
        getInvoices(),
    ]);

    const allRecords = [];

    // 1. Purchase orders
    purchaseOrders.forEach(po => {
        const v = resolveVendorName(po);
        if (v) {
            allRecords.push({
                ...po,
                _source: 'po',
                _vendorName: v,
                total_val: getRecordTotalValue(po),
            });
        }
    });

    // 2. Inventory batches
    batches.forEach(b => {
        const v = resolveVendorName(b);
        if (v) {
            allRecords.push({
                ...b,
                _source: 'batch',
                _vendorName: v,
                total_val: getRecordTotalValue(b),
            });
        }
    });

    // 3. Invoices
    invoices.forEach(inv => {
        const v = resolveVendorName(inv);
        if (v) {
            allRecords.push({
                ...inv,
                _source: 'invoice',
                created_at: inv.invoice_date || inv.created_at,
                _vendorName: v,
                total_val: getRecordTotalValue(inv),
            });
        }
    });

    // Filter strictly by date range and restaurant (NO FALLBACK)
    const filtered = applyFilters(allRecords, filters);

    if (!filtered || filtered.length === 0) {
        return [];
    }

    const map = {};
    filtered.forEach(data => {
        const vendor = data._vendorName || resolveVendorName(data);
        if (!vendor) return;

        const orderVal = Number(data.total_val || getRecordTotalValue(data));

        let itemQty = 0;
        if (data.items && Array.isArray(data.items) && data.items.length > 0) {
            itemQty = data.items.reduce((acc, it) => acc + (Number(it.quantity || it.qty || it.received_quantity) || 1), 0);
        } else {
            itemQty = Number(data.initial_quantity || data.current_quantity || data.quantity || data.received_quantity || 0);
            if (itemQty === 0 && orderVal > 0) itemQty = 1;
        }

        if (!map[vendor]) map[vendor] = { name: vendor, orders: 0, value: 0, items: 0 };
        map[vendor].orders++;
        map[vendor].value += orderVal;
        map[vendor].items += itemQty;
    });

    return Object.values(map)
        .sort((a, b) => b.value - a.value)
        .map(v => ({ ...v, value: Math.round(v.value * 100) / 100 }));
};

export const fetchBatchAnalytics = async (filters = {}) => {
    const allBatches = await getBatches();
    const filteredBatches = applyFilters(allBatches, filters);

    const now = new Date();
    const weekStart = startOfWeek();
    const todayStart = startOfDay();
    let totalBatches = 0, activeBatches = 0, expiredBatches = 0;
    let expiredValue = 0, totalUsed = 0, totalReceived = 0;
    let doneToday = 0, doneWeek = 0;
    const expiredList = [];

    filteredBatches.forEach(b => {
        totalBatches++;
        if (b.status === 'active') activeBatches++;
        if (b.expiry_date && b.expiry_date < now && b.status !== 'active') {
            expiredBatches++;
            const remaining = b.current_quantity || 0;
            const cost = remaining * (b.cost_price || 0);
            expiredValue += cost;
            if (cost > 0) expiredList.push({ id: b.id, item_name: b.item_name || b.name || 'Unknown Item', batch_number: b.batch_number || '—', quantity: remaining, unit: b.unit || 'units', value: cost, expiry_date: b.expiry_date });
        }
        if (b.initial_quantity > 0) {
            totalReceived += b.initial_quantity;
            totalUsed += (b.initial_quantity - (b.current_quantity || 0));
        }
        if (b.created_at && b.item_type === 'cooked_meat') {
            if (b.created_at >= todayStart) doneToday++;
            if (b.created_at >= weekStart) doneWeek++;
        }
    });

    return {
        totalBatches, activeBatches, expiredBatches,
        expiredValue: Math.round(expiredValue * 100) / 100,
        avgUtilization: totalReceived > 0 ? Math.round((totalUsed / totalReceived) * 1000) / 10 : 0,
        productionToday: doneToday,
        productionWeek: doneWeek,
        expiredList,
    };
};

// ════════════════════════════════════════════════════════
// RESTAURANT DIRECTORY (for Restaurants management page)
// ════════════════════════════════════════════════════════

export const fetchRestaurantDirectory = async () => {
    const [usersSnap, allOrders, allWaste] = await Promise.all([
        getDocs(query(collection(db, 'users'), where('role', 'in', ['restaurant_manager', 'restaurant_manager_non_managed']))),
        getOrders(),
        getWaste(),
    ]);

    return usersSnap.docs.map(d => {
        const u = { id: d.id, ...d.data() };
        const rName = (u.restaurant_name || u.name || '').trim();
        const rSlug = (u.restaurant_id || '').trim();

        const orders = allOrders.filter(o =>
            matchesRestaurantFilter(o.restaurant_id, o.restaurant_name, u.id, rName) ||
            (rSlug && matchesRestaurantFilter(o.restaurant_id, o.restaurant_name, rSlug, rName))
        );
        const waste = allWaste.filter(w =>
            matchesRestaurantFilter(w.location_id, w.location_name, u.id, rName) ||
            (rSlug && matchesRestaurantFilter(w.location_id, w.location_name, rSlug, rName))
        );

        const totalOrderValue = orders.reduce((s, o) => s + (o.total || 0), 0);
        const totalWasteValue = waste.reduce((s, w) => s + (w.total_value || w.estimated_value || 0), 0);
        const pendingOrders = orders.filter(o => ['pending', 'ready_for_pickup', 'out_for_delivery'].includes(o.status)).length;
        const lastOrder = orders.sort((a, b) => (b.created_at || 0) - (a.created_at || 0))[0];

        return {
            id: u.id,
            name: u.name,
            restaurant_name: rName,
            restaurant_id: u.restaurant_id || u.id,
            email: u.email,
            phone: u.phone,
            role: u.role,
            status: u.status || 'active',
            created_at: toDate(u.created_at),
            totalOrders: orders.length,
            totalOrderValue: Math.round(totalOrderValue * 100) / 100,
            totalWasteValue: Math.round(totalWasteValue * 100) / 100,
            pendingOrders,
            lastOrderDate: lastOrder?.created_at || null,
            recentOrders: orders.sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).slice(0, 5),
        };
    }).sort((a, b) => b.totalOrderValue - a.totalOrderValue);
};

/**
 * Lightweight restaurant names & IDs from `users` ONLY (for filter dropdowns — ~0.1s).
 */
export const fetchRestaurantNames = async () => {
    if (_restaurantListCache) return _restaurantListCache;
    return cachedQuery('analytics:restaurantNames', async () => {
        try {
            const usersSnap = await getDocs(
                query(collection(db, 'users'), where('role', 'in', ['restaurant_manager', 'restaurant_manager_non_managed']))
            );
            const restMap = new Map();
            usersSnap.docs.forEach(d => {
                const u = d.data();
                const rName = u.restaurant_name || u.name;
                if (rName) {
                    const key = rName.trim().toLowerCase();
                    restMap.set(key, {
                        id: d.id,
                        name: rName.trim(),
                        restaurant_name: rName.trim(),
                        restaurant_id: u.restaurant_id || d.id,
                    });
                }
            });
            _restaurantListCache = Array.from(restMap.values())
                .sort((a, b) => (a.restaurant_name || '').localeCompare(b.restaurant_name || ''));
            return _restaurantListCache;
        } catch (err) {
            console.warn('fetchRestaurantNames error, fallback to empty array:', err);
            return [];
        }
    }, { ttlMs: 5 * 60 * 1000 });
};

/**
 * Extracts unique restaurants from users (fast cached query — avoids scanning thousands of invoices).
 * Returns [{ id, name, restaurant_name, restaurant_id }]
 */
export const fetchRestaurantList = async () => fetchRestaurantNames();

// ════════════════════════════════════════════════════════
// BUTCHERING & YIELD ANALYTICS
// ════════════════════════════════════════════════════════

const getButcheringOrders = () => cachedQuery('analytics:butchering', async () => {
    try {
        const snap = await getDocs(collection(db, 'butchering_orders'));
        return snap.docs.map(d => {
            const data = d.data();
            const inputKg = Number(data.input_weight_kg) || 0;
            const outputKg = Number(data.output_weight_kg) || 0;
            const yieldPct = Number(data.yield_pct) || (inputKg > 0 ? Math.round((outputKg / inputKg) * 100) : 0);
            return {
                id: d.id,
                ...data,
                input_weight_kg: inputKg,
                output_weight_kg: outputKg,
                waste_weight_kg: Math.max(0, inputKg - outputKg),
                yield_pct: yieldPct,
                created_at: toDate(data.created_at || data.order_date || data.date),
            };
        });
    } catch (e) {
        console.error('Error fetching butchering orders:', e);
        return [];
    }
}, { ttlMs: ANALYTICS_TTL });

export const fetchButcheringAnalytics = async (filters = {}) => {
    const allOrders = await getButcheringOrders();
    const filteredOrders = applyFilters(allOrders, filters);

    let totalOrders = 0;
    let totalInputKg = 0;
    let totalOutputKg = 0;
    let totalWasteKg = 0;
    const speciesMap = {};
    const cutsMap = {};

    filteredOrders.forEach(o => {
        totalOrders++;
        const inKg = o.input_weight_kg || 0;
        const outKg = o.output_weight_kg || 0;
        const wasteKg = o.waste_weight_kg || 0;

        totalInputKg += inKg;
        totalOutputKg += outKg;
        totalWasteKg += wasteKg;

        const species = o.animal_type || detectSpeciesName(o.source_batch_no || o.source_batch_name || o.item_name || 'Meat');
        if (!speciesMap[species]) {
            speciesMap[species] = { species, inputKg: 0, outputKg: 0, wasteKg: 0, orderCount: 0 };
        }
        speciesMap[species].inputKg += inKg;
        speciesMap[species].outputKg += outKg;
        speciesMap[species].wasteKg += wasteKg;
        speciesMap[species].orderCount++;

        if (Array.isArray(o.child_cuts)) {
            o.child_cuts.forEach(c => {
                const cutName = c.item_name || c.cut_name || 'Cut';
                const cWeight = Number(c.weight_kg || c.quantity) || 0;
                if (!cutsMap[cutName]) cutsMap[cutName] = { name: cutName, weightKg: 0, isWaste: !!c.is_waste };
                cutsMap[cutName].weightKg += cWeight;
            });
        }
    });

    const avgYieldPct = totalInputKg > 0 ? Math.round((totalOutputKg / totalInputKg) * 1000) / 10 : 0;

    const speciesData = Object.values(speciesMap).map(s => ({
        species: s.species,
        inputKg: Math.round(s.inputKg * 10) / 10,
        outputKg: Math.round(s.outputKg * 10) / 10,
        wasteKg: Math.round(s.wasteKg * 10) / 10,
        yieldPct: s.inputKg > 0 ? Math.round((s.outputKg / s.inputKg) * 100) : 0,
        orderCount: s.orderCount,
    })).sort((a, b) => b.outputKg - a.outputKg);

    const topCutsData = Object.values(cutsMap).map(c => ({
        name: c.name,
        weightKg: Math.round(c.weightKg * 10) / 10,
        isWaste: c.isWaste,
        pct: totalOutputKg > 0 ? Math.round((c.weightKg / totalOutputKg) * 100) : 0,
    })).sort((a, b) => b.weightKg - a.weightKg).slice(0, 10);

    return {
        totalOrders,
        totalInputKg: Math.round(totalInputKg * 10) / 10,
        totalOutputKg: Math.round(totalOutputKg * 10) / 10,
        totalWasteKg: Math.round(totalWasteKg * 10) / 10,
        avgYieldPct,
        speciesData,
        topCutsData,
        orders: filteredOrders.sort((a, b) => (b.created_at || 0) - (a.created_at || 0)),
    };
};

function detectSpeciesName(name = '') {
    const s = String(name).toLowerCase();
    if (s.includes('chicken') || s.includes('poultry')) return 'Chicken';
    if (s.includes('beef') || s.includes('cow') || s.includes('steak')) return 'Beef';
    if (s.includes('prawn') || s.includes('shrimp') || s.includes('fish') || s.includes('seafood')) return 'Seafood';
    if (s.includes('goat')) return 'Goat';
    return 'Lamb';
}
