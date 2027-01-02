/**
 * Order Service — Firestore CRUD for Restaurant → Central Kitchen Orders
 *
 * Order Lifecycle:
 *   pending → ready_for_pickup → out_for_delivery → delivered
 *                                                  → cancelled (from pending only)
 */

import {
    collection,
    doc,
    getDoc,
    getDocs,
    addDoc,
    updateDoc,
    query,
    where,
    orderBy,
    serverTimestamp,
    onSnapshot,
    Timestamp,
    increment,
    runTransaction,
} from 'firebase/firestore';
import { db } from '../firebase';
import { deductStockFIFO, adjustStock } from './inventoryService';
import { generateOrderInvoice, getInvoiceById, updateInvoice } from './invoiceService';
import { addStockFromDelivery, resolveRestaurantIds } from './restaurantInventoryService';
import { logAuditEvent, getCurrentActor } from './auditService';
import { cachedQuery, invalidateCache } from '../utils/queryCache';

// ─── COLLECTION ───
const ORDERS = 'orders';
const BATCHES = 'inventory_batches';

// ─── STATUS CONSTANTS ───
export const ORDER_STATUSES = [
    { value: 'pending', label: 'Pending', color: '#f59e0b', icon: '🕐' },
    { value: 'ready_for_pickup', label: 'Ready for Pickup', color: '#3b82f6', icon: '📦' },
    { value: 'assigned', label: 'Assigned', color: '#6366f1', icon: '👤' },
    { value: 'picked_up', label: 'Picked Up', color: '#8b5cf6', icon: '📋' },
    { value: 'out_for_delivery', label: 'Out for Delivery', color: '#a855f7', icon: '🚚' },
    { value: 'delivered', label: 'Delivered', color: '#22c55e', icon: '✅' },
    { value: 'cancelled', label: 'Cancelled', color: '#ef4444', icon: '❌' },
];

export const getStatusInfo = (status) =>
    ORDER_STATUSES.find(s => s.value === status) || ORDER_STATUSES[0];

// ═══════════════════════════════════════════
// ORDER NUMBER GENERATION
// ═══════════════════════════════════════════

const generateOrderNumber = async () => {
    const year = new Date().getFullYear();
    const ordersRef = collection(db, ORDERS);
    const snap = await getDocs(ordersRef);
    const num = snap.size + 1;
    return `ORD-${year}-${String(num).padStart(4, '0')}`;
};

/**
 * Create a new order from a restaurant.
 *
 * @param {Object} orderData
 * @param {string} orderData.restaurant_id — UID of the restaurant user
 * @param {string} orderData.restaurant_name
 * @param {Array}  orderData.items — [{ item_id, item_name, item_type, unit, quantity, cost_price, selling_price, vat_rate, vat_exempt }]
 * @param {string} orderData.created_by — UID of the user placing the order
 * @param {string} orderData.notes — optional order notes
 */
export const createOrder = async (orderData) => {
    const { restaurant_id, restaurant_name, items, created_by, notes } = orderData;

    // ── Resolve canonical restaurant name from Firestore user profile ──
    // The client may pass a person's name, a stale value, or a generated slug.
    // Always look up the authoritative restaurant_name from the users collection.
    let resolvedRestaurantName = restaurant_name || '';
    try {
        // restaurant_id may be a UID (restaurant user doc) or a slug
        const userDoc = await getDoc(doc(db, 'users', restaurant_id));
        if (userDoc.exists()) {
            const profile = userDoc.data();
            resolvedRestaurantName = profile.restaurant_name || profile.name || restaurant_name || '';
        } else if (!resolvedRestaurantName) {
            // Fallback: scan users collection for matching restaurant_id field
            const usersSnap = await getDocs(collection(db, 'users'));
            const match = usersSnap.docs.find(d => {
                const u = d.data();
                return u.restaurant_id === restaurant_id ||
                    (u.restaurant_name || '').toLowerCase() === (restaurant_id || '').toLowerCase();
            });
            if (match) {
                const profile = match.data();
                resolvedRestaurantName = profile.restaurant_name || profile.name || restaurant_name || '';
            }
        }
    } catch (err) {
        console.warn('Could not resolve restaurant name from profile:', err);
        // Continue with the supplied name as fallback
    }

    // Calculate totals
    let subtotal = 0;
    let vatAmount = 0;

    const processedItems = items.map(item => {
        const lineTotal = (item.selling_price || 0) * item.quantity;
        const itemVatRate = item.vat_exempt ? 0 : (item.vat_rate ?? 20);
        const itemVat = lineTotal * (itemVatRate / 100);

        subtotal += lineTotal;
        vatAmount += itemVat;

        return {
            item_id: item.item_id,
            item_name: item.item_name,
            item_type: item.item_type || 'grocery',
            category_name: item.category_name || '',
            unit: item.unit || 'kg',
            base_unit: item.base_unit || item.unit || 'kg',
            quantity: item.quantity,
            base_quantity: item.unit_conversion?.has_conversion
                ? Math.round(item.quantity * (item.unit_conversion.base_factor || 1) * 100) / 100
                : item.quantity,
            cost_price: item.cost_price || 0,
            selling_price: item.selling_price || 0,
            vat_rate: itemVatRate,
            vat_exempt: item.vat_exempt || false,
            line_total: lineTotal,
            vat_amount: itemVat,
        };
    });

    const orderNumber = await generateOrderNumber();

    const order = {
        order_number: orderNumber,
        restaurant_id,
        restaurant_name: resolvedRestaurantName,
        status: 'pending',
        items: processedItems,
        item_count: processedItems.length,
        subtotal: Math.round(subtotal * 100) / 100,
        vat_amount: Math.round(vatAmount * 100) / 100,
        total: Math.round((subtotal + vatAmount) * 100) / 100,
        notes: notes || '',
        // Delivery fields
        delivery_partner_id: null,
        delivery_partner_name: null,
        delivery_notes: '',
        delivery_signature: null,
        // Invoice
        invoice_number: null,
        // Timestamps
        created_by,
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
        ready_at: null,
        dispatched_at: null,
        delivered_at: null,
        cancelled_at: null,
    };

    const docRef = await addDoc(collection(db, ORDERS), order);
    await logAuditEvent({
        action: 'order_created',
        category: 'orders',
        module: 'orders',
        entity_type: 'order',
        entity_id: docRef.id,
        entity_label: orderNumber,
        new_status: 'pending',
        status_changed: true,
        details: `Order ${orderNumber} created for ${resolvedRestaurantName} (${processedItems.length} items, £${order.total.toFixed(2)})`,
        metadata: { restaurant_id, restaurant_name: resolvedRestaurantName, total: order.total },
    });
    return { id: docRef.id, ...order };
};


