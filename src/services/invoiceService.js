/**
 * Invoice Service — Firestore CRUD for Order Invoices
 *
 * Collections:
 *   - invoices      (order-level invoices only — consolidated are computed on-the-fly)
 *   - app_settings  (supplier details, VAT config)
 *   - users         (restaurant profiles with address, phone, email)
 *
 * Invoice Types stored:
 *   - "order" — auto-generated per restaurant order
 *
 * Discount Model:
 *   - discount_type:  'none' | 'amount' | 'percentage'
 *   - discount_value: number (£ or %)
 *   - discount_amount: calculated £ discount
 */

import {
    collection,
    doc,
    getDoc,
    getDocs,
    setDoc,
    addDoc,
    updateDoc,
    query,
    where,
    serverTimestamp,
    Timestamp,
} from 'firebase/firestore';
import { db } from '../firebase';
import { adjustStock } from './inventoryService';
import { logAuditEvent, getCurrentActor } from './auditService';
import { resolveRestaurantIds } from './restaurantInventoryService';
import { cachedQuery, invalidateCache } from '../utils/queryCache';

// Date boundary helper: parses YYYY-MM-DD safely in Europe/London day bounds
// so UK evening timestamps (e.g. 22:03Z) are never cut off when viewed from other timezones.
const toFilterDate = (val, isEnd = false) => {
    if (!val) return null;
    if (val instanceof Date) {
        const d = new Date(val);
        if (isEnd) d.setHours(23, 59, 59, 999);
        else d.setHours(0, 0, 0, 0);
        return d;
    }
    const str = String(val).trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
    if (m) {
        const [, y, mo, day] = m.map(Number);
        const h = isEnd ? 23 : 0;
        const min = isEnd ? 59 : 0;
        const s = isEnd ? 59 : 0;
        const ms = isEnd ? 999 : 0;
        const guess = new Date(y, mo - 1, day, h, min, s, 0);
        const inTz = new Date(guess.toLocaleString('en-US', { timeZone: 'Europe/London' }));
        return new Date(guess.getTime() + (guess - inTz) + ms);
    }
    const d = new Date(str);
    if (isNaN(d.getTime())) return null;
    if (isEnd) d.setHours(23, 59, 59, 999);
    else d.setHours(0, 0, 0, 0);
    return d;
};

// ─── COLLECTIONS ───
const INVOICES = 'invoices';
const ORDERS = 'orders';
const APP_SETTINGS = 'app_settings';

// ═══════════════════════════════════════════════════════
//  SUPPLIER / COMPANY SETTINGS
// ═══════════════════════════════════════════════════════

const DEFAULT_SUPPLIER = {
    name: 'CATERING SPICE LTD',
    address: 'Central Kitchen, London, UK',
    vat_number: '',
    phone: '',
    email: '',
};

/**
 * Get the supplier (company) details from Firestore settings.
 * Falls back to defaults if not configured.
 */
export const getSupplierDetails = () => cachedQuery('invoices:supplier', async () => {
    try {
        const snap = await getDoc(doc(db, APP_SETTINGS, 'supplier'));
        if (snap.exists()) {
            const data = snap.data();
            const name = (!data.name || data.name === 'Watan Central Kitchen') ? 'CATERING SPICE LTD' : data.name;
            return { ...DEFAULT_SUPPLIER, ...data, name };
        }
    } catch (err) {
        console.error('Failed to load supplier settings:', err);
    }
    return DEFAULT_SUPPLIER;
}, { ttlMs: 300000 });

/**
 * Save/update supplier details.
 */
export const saveSupplierDetails = async (details) => {
    await setDoc(doc(db, APP_SETTINGS, 'supplier'), {
        ...details,
        updated_at: serverTimestamp(),
    }, { merge: true });
    await logAuditEvent({
        action: 'supplier_details_updated',
        category: 'invoices',
        module: 'invoices',
        entity_type: 'supplier_settings',
        entity_id: 'supplier',
        entity_label: details.name || 'Supplier Details',
        details: `Updated invoice supplier details (${details.name || 'Supplier'})`,
    });
};

// ═══════════════════════════════════════════════════════
//  INVOICE NUMBER GENERATION
// ═══════════════════════════════════════════════════════