// ═══════════════════════════════════════════
// READ ORDERS
// ═══════════════════════════════════════════

const convertTimestamp = (ts) => {
    if (!ts) return null;
    if (ts.toDate) return ts.toDate();
    if (ts instanceof Date) return ts;
    return new Date(ts);
};

/**
 * Fetch orders with optional filters.
 * @param {Object} filters — { status, restaurant_id, date_from, date_to }
 */
export const getOrders = async (filters = {}) => {
    let orders = await cachedQuery(
        filters.date_from
            ? `orders:from:${new Date(filters.date_from).toISOString().slice(0, 10)}`
            : filters.status
                ? `orders:status:${filters.status}`
                : 'orders:all',
        async () => {
            const constraints = [];
            if (filters.date_from) {
                const df = new Date(filters.date_from);
                df.setHours(0, 0, 0, 0);
                constraints.push(where('created_at', '>=', Timestamp.fromDate(new Date(df.getTime() - 86400000))));
            } else if (filters.status) {
                constraints.push(where('status', '==', filters.status));
            }
            const q = constraints.length ? query(collection(db, ORDERS), ...constraints) : collection(db, ORDERS);
            const snap = await getDocs(q);
            const list = snap.docs.map(d => ({
                id: d.id,
                ...d.data(),
                created_at: convertTimestamp(d.data().created_at),
                updated_at: convertTimestamp(d.data().updated_at),
                ready_at: convertTimestamp(d.data().ready_at),
                assigned_at: convertTimestamp(d.data().assigned_at),
                picked_up_at: convertTimestamp(d.data().picked_up_at),
                dispatched_at: convertTimestamp(d.data().dispatched_at),
                delivered_at: convertTimestamp(d.data().delivered_at),
                cancelled_at: convertTimestamp(d.data().cancelled_at),
            }));
            list.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
            return list;
        },
        { ttlMs: 25000 }
    );

    if (filters.status) {
        orders = orders.filter(o => o.status === filters.status);
    }

    if (filters.restaurant_id || filters.restaurant_name) {
        const aliases = await resolveRestaurantIds(filters.restaurant_id, filters.restaurant_name || '');
        const cleanAliases = Array.from(new Set(
            aliases.flatMap(a => [String(a), String(a).trim()]).filter(Boolean)
        ));
        const aliasNormSet = new Set(cleanAliases.map(a => a.toLowerCase()));
        if (aliasNormSet.size > 0) {
            orders = orders.filter(o => {
                const rid = String(o.restaurant_id || '').trim().toLowerCase();
                const rname = String(o.restaurant_name || '').trim().toLowerCase();
                return aliasNormSet.has(rid) || aliasNormSet.has(rname);
            });
        }
    }

    // Client-side date filtering
    if (filters.date_from) {
        const from = new Date(filters.date_from);
        from.setHours(0, 0, 0, 0);
        orders = orders.filter(o => o.created_at && o.created_at >= from);
    }
    if (filters.date_to) {
        const to = new Date(filters.date_to);
        to.setHours(23, 59, 59, 999);
        orders = orders.filter(o => o.created_at && o.created_at <= to);
    }

    return orders;
};

/**
 * Get a single order by ID.
 */
export const getOrderById = async (orderId) => {
    const snap = await getDoc(doc(db, ORDERS, orderId));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
        id: snap.id,
        ...data,
        created_at: convertTimestamp(data.created_at),
        updated_at: convertTimestamp(data.updated_at),
        ready_at: convertTimestamp(data.ready_at),
        dispatched_at: convertTimestamp(data.dispatched_at),
        delivered_at: convertTimestamp(data.delivered_at),
        cancelled_at: convertTimestamp(data.cancelled_at),
    };
};

/**
 * Get all orders for a specific restaurant.
 */
export const getRestaurantOrders = async (restaurantId) => {
    return getOrders({ restaurant_id: restaurantId });
};

/**
 * Get undelivered orders (ready for pickup).
 */
export const getUndeliveredOrders = async () => {
    return getOrders({ status: 'ready_for_pickup' });
};

// ═══════════════════════════════════════════
// REAL-TIME LISTENERS (onSnapshot)
// ═══════════════════════════════════════════

const mapOrderDoc = (d) => ({
    id: d.id,
    ...d.data(),
    created_at: convertTimestamp(d.data().created_at),
    updated_at: convertTimestamp(d.data().updated_at),
    ready_at: convertTimestamp(d.data().ready_at),
    assigned_at: convertTimestamp(d.data().assigned_at),
    picked_up_at: convertTimestamp(d.data().picked_up_at),
    dispatched_at: convertTimestamp(d.data().dispatched_at),
    delivered_at: convertTimestamp(d.data().delivered_at),
    cancelled_at: convertTimestamp(d.data().cancelled_at),
});

/**
 * Subscribe to orders (admin/CK) with optional Firestore scope (`dateFrom`, `status`, `statuses`)
 * so views like Today's Orders & Delivery Pool don't download years of historical orders on mount.
 * @param {Function} callback  — receives sorted order array on each change
 * @param {Object} [options]   — { dateFrom?: Date, status?: string, statuses?: string[] }
 * @returns {Function} unsubscribe
 */
export const subscribeToOrders = (callback, options = {}) => {
    const constraints = [];
    if (options.status) {
        constraints.push(where('status', '==', options.status));
    } else if (Array.isArray(options.statuses) && options.statuses.length > 0 && options.statuses.length <= 10) {
        constraints.push(where('status', 'in', options.statuses));
    } else if (options.dateFrom instanceof Date && !isNaN(options.dateFrom.getTime())) {
        constraints.push(where('created_at', '>=', Timestamp.fromDate(options.dateFrom)));
    } else {
        constraints.push(orderBy('created_at', 'desc'));
    }

    const q = query(collection(db, ORDERS), ...constraints);
    return onSnapshot(q, (snap) => {
        const orders = snap.docs.map(mapOrderDoc);
        orders.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
        callback(orders);
    });
};

/**
 * Subscribe to a restaurant's orders.
 * @param {string} restaurantId
 * @param {Function} callback
 * @returns {Function} unsubscribe
 */
export const subscribeToRestaurantOrders = (restaurantId, callback) => {
    let active = true;
    let innerUnsub = null;

    const start = async () => {
        if (!restaurantId || restaurantId === 'all') {
            innerUnsub = onSnapshot(collection(db, ORDERS), (snap) => {
                const orders = snap.docs.map(mapOrderDoc);
                orders.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
                callback(orders);
            }, (err) => {
                console.error('subscribeToRestaurantOrders error:', err);
            });
            return;
        }

        const aliases = await resolveRestaurantIds(restaurantId);
        if (!active) return;

        const cleanAliases = Array.from(new Set(
            aliases.flatMap(a => [String(a), String(a).trim()]).filter(Boolean)
        ));
        const aliasNormSet = new Set(cleanAliases.map(a => a.toLowerCase()));

        const q = (cleanAliases.length > 0 && cleanAliases.length <= 10)
            ? query(collection(db, ORDERS), where('restaurant_id', 'in', cleanAliases))
            : collection(db, ORDERS);

        innerUnsub = onSnapshot(q, (snap) => {
            let orders = snap.docs.map(mapOrderDoc);
            if (cleanAliases.length > 10 || cleanAliases.length === 0) {
                orders = orders.filter(o =>
                    aliasNormSet.has(String(o.restaurant_id || '').trim().toLowerCase()) ||
                    aliasNormSet.has(String(o.restaurant_name || '').trim().toLowerCase())
                );
            }
            orders.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
            callback(orders);
        }, (err) => {
            console.error('subscribeToRestaurantOrders error:', err);
        });
    };

    start();

    return () => {
        active = false;
        if (innerUnsub) innerUnsub();
    };
};

/**
 * Subscribe to a delivery partner's orders.
 * @param {string} partnerId
 * @param {Function} callback
 * @returns {Function} unsubscribe
 */
export const subscribeToDeliveryPartnerOrders = (partnerId, callback) => {
    const q = query(
        collection(db, ORDERS),
        where('delivery_partner_id', '==', partnerId),
        orderBy('created_at', 'desc')
    );
    return onSnapshot(q, (snap) => {
        const orders = snap.docs.map(mapOrderDoc);
        orders.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
        callback(orders);
    });
};

// ═══════════════════════════════════════════
// UPDATE ORDER STATUS
// ═══════════════════════════════════════════