const generateInvoiceNumber = async (prefix = 'INV') => {
    const year = new Date().getFullYear();
    const invoicesRef = collection(db, INVOICES);
    const snap = await getDocs(invoicesRef);
    const num = snap.size + 1;
    return `${prefix}-${year}-${String(num).padStart(4, '0')}`;
};

// ═══════════════════════════════════════════════════════
//  TIMESTAMP HELPERS
// ═══════════════════════════════════════════════════════

const convertTimestamp = (ts) => {
    if (!ts) return null;
    if (ts.toDate) return ts.toDate();
    if (ts instanceof Date) return ts;
    return new Date(ts);
};

// ═══════════════════════════════════════════════════════
//  VAT HELPERS
// ═══════════════════════════════════════════════════════

/**
 * Build VAT summary from line items.
 */
const buildVatSummary = (lineItems) => {
    const vatMap = {};
    lineItems.forEach(li => {
        const key = li.vat_exempt ? 'exempt' : `${li.vat_rate}`;
        if (!vatMap[key]) {
            vatMap[key] = {
                rate: li.vat_rate,
                label: li.vat_exempt ? 'Exempt' : `${li.vat_rate}%`,
                net: 0,
                vat: 0,
            };
        }
        vatMap[key].net += li.net_amount;
        vatMap[key].vat += li.vat_amount;
    });
    return Object.values(vatMap).map(v => ({
        ...v,
        net: Math.round(v.net * 100) / 100,
        vat: Math.round(v.vat * 100) / 100,
    }));
};

/**
 * Recalculate totals for line items + discount.
 */
const calculateTotals = (lineItems, discountType = 'none', discountValue = 0) => {
    const subtotal = lineItems.reduce((sum, li) => sum + li.net_amount, 0);
    const totalVat = lineItems.reduce((sum, li) => sum + li.vat_amount, 0);
    const preDiscountTotal = subtotal + totalVat;

    let discountAmount = 0;
    if (discountType === 'amount') {
        discountAmount = Math.min(discountValue || 0, preDiscountTotal);
    } else if (discountType === 'percentage') {
        discountAmount = preDiscountTotal * ((discountValue || 0) / 100);
    }

    const grandTotal = preDiscountTotal - discountAmount;

    return {
        subtotal: Math.round(subtotal * 100) / 100,
        total_vat: Math.round(totalVat * 100) / 100,
        discount_type: discountType,
        discount_value: discountValue || 0,
        discount_amount: Math.round(discountAmount * 100) / 100,
        grand_total: Math.round(grandTotal * 100) / 100,
    };
};

// ═══════════════════════════════════════════════════════
//  FETCH RESTAURANT USER PROFILE
// ═══════════════════════════════════════════════════════

/**
 * Get a restaurant's user profile (address, phone, email, etc.)
 */
const getRestaurantProfile = async (restaurantId) => {
    if (!restaurantId) return null;
    try {
        // Try direct doc lookup first
        const userSnap = await getDoc(doc(db, 'users', restaurantId));
        if (userSnap.exists()) {
            return { id: userSnap.id, ...userSnap.data() };
        }
        // Fallback: query by restaurant_id field
        const q = query(collection(db, 'users'), where('restaurant_id', '==', restaurantId));
        const snap = await getDocs(q);
        if (snap.size > 0) {
            return { id: snap.docs[0].id, ...snap.docs[0].data() };
        }
    } catch (err) {
        console.error('Failed to fetch restaurant profile:', err);
    }
    return null;
};

// ═══════════════════════════════════════════════════════
//  GENERATE ORDER INVOICE
// ═══════════════════════════════════════════════════════

/**
 * Generate VAT-compliant invoice(s) for a specific order.
 * If the order contains both grocery AND meat (raw_meat/cooked_meat) items,
 * two separate invoices are created. Otherwise, a single invoice is generated.
 *
 * @param {string} orderId — Firestore order document ID
 * @returns {Object|Array} — The created invoice(s)
 */