/**
 * Mark pending orders as "ready for pickup".
 * This is where stock gets deducted from CK inventory (FIFO).
 *
 * @param {string} orderId
 */
export const markReadyForPickup = async (orderId) => {
    const orderRef = doc(db, ORDERS, orderId);

    // Atomically lock the order from 'pending' -> 'preparing_dispatch' so concurrent
    // clicks or duplicate requests cannot deduct stock twice for the same order.
    const order = await runTransaction(db, async (tx) => {
        const snap = await tx.get(orderRef);
        if (!snap.exists()) throw new Error('Order not found');
        const data = snap.data();
        if (data.status !== 'pending') {
            throw new Error('Order is not in pending status');
        }
        tx.update(orderRef, {
            status: 'preparing_dispatch',
            updated_at: serverTimestamp(),
        });
        return { id: snap.id, ...data };
    });

    // Aggregate duplicate item_ids if any exist on the order
    const itemsMap = new Map();
    for (const item of (order.items || [])) {
        const key = item.item_id || item.item_name;
        if (!itemsMap.has(key)) {
            itemsMap.set(key, { ...item, quantity: Number(item.quantity || 0) });
        } else {
            itemsMap.get(key).quantity += Number(item.quantity || 0);
        }
    }
    const aggregatedItems = Array.from(itemsMap.values());

    // Deduct stock from CK inventory using FIFO batches (for any batched item, or direct decrement if unbatched)
    const batchAllocations = [];
    for (const item of aggregatedItems) {
        try {
            const consumed = await deductStockFIFO(item.item_id, item.quantity);
            await updateDoc(doc(db, 'inventory_items', item.item_id), {
                total_sold: increment(item.quantity),
                updated_at: serverTimestamp(),
            }).catch(() => {});
            batchAllocations.push({
                item_id: item.item_id,
                item_name: item.item_name,
                quantity: item.quantity,
                batches: consumed,
            });
        } catch (err) {
            console.error(`Failed to deduct stock for ${item.item_name}:`, err);
        }
    }

    // ── Build dispatch QR items with traceability ──
    const dispatchQrItems = [];
    const BATCHES_COLL = 'inventory_batches';

    for (const alloc of batchAllocations) {
        const batchNumbers = [];
        const traceability = [];

        for (const b of (alloc.batches || [])) {
            batchNumbers.push(b.batch_number || b.batch_id);
            try {
                const bSnap = await getDoc(doc(db, BATCHES_COLL, b.batch_id));
                if (bSnap.exists()) {
                    const bData = bSnap.data();
                    const prodNumber = bData.production_number || null;
                    const prodBatch = bData.batch_number || b.batch_number;
                    const prodItem = bData.item_name || alloc.item_name;
                    const prodQty = bData.initial_quantity || bData.quantity || null;

                    // If the batch has stored traceability_chain (from production), use it
                    if (bData.traceability_chain?.length) {
                        const enriched = bData.traceability_chain.map(tc => ({
                            ...tc,
                            production_number: tc.production_number || prodNumber,
                            production_batch: tc.production_batch || prodBatch,
                            production_item: tc.product_name || prodItem,
                            production_quantity: tc.production_quantity || prodQty,
                        }));
                        traceability.push(...enriched);
                    } else if (prodNumber) {
                        traceability.push({
                            vendor: bData.vendor_name || bData.supplier || 'Central Kitchen',
                            production_number: prodNumber,
                            production_batch: prodBatch,
                            production_item: prodItem,
                            production_quantity: prodQty,
                            batch_number: prodBatch,
                        });
                    } else {
                        // Build basic traceability from batch data
                        traceability.push({
                            vendor: bData.vendor_name || bData.supplier || bData.vendor || 'Supplier',
                            batch_number: bData.batch_number,
                            item_name: bData.item_name,
                            source: bData.source || 'purchase',
                            production_number: bData.production_number || null,
                            po_number: bData.po_number || null,
                        });
                    }
                }
            } catch (err) {
                console.warn('QR traceability lookup failed:', err);
            }
        }

        dispatchQrItems.push({
            item_id: alloc.item_id,
            item_name: alloc.item_name,
            quantity: alloc.quantity,
            unit: (order.items.find(i => i.item_id === alloc.item_id) || {}).unit || 'kg',
            batch_numbers: batchNumbers,
            qr_scan_url: `/scan?order=${orderId}&item=${alloc.item_id}`,
            traceability,
        });
    }

    // Generate full invoice document (this returns the generated invoice_number)
    const invoice = await generateOrderInvoice(orderId);

    // Update order
    const actor = getCurrentActor();
    await updateDoc(orderRef, {
        status: 'ready_for_pickup',
        batch_allocations: batchAllocations,
        dispatch_qr_items: dispatchQrItems,
        invoice_number: invoice.invoice_number,
        invoice_id: invoice.id,
        status_changed_by: actor,
        ready_at: serverTimestamp(),
        updated_at: serverTimestamp(),
    });
    invalidateCache('orders', 'inv', 'analytics');

    await logAuditEvent({
        action: 'order_status_changed',
        category: 'orders',
        module: 'orders',
        entity_type: 'order',
        entity_id: orderId,
        entity_label: order.order_number || orderId,
        old_status: order.status,
        new_status: 'ready_for_pickup',
        status_changed: true,
        details: `Marked ${order.order_number || orderId} (${order.restaurant_name}) ready for pickup; invoice ${invoice.invoice_number} generated`,
        metadata: { restaurant_name: order.restaurant_name, invoice_number: invoice.invoice_number },
    });

    return { invoiceNumber: invoice.invoice_number, batchAllocations, dispatchQrItems };
};

/**
 * Bulk mark multiple orders as ready for pickup.
 * @param {Array<string>} orderIds
 */
export const bulkMarkReady = async (orderIds) => {
    const results = [];
    for (const id of orderIds) {
        try {
            const result = await markReadyForPickup(id);
            results.push({ id, success: true, ...result });
        } catch (err) {
            results.push({ id, success: false, error: err.message });
        }
    }
    return results;
};

/**
 * Delivery partner self-assigns an order.
 */
export const assignDeliveryPartner = async (orderId, partnerId, partnerName) => {
    const order = await getOrderById(orderId);
    if (!order || order.status !== 'ready_for_pickup') {
        throw new Error('Order is not ready for pickup');
    }

    const actor = getCurrentActor();
    const orderRef = doc(db, ORDERS, orderId);
    await updateDoc(orderRef, {
        status: 'assigned',
        delivery_partner_id: partnerId,
        delivery_partner_name: partnerName,
        status_changed_by: actor,
        assigned_at: serverTimestamp(),
        updated_at: serverTimestamp(),
    });
    invalidateCache('orders', 'analytics');

    await logAuditEvent({
        action: 'order_status_changed',
        category: 'deliveries',
        module: 'deliveries',
        entity_type: 'order',
        entity_id: orderId,
        entity_label: order.order_number || orderId,
        old_status: order.status,
        new_status: 'assigned',
        status_changed: true,
        details: `Order ${order.order_number || orderId} claimed by delivery partner ${partnerName}`,
        metadata: { delivery_partner_id: partnerId, delivery_partner_name: partnerName },
    });
};

/**
 * Admin assigns a delivery partner to an order.
 */
export const adminAssignDeliveryPartner = async (orderId, partnerId, partnerName) => {
    const order = await getOrderById(orderId);
    if (!order || order.status !== 'ready_for_pickup') {
        throw new Error('Order is not ready for pickup');
    }

    const actor = getCurrentActor();
    const orderRef = doc(db, ORDERS, orderId);
    await updateDoc(orderRef, {
        status: 'assigned',
        delivery_partner_id: partnerId,
        delivery_partner_name: partnerName,
        status_changed_by: actor,
        assigned_at: serverTimestamp(),
        admin_assigned: true,
        updated_at: serverTimestamp(),
    });
    invalidateCache('orders', 'analytics');

    await logAuditEvent({
        action: 'order_status_changed',
        category: 'deliveries',
        module: 'deliveries',
        entity_type: 'order',
        entity_id: orderId,
        entity_label: order.order_number || orderId,
        old_status: order.status,
        new_status: 'assigned',
        status_changed: true,
        details: `Assigned delivery partner ${partnerName} to ${order.order_number || orderId}`,
        metadata: { delivery_partner_id: partnerId, delivery_partner_name: partnerName },
    });
};

/**
 * Delivery partner confirms pickup — verifies items and records missing items.
 * After verification, status moves to out_for_delivery.
 *
 * @param {string} orderId
 * @param {Object} verificationData
 * @param {Array}  verificationData.verifiedItems — items with confirmed quantities
 * @param {Array}  verificationData.missingItems — items that are missing or have quantity discrepancies
 */