export const generateOrderInvoice = async (orderId) => {
    // 1. Fetch order
    const orderSnap = await getDoc(doc(db, ORDERS, orderId));
    if (!orderSnap.exists()) throw new Error('Order not found');
    const order = { id: orderSnap.id, ...orderSnap.data() };

    // 2. Check if invoice(s) already exist for this order
    const existingQ = query(
        collection(db, INVOICES),
        where('type', '==', 'order'),
        where('order_id', '==', orderId)
    );
    const existingSnap = await getDocs(existingQ);
    if (existingSnap.size > 0) {
        // Return existing invoice (use the first one as the "primary")
        const existing = existingSnap.docs[0];
        return { id: existing.id, ...existing.data() };
    }

    // 3. Get supplier details
    const supplier = await getSupplierDetails();

    // 4. Get restaurant profile for billing info
    const restaurantProfile = await getRestaurantProfile(order.restaurant_id);

    // 5. Split items into grocery vs meat (cooked_meat + raw_meat)
    const allItems = order.items || [];
    const groceryItems = allItems.filter(i => (i.item_type || 'grocery') === 'grocery');
    const meatItems = allItems.filter(i => ['raw_meat', 'cooked_meat'].includes(i.item_type));

    const hasBothTypes = groceryItems.length > 0 && meatItems.length > 0;

    // Helper: create a single invoice from a subset of items
    const createInvoiceForItems = async (items, suffix, invoiceCategory) => {
        const invoiceNumber = await generateInvoiceNumber(suffix);

        const lineItems = items.map(item => {
            const netAmount = (item.selling_price || 0) * (item.quantity || 0);
            const vatRate = item.vat_exempt ? 0 : (item.vat_rate ?? 20);
            const vatAmount = netAmount * (vatRate / 100);
            return {
                item_id: item.item_id,
                description: item.item_name,
                item_type: item.item_type || 'grocery',
                category_name: item.category_name || '',
                quantity: item.quantity || 0,
                unit: item.unit || 'kg',
                unit_price: item.selling_price || 0,
                vat_rate: vatRate,
                vat_exempt: item.vat_exempt || false,
                net_amount: Math.round(netAmount * 100) / 100,
                vat_amount: Math.round(vatAmount * 100) / 100,
                gross_amount: Math.round((netAmount + vatAmount) * 100) / 100,
            };
        });

        const vatSummary = buildVatSummary(lineItems);
        const totals = calculateTotals(lineItems);

        const invoiceDate = new Date();
        const supplyDate = convertTimestamp(order.ready_at) || convertTimestamp(order.created_at) || invoiceDate;

        const invoice = {
            invoice_number: invoiceNumber,
            type: 'order',
            invoice_category: invoiceCategory, // 'grocery', 'meat', or 'mixed'
            order_id: orderId,
            order_number: order.order_number || '',
            supplier: {
                name: supplier.name,
                address: supplier.address,
                vat_number: supplier.vat_number,
                phone: supplier.phone || '',
                email: supplier.email || '',
            },
            customer: {
                name: restaurantProfile?.name || order.restaurant_name || '',
                restaurant_name: restaurantProfile?.restaurant_name || order.restaurant_name || '',
                restaurant_id: order.restaurant_id || '',
                address: restaurantProfile?.address || '',
                vat_number: restaurantProfile?.vat_number || '',
                email: restaurantProfile?.email || '',
                phone: restaurantProfile?.phone || '',
            },
            invoice_date: Timestamp.fromDate(invoiceDate),
            supply_date: Timestamp.fromDate(supplyDate instanceof Date ? supplyDate : new Date(supplyDate)),
            line_items: lineItems,
            vat_summary: vatSummary,
            ...totals,
            discount_type: 'none',
            discount_value: 0,
            discount_amount: 0,
            status: 'issued',
            xero_status: null,
            xero_invoice_id: null,
            notes: order.notes || '',
            created_at: serverTimestamp(),
            updated_at: serverTimestamp(),
        };

        const docRef = await addDoc(collection(db, INVOICES), invoice);
        return { id: docRef.id, ...invoice, invoice_number: invoiceNumber };
    };

    if (hasBothTypes) {
        // Create TWO separate invoices
        const groceryInvoice = await createInvoiceForItems(groceryItems, 'INV-G', 'grocery');
        const meatInvoice = await createInvoiceForItems(meatItems, 'INV-M', 'meat');

        // Update the order with both invoice references
        await updateDoc(doc(db, ORDERS, orderId), {
            invoice_number: groceryInvoice.invoice_number,
            invoice_id: groceryInvoice.id,
            split_invoices: [
                { id: groceryInvoice.id, invoice_number: groceryInvoice.invoice_number, category: 'grocery' },
                { id: meatInvoice.id, invoice_number: meatInvoice.invoice_number, category: 'meat' },
            ],
            updated_at: serverTimestamp(),
        });

        // Return the grocery invoice as the "primary" for backward compatibility
        return groceryInvoice;
    } else {
        // Single invoice (all items are the same type)
        const category = meatItems.length > 0 ? 'meat' : 'grocery';
        const invoice = await createInvoiceForItems(allItems, 'INV', category);

        // Update the order with the invoice number
        await updateDoc(doc(db, ORDERS, orderId), {
            invoice_number: invoice.invoice_number,
            invoice_id: invoice.id,
            updated_at: serverTimestamp(),
        });

        return invoice;
    }
};


// ═══════════════════════════════════════════════════════
//  REGENERATE INVOICE VAT FROM ORDER DATA
// ═══════════════════════════════════════════════════════

/**
 * Regenerate an invoice's line item VAT rates from its source order.
 * This fixes invoices that were generated before items had correct VAT rates.
 *
 * @param {string} invoiceId — Firestore invoice document ID
 * @returns {{ updated: boolean, changes: number }}
 */
export const regenerateInvoiceFromOrder = async (invoiceId) => {
    const invoiceSnap = await getDoc(doc(db, INVOICES, invoiceId));
    if (!invoiceSnap.exists()) throw new Error('Invoice not found');
    const invoice = invoiceSnap.data();

    if (invoice.type !== 'order' || !invoice.order_id) {
        return { updated: false, changes: 0 };
    }

    // Fetch the source order
    const orderSnap = await getDoc(doc(db, ORDERS, invoice.order_id));
    if (!orderSnap.exists()) {
        return { updated: false, changes: 0, reason: 'Order not found' };
    }
    const order = orderSnap.data();

    // Build a lookup from order items: item_id → { vat_rate, vat_exempt }
    const orderVatMap = {};
    (order.items || []).forEach(item => {
        orderVatMap[item.item_id] = {
            vat_rate: item.vat_rate ?? 0,
            vat_exempt: item.vat_exempt || false,
        };
    });

    // Update invoice line items with correct VAT from order
    let changes = 0;
    const updatedLineItems = (invoice.line_items || []).map(li => {
        const orderVat = orderVatMap[li.item_id];
        if (!orderVat) return li;

        const currentRate = li.vat_rate ?? 20;
        const correctRate = orderVat.vat_exempt ? 0 : orderVat.vat_rate;

        if (currentRate !== correctRate || li.vat_exempt !== orderVat.vat_exempt) {
            changes++;
            const netAmount = li.net_amount || ((li.unit_price || 0) * (li.quantity || 0));
            const vatAmount = netAmount * (correctRate / 100);
            return {
                ...li,
                vat_rate: correctRate,
                vat_exempt: orderVat.vat_exempt,
                vat_amount: Math.round(vatAmount * 100) / 100,
                gross_amount: Math.round((netAmount + vatAmount) * 100) / 100,
            };
        }
        return li;
    });

    if (changes === 0) return { updated: false, changes: 0 };

    // Recalculate totals
    const vatSummary = buildVatSummary(updatedLineItems);
    const totals = calculateTotals(updatedLineItems, invoice.discount_type, invoice.discount_value);

    await updateDoc(doc(db, INVOICES, invoiceId), {
        line_items: updatedLineItems,
        vat_summary: vatSummary,
        ...totals,
        updated_at: serverTimestamp(),
    });

    return { updated: true, changes };
};

/**
 * Regenerate VAT rates on ALL order invoices from their source orders.
 * @returns {{ total: number, updated: number, skipped: number, errors: number }}
 */
export const regenerateAllInvoiceVat = async () => {
    const q = query(collection(db, INVOICES), where('type', '==', 'order'));
    const snap = await getDocs(q);

    const results = { total: snap.size, updated: 0, skipped: 0, errors: 0 };

    for (const invDoc of snap.docs) {
        try {
            const result = await regenerateInvoiceFromOrder(invDoc.id);
            if (result.updated) {
                results.updated++;
                console.log(`✅ Fixed ${result.changes} VAT rate(s) on invoice ${invDoc.data().invoice_number}`);
            } else {
                results.skipped++;
            }
        } catch (err) {
            results.errors++;
            console.error(`❌ Failed to fix invoice ${invDoc.id}:`, err);
        }
    }

    console.log(`🔄 VAT regeneration complete: ${results.updated} fixed, ${results.skipped} already correct, ${results.errors} errors (out of ${results.total})`);
    return results;
};