export const pickupOrder = async (orderId, { verifiedItems, missingItems }) => {
    const order = await getOrderById(orderId);
    if (!order || order.status !== 'assigned') {
        throw new Error('Order is not in assigned status');
    }

    let updatedItems = order.items || [];
    let newSubtotal = order.subtotal || 0;
    let newVatAmount = order.vat_amount || 0;
    let newTotal = order.total || 0;
    let newItemCount = order.item_count || 0;

    // Rebuild the order items array so the UI displays the verified quantities correctly
    if (missingItems && missingItems.length > 0) {
        updatedItems = updatedItems.map(item => {
            const verified = (verifiedItems || []).find(vi => vi.item_id === item.item_id);
            if (verified) {
                const quantity = verified.quantity;
                const base_quantity = item.quantity > 0
                    ? Number(((item.base_quantity || item.quantity) / item.quantity * quantity).toFixed(2))
                    : quantity;
                const line_total = quantity * (item.selling_price || 0);
                const vat_amount = (line_total * (item.vat_rate || 0)) / 100;

                return { ...item, quantity, base_quantity, line_total, vat_amount };
            }
            return item;
        }).filter(item => item.quantity > 0);

        newSubtotal = updatedItems.reduce((sum, item) => sum + (item.line_total || 0), 0);
        newVatAmount = updatedItems.reduce((sum, item) => sum + (item.vat_amount || 0), 0);
        newTotal = newSubtotal + newVatAmount;
        newItemCount = updatedItems.length;
    }

    // `batch_allocations` is the traceability source of truth. Previously it
    // retained the requested quantity after a driver reduced a line (5 kg → 4
    // kg), so the invoice was correct but the genealogy still claimed 5 kg.
    // Trim each allocation to the verified quantity and return the unused part
    // to the exact FIFO batch that supplied it.
    const verifiedByItemId = new Map((verifiedItems || []).map(item => [item.item_id, Number(item.quantity) || 0]));
    const updatedAllocations = [];
    for (const allocation of (order.batch_allocations || [])) {
        if (!verifiedByItemId.has(allocation.item_id)) {
            updatedAllocations.push(allocation);
            continue;
        }

        let qtyToKeep = Math.max(0, verifiedByItemId.get(allocation.item_id));
        const updatedBatches = [];
        let releasedQty = 0;
        for (const batch of (allocation.batches || [])) {
            const allocatedQty = Number(batch.quantity_deducted ?? batch.quantity ?? 0);
            const keptQty = Math.min(allocatedQty, qtyToKeep);
            const release = Math.max(0, allocatedQty - keptQty);
            qtyToKeep = Math.max(0, qtyToKeep - keptQty);
            releasedQty += release;

            if (release > 0.001 && batch.batch_id) {
                await updateDoc(doc(db, BATCHES, batch.batch_id), {
                    remaining_qty: increment(release),
                    remaining_weight_kg: increment(release),
                    status: 'available',
                    updated_at: serverTimestamp(),
                });
            }
            if (keptQty > 0.001) {
                updatedBatches.push({ ...batch, quantity: keptQty, quantity_deducted: keptQty });
            }
        }

        if (releasedQty > 0.001) {
            // Grocery has no batches; meat stock is restored alongside its batch.
            await adjustStock(allocation.item_id, releasedQty, `Pickup quantity correction for ${order.order_number || orderId}`);
        }
        const verifiedQty = verifiedByItemId.get(allocation.item_id);
        updatedAllocations.push({ ...allocation, quantity: verifiedQty, batches: updatedBatches });
    }

    const updatedDispatchQrItems = (order.dispatch_qr_items || []).map(item => {
        if (!verifiedByItemId.has(item.item_id)) return item;
        const allocation = updatedAllocations.find(a => a.item_id === item.item_id);
        const activeBatchNumbers = (allocation?.batches || [])
            .map(batch => batch.batch_number || batch.batch_id)
            .filter(Boolean);
        return {
            ...item,
            quantity: verifiedByItemId.get(item.item_id),
            // Do not leave a fully released FIFO batch on the delivery QR.
            batch_numbers: activeBatchNumbers,
        };
    });

    const actor = getCurrentActor();
    const orderRef = doc(db, ORDERS, orderId);
    await updateDoc(orderRef, {
        status: 'out_for_delivery',
        items: updatedItems,
        item_count: newItemCount,
        subtotal: Math.round(newSubtotal * 100) / 100,
        vat_amount: Math.round(newVatAmount * 100) / 100,
        total: Math.round(newTotal * 100) / 100,
        verified_items: verifiedItems || [],
        missing_items: missingItems || [],
        batch_allocations: updatedAllocations,
        dispatch_qr_items: updatedDispatchQrItems,
        status_changed_by: actor,
        picked_up_at: serverTimestamp(),
        dispatched_at: serverTimestamp(),
        updated_at: serverTimestamp(),
    });

    await logAuditEvent({
        action: 'order_status_changed',
        category: 'deliveries',
        module: 'deliveries',
        entity_type: 'order',
        entity_id: orderId,
        entity_label: order.order_number || orderId,
        old_status: order.status,
        new_status: 'out_for_delivery',
        status_changed: true,
        details: `Order ${order.order_number || orderId} picked up and out for delivery${missingItems?.length ? ` (${missingItems.length} discrepancies)` : ''}`,
    });

    // Sync every invoice (including grocery/meat split invoices) to the actual
    // pickup quantity. Stock was restored above from the exact FIFO batches,
    // therefore invoice recalculation must not restore it a second time.
    if (order.invoice_id && missingItems && missingItems.length > 0) {
        try {
            const invoiceIds = [...new Set([
                order.invoice_id,
                ...(order.split_invoices || []).map(invoice => invoice.id),
            ].filter(Boolean))];
            for (const invoiceId of invoiceIds) {
                const invoice = await getInvoiceById(invoiceId);
                if (!invoice) continue;
                const updatedLineItems = (invoice.line_items || []).map(li => {
                    const verified = (verifiedItems || []).find(vi => vi.item_id === li.item_id);
                    if (verified) {
                        return { ...li, quantity: verified.quantity };
                    }
                    return li;
                }).filter(li => li.quantity > 0);

                await updateInvoice(invoiceId, {
                    line_items: updatedLineItems,
                    discount_type: invoice.discount_type,
                    discount_value: invoice.discount_value,
                    notes: invoice.notes,
                    sync_inventory: false,
                });
            }
        } catch (err) {
            console.error('Failed to sync invoice with pickup discrepancy:', err);
        }
    }
};