// ═══════════════════════════════════════════════════════
//  UPDATE INVOICE (EDIT)
// ═══════════════════════════════════════════════════════

/**
 * Update an invoice's line items, discount, and recalculate totals.
 *
 * @param {string} invoiceId
 * @param {Object} updates — { line_items, discount_type, discount_value, notes }
 */
export const updateInvoice = async (invoiceId, updates) => {
    const { line_items, discount_type, discount_value, notes, status, sync_inventory = true } = updates;

    // Fetch existing invoice to compare quantity changes for Central Kitchen inventory adjustment
    let existingInvoice = null;
    try {
        const snap = await getDoc(doc(db, INVOICES, invoiceId));
        if (snap.exists()) {
            existingInvoice = snap.data();
        }
    } catch (e) {
        console.warn('Could not fetch existing invoice for stock sync:', e);
    }

    // Recalculate line item amounts
    const recalculatedItems = (line_items || []).map(item => {
        const netAmount = (item.unit_price || 0) * (item.quantity || 0);
        const vatRate = item.vat_exempt ? 0 : (item.vat_rate ?? 20);
        const vatAmount = netAmount * (vatRate / 100);
        return {
            ...item,
            net_amount: Math.round(netAmount * 100) / 100,
            vat_amount: Math.round(vatAmount * 100) / 100,
            gross_amount: Math.round((netAmount + vatAmount) * 100) / 100,
        };
    });

    // Sync inventory if line_items are being updated and existing invoice is present
    if (sync_inventory && existingInvoice && line_items) {
        const oldQtyMap = {};
        (existingInvoice.line_items || []).forEach(item => {
            if (item.item_id) {
                oldQtyMap[item.item_id] = (oldQtyMap[item.item_id] || 0) + (item.quantity || 0);
            }
        });

        const newQtyMap = {};
        recalculatedItems.forEach(item => {
            if (item.item_id) {
                newQtyMap[item.item_id] = (newQtyMap[item.item_id] || 0) + (item.quantity || 0);
            }
        });

        const allItemIds = new Set([...Object.keys(oldQtyMap), ...Object.keys(newQtyMap)]);
        for (const itemId of allItemIds) {
            const oldQty = oldQtyMap[itemId] || 0;
            const newQty = newQtyMap[itemId] || 0;
            const qtyDiff = oldQty - newQty; // Positive = reduced qty (add back stock), Negative = increased qty (deduct stock)

            if (qtyDiff !== 0) {
                try {
                    await adjustStock(
                        itemId,
                        qtyDiff,
                        `Invoice ${existingInvoice.invoice_number || invoiceId} quantity update (${oldQty} -> ${newQty})`
                    );
                } catch (err) {
                    console.error(`Failed to adjust inventory for item ${itemId} on invoice update:`, err);
                }
            }
        }
    }

    // Recalculate VAT summary
    const vatSummary = buildVatSummary(recalculatedItems);

    // Recalculate totals with discount
    const totals = calculateTotals(recalculatedItems, discount_type || 'none', discount_value || 0);

    const updateData = {
        line_items: recalculatedItems,
        vat_summary: vatSummary,
        ...totals,
        updated_at: serverTimestamp(),
    };

    if (notes !== undefined) {
        updateData.notes = notes;
    }
    if (status !== undefined) {
        updateData.status = status;
    }

    await updateDoc(doc(db, INVOICES, invoiceId), updateData);

    const statusChanged = status !== undefined && existingInvoice && status !== existingInvoice.status;
    await logAuditEvent({
        action: statusChanged ? 'invoice_status_changed' : 'invoice_updated',
        category: 'invoices',
        module: 'invoices',
        entity_type: 'invoice',
        entity_id: invoiceId,
        entity_label: existingInvoice?.invoice_number || invoiceId,
        old_status: statusChanged ? (existingInvoice.status || 'issued') : null,
        new_status: statusChanged ? status : null,
        status_changed: Boolean(statusChanged),
        details: `Updated invoice ${existingInvoice?.invoice_number || invoiceId} (grand total £${totals.grand_total?.toFixed?.(2) ?? totals.grand_total ?? 0})`,
    });

    return { id: invoiceId, ...updateData };
};

// ═══════════════════════════════════════════════════════
//  CONSOLIDATED DATA (DYNAMIC — NOT STORED)
// ═══════════════════════════════════════════════════════