/**
 * Complete delivery with signature.
 */
export const completeDelivery = async (orderId, { managerName, signature, notes }) => {
    const order = await getOrderById(orderId);
    if (!order || order.status !== 'out_for_delivery') {
        throw new Error('Order is not out for delivery');
    }

    const actor = getCurrentActor();
    const orderRef = doc(db, ORDERS, orderId);
    await updateDoc(orderRef, {
        status: 'delivered',
        delivery_manager_name: managerName || '',
        delivery_signature: signature || null,
        delivery_notes: notes || '',
        status_changed_by: actor,
        delivered_at: serverTimestamp(),
        updated_at: serverTimestamp(),
    });
    invalidateCache('orders', 'analytics');

    await logAuditEvent({
        action: 'order_status_changed',
        category: 'deliveries',
        module: 'deliveries',
        entity_type: 'order',
        entity_id: orderId,
        entity_label: order.order_number || orderId,
        old_status: order.status,
        new_status: 'delivered',
        status_changed: true,
        details: `Delivered ${order.order_number || orderId} to ${order.restaurant_name || 'restaurant'} (received by ${managerName || 'manager'})`,
    });

    // ── Auto-transfer stock to restaurant inventory ──
    // Use verified_items if available (reflects actual received quantities)
    const itemsToTransfer = order.verified_items?.length > 0 ? order.verified_items : order.items;
    if (order.restaurant_id && itemsToTransfer?.length > 0) {
        try {
            await addStockFromDelivery(
                order.restaurant_id,
                itemsToTransfer,
                order.order_number || orderId
            );
        } catch (err) {
            console.error('Failed to transfer stock to restaurant inventory:', err);
        }
    }
};

/**
 * Cancel an order (only pending orders can be cancelled).
 */
export const cancelOrder = async (orderId, reason = '') => {
    const order = await getOrderById(orderId);
    if (!order || order.status !== 'pending') {
        throw new Error('Only pending orders can be cancelled');
    }

    const actor = getCurrentActor();
    const orderRef = doc(db, ORDERS, orderId);
    await updateDoc(orderRef, {
        status: 'cancelled',
        cancel_reason: reason,
        status_changed_by: actor,
        cancelled_at: serverTimestamp(),
        updated_at: serverTimestamp(),
    });
    invalidateCache('orders', 'analytics');

    await logAuditEvent({
        action: 'order_status_changed',
        category: 'orders',
        module: 'orders',
        entity_type: 'order',
        entity_id: orderId,
        entity_label: order.order_number || orderId,
        old_status: order.status,
        new_status: 'cancelled',
        status_changed: true,
        details: `Cancelled order ${order.order_number || orderId}${reason ? ` — Reason: ${reason}` : ''}`,
    });
};

// ═══════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════

/**
 * Check if restaurant already has a pending order today.
 * Returns the order if it exists, null otherwise.
 */
export const getTodaysPendingOrder = async (restaurantId) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    const constraints = [
        where('restaurant_id', '==', restaurantId),
        where('status', '==', 'pending'),
    ];

    const q = query(collection(db, ORDERS), ...constraints);
    const snap = await getDocs(q);

    const todayOrders = snap.docs
        .map(d => ({
            id: d.id,
            ...d.data(),
            created_at: convertTimestamp(d.data().created_at),
        }))
        .filter(o => o.created_at && o.created_at >= today && o.created_at < tomorrow);

    return todayOrders.length > 0 ? todayOrders[0] : null;
};

/**
 * Add items to an existing pending order (merge).
 */