/**
 * Get consolidated invoice data for a restaurant over a date range.
 * This is computed on-the-fly, NOT stored in Firestore.
 *
 * @param {string} restaurantId
 * @param {string|Date} dateFrom
 * @param {string|Date} dateTo
 * @returns {{ invoices: Array, aggregated: Object, byDate: Object }}
 */
export const getConsolidatedData = async (restaurantId, dateFrom, dateTo) => {
    // 1. Fetch all order invoices across every restaurant alias (UID, slug, trimmed name)
    const aliases = await resolveRestaurantIds(restaurantId);
    const cleanAliases = Array.from(new Set(
        aliases.flatMap(a => [String(a), String(a).trim()]).filter(Boolean)
    ));
    const aliasNormSet = new Set(cleanAliases.map(a => a.toLowerCase()));

    let rawDocs = [];
    if (cleanAliases.length > 0 && cleanAliases.length <= 10) {
        const q = query(
            collection(db, INVOICES),
            where('type', '==', 'order'),
            where('customer.restaurant_id', 'in', cleanAliases)
        );
        const snap = await getDocs(q);
        rawDocs = snap.docs;
    } else {
        const snap = await getDocs(query(collection(db, INVOICES), where('type', '==', 'order')));
        rawDocs = snap.docs.filter(d => {
            const cust = d.data().customer || {};
            const cid = String(cust.restaurant_id || '').trim().toLowerCase();
            const cname = String(cust.restaurant_name || cust.name || '').trim().toLowerCase();
            return aliasNormSet.has(cid) || aliasNormSet.has(cname);
        });
    }

    const from = toFilterDate(dateFrom, false);
    const to = toFilterDate(dateTo, true);

    // 2. Filter by date range client-side
    let invoices = rawDocs.map(d => {
        const data = d.data();
        return {
            id: d.id,
            ...data,
            invoice_date: convertTimestamp(data.invoice_date),
            supply_date: convertTimestamp(data.supply_date),
            created_at: convertTimestamp(data.created_at),
            updated_at: convertTimestamp(data.updated_at),
        };
    }).filter(inv => {
        const invDate = inv.invoice_date || inv.created_at;
        if (!invDate) return false;
        if (from && invDate < from) return false;
        if (to && invDate > to) return false;
        return true;
    });

    // Sort by date ascending
    invoices.sort((a, b) => (a.invoice_date || 0) - (b.invoice_date || 0));

    // 3. Group by date
    const byDate = {};
    invoices.forEach(inv => {
        const dateKey = (inv.invoice_date || inv.created_at).toLocaleDateString('en-GB', {
            day: '2-digit', month: 'short', year: 'numeric'
        });
        if (!byDate[dateKey]) {
            byDate[dateKey] = [];
        }
        byDate[dateKey].push(inv);
    });

    // 4. Aggregate totals
    const aggregated = {
        invoice_count: invoices.length,
        subtotal: 0,
        total_vat: 0,
        total_discount: 0,
        grand_total: 0,
    };

    // 5. Aggregate line items across all invoices
    const itemMap = {};
    invoices.forEach(inv => {
        aggregated.subtotal += inv.subtotal || 0;
        aggregated.total_vat += inv.total_vat || 0;
        aggregated.total_discount += inv.discount_amount || 0;
        aggregated.grand_total += inv.grand_total || 0;

        (inv.line_items || []).forEach(item => {
            const key = item.item_id || item.description;
            if (!itemMap[key]) {
                itemMap[key] = {
                    ...item,
                    quantity: 0,
                    net_amount: 0,
                    vat_amount: 0,
                    gross_amount: 0,
                };
            }
            itemMap[key].quantity += item.quantity || 0;
            itemMap[key].net_amount += item.net_amount || 0;
            itemMap[key].vat_amount += item.vat_amount || 0;
            itemMap[key].gross_amount += item.gross_amount || 0;
        });
    });

    // Round aggregated values
    aggregated.subtotal = Math.round(aggregated.subtotal * 100) / 100;
    aggregated.total_vat = Math.round(aggregated.total_vat * 100) / 100;
    aggregated.total_discount = Math.round(aggregated.total_discount * 100) / 100;
    aggregated.grand_total = Math.round(aggregated.grand_total * 100) / 100;

    const aggregatedItems = Object.values(itemMap).map(item => ({
        ...item,
        net_amount: Math.round(item.net_amount * 100) / 100,
        vat_amount: Math.round(item.vat_amount * 100) / 100,
        gross_amount: Math.round(item.gross_amount * 100) / 100,
    })).sort((a, b) => (a.description || '').localeCompare(b.description || ''));

    aggregated.line_items = aggregatedItems;
    aggregated.vat_summary = buildVatSummary(aggregatedItems);

    return { invoices, aggregated, byDate };
};