export const addItemsToOrder = async (orderId, newItems) => {
    const order = await getOrderById(orderId);
    if (!order || order.status !== 'pending') {
        throw new Error('Can only add items to pending orders');
    }

    let subtotal = order.subtotal || 0;
    let vatAmount = order.vat_amount || 0;

    const processedNewItems = newItems.map(item => {
        const lineTotal = (item.selling_price || 0) * item.quantity;
        const itemVatRate = item.vat_exempt ? 0 : (item.vat_rate ?? 20);
        const itemVat = lineTotal * (itemVatRate / 100);
        subtotal += lineTotal;
        vatAmount += itemVat;

        return {
            item_id: item.item_id,
            item_name: item.item_name,
            item_type: item.item_type || 'grocery',
            category_name: item.category_name || '',
            unit: item.unit || 'kg',
            base_unit: item.base_unit || item.unit || 'kg',
            quantity: item.quantity,
            base_quantity: item.unit_conversion?.has_conversion
                ? Math.round(item.quantity * (item.unit_conversion.base_factor || 1) * 100) / 100
                : item.quantity,
            cost_price: item.cost_price || 0,
            selling_price: item.selling_price || 0,
            vat_rate: itemVatRate,
            vat_exempt: item.vat_exempt || false,
            line_total: lineTotal,
            vat_amount: itemVat,
        };
    });

    // Merge: if same item exists, add quantities & refresh unit prices; otherwise add new entry
    const mergedItems = [...order.items];
    for (const newItem of processedNewItems) {
        const existingIdx = mergedItems.findIndex(i => i.item_id === newItem.item_id);
        if (existingIdx >= 0) {
            // Recalculate — remove old contribution, add new combined at latest prices
            subtotal -= mergedItems[existingIdx].line_total;
            vatAmount -= mergedItems[existingIdx].vat_amount;

            mergedItems[existingIdx].quantity += newItem.quantity;
            mergedItems[existingIdx].base_quantity = (Number(mergedItems[existingIdx].base_quantity) || 0) + (Number(newItem.base_quantity) || newItem.quantity);
            mergedItems[existingIdx].cost_price = newItem.cost_price;
            mergedItems[existingIdx].selling_price = newItem.selling_price;
            mergedItems[existingIdx].vat_rate = newItem.vat_rate;
            mergedItems[existingIdx].vat_exempt = newItem.vat_exempt;
            mergedItems[existingIdx].line_total = mergedItems[existingIdx].selling_price * mergedItems[existingIdx].quantity;
            const rate = mergedItems[existingIdx].vat_exempt ? 0 : (mergedItems[existingIdx].vat_rate ?? 20);
            mergedItems[existingIdx].vat_amount = mergedItems[existingIdx].line_total * (rate / 100);

            subtotal += mergedItems[existingIdx].line_total;
            vatAmount += mergedItems[existingIdx].vat_amount;
        } else {
            mergedItems.push(newItem);
        }
    }

    const orderRef = doc(db, ORDERS, orderId);
    await updateDoc(orderRef, {
        items: mergedItems,
        item_count: mergedItems.length,
        subtotal: Math.round(subtotal * 100) / 100,
        vat_amount: Math.round(vatAmount * 100) / 100,
        total: Math.round((subtotal + vatAmount) * 100) / 100,
        updated_at: serverTimestamp(),
    });
    await logAuditEvent({
        action: 'order_items_added',
        category: 'orders',
        module: 'orders',
        entity_type: 'order',
        entity_id: orderId,
        entity_label: order.order_number || orderId,
        details: `Merged ${newItems.length} item(s) into pending order ${order.order_number || orderId}`,
    });
};

/**
 * Get orders assigned to a specific delivery partner.
 */
export const getDeliveryPartnerOrders = async (partnerId) => {
    const constraints = [
        where('delivery_partner_id', '==', partnerId),
    ];
    const q = query(collection(db, ORDERS), ...constraints);
    const snap = await getDocs(q);

    const orders = snap.docs.map(d => ({
        id: d.id,
        ...d.data(),
        created_at: convertTimestamp(d.data().created_at),
        updated_at: convertTimestamp(d.data().updated_at),
        assigned_at: convertTimestamp(d.data().assigned_at),
        picked_up_at: convertTimestamp(d.data().picked_up_at),
        dispatched_at: convertTimestamp(d.data().dispatched_at),
        delivered_at: convertTimestamp(d.data().delivered_at),
    }));

    orders.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
    return orders;
};

// ═══════════════════════════════════════════
// REPLENISHMENT (ADMIN-PLACED ON BEHALF OF RESTAURANT)
// ═══════════════════════════════════════════

/**
 * Admin places a replenishment order for a restaurant.
 * Respects single-order-per-day rule:
 *   - If a pending order exists today → merge items in
 *   - Otherwise → create a new order tagged admin_created
 *
 * @param {Object} opts
 * @param {string}  opts.restaurant_id
 * @param {string}  opts.restaurant_name
 * @param {Array}   opts.items  — items to order
 * @param {Object}  opts.adminUser — { uid/id, name, email }
 * @param {string}  [opts.notes]
 */
export const placeReplenishmentOrder = async ({ restaurant_id, restaurant_name, items, adminUser, notes }) => {
    // Check if restaurant already has a pending order today
    const existingOrder = await getTodaysPendingOrder(restaurant_id);

    const adminId = adminUser?.uid || adminUser?.id;
    const adminName = adminUser?.name || adminUser?.email || 'Admin';

    if (existingOrder) {
        // MERGE into existing order
        await addItemsToOrder(existingOrder.id, items);
        await updateDoc(doc(db, ORDERS, existingOrder.id), {
            admin_updated: true,
            admin_updated_by: { uid: adminId, name: adminName },
            updated_at: serverTimestamp(),
        });
        return { orderId: existingOrder.id, orderNumber: existingOrder.order_number, merged: true };
    } else {
        // CREATE new order tagged as admin-created
        const order = await createOrder({
            restaurant_id,
            restaurant_name,
            items,
            created_by: adminId,
            notes: notes || `Auto-replenishment order created by admin (${adminName})`,
        });
        // Tag as admin-created
        await updateDoc(doc(db, ORDERS, order.id), {
            admin_created: true,
            admin_created_by: { uid: adminId, name: adminName },
            order_source: 'auto_replenishment',
            updated_at: serverTimestamp(),
        });
        return { orderId: order.id, orderNumber: order.order_number, merged: false };
    }
};