// ═══════════════════════════════════════════════════════
//  FETCH INVOICES
// ═══════════════════════════════════════════════════════

/**
 * Fetch invoices with optional filters.
 * @param {Object} filters — { type, restaurant_id, date_from, date_to, status }
 */
export const getInvoices = async (filters = {}) => {
    const parsedFrom = filters.date_from ? toFilterDate(filters.date_from, false) : null;
    const bufferedFrom = parsedFrom ? new Date(parsedFrom.getTime() - 7 * 86400000) : null;
    const cacheKey = bufferedFrom ? `invoices:from:${bufferedFrom.getTime()}` : 'invoices:all';

    let invoices = await cachedQuery(cacheKey, async () => {
        const q = bufferedFrom
            ? query(collection(db, INVOICES), where('created_at', '>=', Timestamp.fromDate(bufferedFrom)))
            : collection(db, INVOICES);
        const snap = await getDocs(q);
        const list = snap.docs.map(d => {
            const data = d.data();
            return {
                id: d.id,
                ...data,
                invoice_date: convertTimestamp(data.invoice_date),
                supply_date: convertTimestamp(data.supply_date),
                date_from: convertTimestamp(data.date_from),
                date_to: convertTimestamp(data.date_to),
                created_at: convertTimestamp(data.created_at),
                updated_at: convertTimestamp(data.updated_at),
            };
        });
        list.sort((a, b) => (b.invoice_date || b.created_at || 0) - (a.invoice_date || a.created_at || 0));
        return list;
    }, { ttlMs: 45000 });

    if (filters.type) {
        invoices = invoices.filter(inv => inv.type === filters.type);
    }

    if (filters.restaurant_id || filters.restaurant_name) {
        const aliases = await resolveRestaurantIds(filters.restaurant_id, filters.restaurant_name || '');
        const cleanAliases = Array.from(new Set(
            aliases.flatMap(a => [String(a), String(a).trim()]).filter(Boolean)
        ));
        const aliasNormSet = new Set(cleanAliases.map(a => a.toLowerCase()));
        if (aliasNormSet.size > 0) {
            invoices = invoices.filter(inv => {
                const cid = String(inv.customer?.restaurant_id || '').trim().toLowerCase();
                const cname = String(inv.customer?.restaurant_name || inv.customer?.name || '').trim().toLowerCase();
                return aliasNormSet.has(cid) || aliasNormSet.has(cname);
            });
        }
    }

    // Client-side date filtering (Europe/London safe day bounds)
    if (filters.date_from) {
        const from = toFilterDate(filters.date_from, false);
        if (from) {
            invoices = invoices.filter(inv => {
                const d = inv.invoice_date || inv.created_at;
                return d && d >= from;
            });
        }
    }
    if (filters.date_to) {
        const to = toFilterDate(filters.date_to, true);
        if (to) {
            invoices = invoices.filter(inv => {
                const d = inv.invoice_date || inv.created_at;
                return d && d <= to;
            });
        }
    }
    if (filters.status) {
        const targetStatus = filters.status.toLowerCase();
        invoices = invoices.filter(inv => (inv.status || 'issued').toLowerCase() === targetStatus);
    }

    return invoices;
};

/**
 * Get a single invoice by ID.
 */
export const getInvoiceById = async (invoiceId) => {
    const snap = await getDoc(doc(db, INVOICES, invoiceId));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
        id: snap.id,
        ...data,
        invoice_date: convertTimestamp(data.invoice_date),
        supply_date: convertTimestamp(data.supply_date),
        date_from: convertTimestamp(data.date_from),
        date_to: convertTimestamp(data.date_to),
        created_at: convertTimestamp(data.created_at),
        updated_at: convertTimestamp(data.updated_at),
    };
};

/**
 * Update invoice status (e.g., paid, void).
 * Supports both order invoices ('invoices') and production invoices ('production_invoices').
 */
export const updateInvoiceStatus = async (invoiceId, status) => {
    if (!invoiceId) throw new Error('Missing invoiceId');
    const cleanStatus = (status || 'issued').toLowerCase();
    const actor = getCurrentActor();

    // 1. Try order invoices collection
    try {
        const invRef = doc(db, 'invoices', invoiceId);
        const snap = await getDoc(invRef);
        if (snap.exists()) {
            const prev = snap.data();
            await updateDoc(invRef, {
                status: cleanStatus,
                status_changed_by: actor,
                updated_at: serverTimestamp(),
            });
            invalidateCache('invoices', 'analytics');
            await logAuditEvent({
                action: 'invoice_status_changed',
                category: 'invoices',
                module: 'invoices',
                entity_type: 'invoice',
                entity_id: invoiceId,
                entity_label: prev.invoice_number || invoiceId,
                old_status: prev.status || 'issued',
                new_status: cleanStatus,
                status_changed: true,
                details: `Changed invoice ${prev.invoice_number || invoiceId} status from "${prev.status || 'issued'}" to "${cleanStatus}"`,
                actor,
            });
            return { id: invoiceId, status: cleanStatus };
        }
    } catch (err) {
        console.warn('Check in invoices failed:', err);
    }

    // 2. Try production invoices collection
    try {
        const prodRef = doc(db, 'production_invoices', invoiceId);
        const prodSnap = await getDoc(prodRef);
        if (prodSnap.exists()) {
            const prev = prodSnap.data();
            await updateDoc(prodRef, {
                status: cleanStatus,
                status_changed_by: actor,
                updated_at: serverTimestamp(),
            });
            await logAuditEvent({
                action: 'invoice_status_changed',
                category: 'invoices',
                module: 'invoices',
                entity_type: 'production_invoice',
                entity_id: invoiceId,
                entity_label: prev.invoice_number || invoiceId,
                old_status: prev.status || 'issued',
                new_status: cleanStatus,
                status_changed: true,
                details: `Changed production invoice ${prev.invoice_number || invoiceId} status from "${prev.status || 'issued'}" to "${cleanStatus}"`,
                actor,
            });
            return { id: invoiceId, status: cleanStatus };
        }
    } catch (err) {
        console.warn('Check in production_invoices failed:', err);
    }

    // 3. Fallback direct updates if snap check failed
    try {
        await updateDoc(doc(db, 'invoices', invoiceId), {
            status: cleanStatus,
            status_changed_by: actor,
            updated_at: serverTimestamp(),
        });
    } catch (err) {
        await updateDoc(doc(db, 'production_invoices', invoiceId), {
            status: cleanStatus,
            status_changed_by: actor,
            updated_at: serverTimestamp(),
        });
    }

    await logAuditEvent({
        action: 'invoice_status_changed',
        category: 'invoices',
        module: 'invoices',
        entity_type: 'invoice',
        entity_id: invoiceId,
        entity_label: invoiceId,
        new_status: cleanStatus,
        status_changed: true,
        details: `Changed invoice ${invoiceId} status to "${cleanStatus}"`,
        actor,
    });

    return { id: invoiceId, status: cleanStatus };
};

// ═══════════════════════════════════════════════════════
//  FETCH RESTAURANTS LIST
// ═══════════════════════════════════════════════════════

/**
 * Get all restaurant users for dropdown filters.
 */
export const getRestaurantUsers = async () => {
    try {
        const q = query(
            collection(db, 'users'),
            where('role', 'in', ['restaurant_manager', 'restaurant_manager_non_managed'])
        );
        const snap = await getDocs(q);
        return snap.docs.map(d => {
            const data = d.data();
            const restName = (data.restaurant_name || data.name || 'Unnamed Restaurant').trim();
            const aliases = Array.from(new Set([
                d.id,
                data.restaurant_id,
                restName,
                data.name,
            ].filter(Boolean).map(v => String(v).trim().toLowerCase())));
            return {
                id: d.id,
                restaurant_id: data.restaurant_id || d.id,
                name: restName,
                aliases,
                email: data.email || '',
                phone: data.phone || '',
                address: data.address || '',
            };
        }).sort((a, b) => a.name.localeCompare(b.name));
    } catch (err) {
        console.error('Failed to load restaurants', err);
        return [];
    }
};
