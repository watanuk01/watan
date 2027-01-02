/**
 * Menu Service — Firestore CRUD for restaurant menu items
 *
 * Collection: menu_items
 *
 * Each menu item can have multiple portions, each with its own recipe.
 * Recipes can reference:
 *   - Restaurant inventory items (grocery, raw_meat, menu_item)
 *   - Other menu items as sub-components (for platters/combos)
 *
 * Auto-calculates cost from ingredient prices.
 */

import {
    collection,
    doc,
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    deleteDoc,
    query,
    where,
    serverTimestamp,
} from 'firebase/firestore';
import { db } from '../firebase';
import { logAuditEvent } from './auditService';
import { cachedQuery, invalidateCache } from '../utils/queryCache';

// ─── COLLECTION ───
const MENU_ITEMS = 'menu_items';

// ═══════════════════════════════════════════
// CONSTANTS
// ═══════════════════════════════════════════

export const MENU_CATEGORIES = [
    { value: 'starters',  label: 'Starters & Appetisers', icon: '🥘' },
    { value: 'seafood',   label: 'Seafood',               icon: '🐟' },
    { value: 'grill',     label: 'Grill & Kebabs',        icon: '🔥' },
    { value: 'platters',  label: 'Platters',              icon: '🍽️' },
    { value: 'karahi',    label: 'Karahi & Curries',      icon: '🍛' },
    { value: 'rice',      label: 'Rice',                  icon: '🍚' },
    { value: 'breads',    label: 'Breads & Sides',        icon: '🫓' },
    { value: 'desserts',  label: 'Desserts',              icon: '🍮' },
    { value: 'beverages', label: 'Beverages',             icon: '🥤' },
];

export const ALLERGEN_CODES = [
    { code: 'd', label: 'Dairy',      icon: '🥛' },
    { code: 'g', label: 'Gluten',     icon: '🌾' },
    { code: 'e', label: 'Egg',        icon: '🥚' },
    { code: 'n', label: 'Nuts',       icon: '🥜' },
    { code: 's', label: 'Sesame',     icon: '🫘' },
    { code: 'v', label: 'Vegetarian', icon: '🥬' },
];

export const MODEL_TYPES = [
    { value: 'bulk_curry', label: 'Model A: Bulk Curry Based',       desc: 'Standard curry portions (e.g., Chicken Karahi)' },
    { value: 'biryani',    label: 'Model B: Biryani Based',          desc: 'Rice with protein (e.g., Lamb Biryani)' },
    { value: 'combo',      label: 'Model C: Rice + Protein Combo',   desc: 'Combination plates' },
    { value: 'grill',      label: 'Model D: Grill / Marinated Raw',  desc: 'Grilled items from raw meat' },
    { value: 'platter',    label: 'Model E: Platter (Composite)',     desc: 'Multi-item platters (e.g., Mix Grill)' },
    { value: 'side',       label: 'Model F: Bread / Side / Beverage', desc: 'Simple single-item deductions' },
];

/**
 * Get category info by value
 */
export const getCategoryInfo = (value) =>
    MENU_CATEGORIES.find(c => c.value === value) || { value, label: value, icon: '📦' };

/**
 * Get allergen info by code
 */
export const getAllergenInfo = (code) =>
    ALLERGEN_CODES.find(a => a.code === code) || { code, label: code, icon: '⚠️' };

// ═══════════════════════════════════════════
// COST CALCULATION HELPERS
// ═══════════════════════════════════════════

/**
 * Calculate the cost for a recipe ingredient line.
 * Uses conversion_to_master to convert sub-unit quantity to master-unit quantity,
 * then multiplies by cost_price (which is per master-unit).
 *
 * @param {Object} ingredient — { quantity, conversion_to_master, cost_price }
 * @returns {number} cost in £
 */
export const calcIngredientCost = (ingredient) => {
    const qty = Number(ingredient.quantity) || 0;
    const conv = Number(ingredient.conversion_to_master) || 1;
    const costPerUnit = Number(ingredient.cost_price) || 0;
    return Number((qty * conv * costPerUnit).toFixed(4));
};

/**
 * Calculate total recipe cost for a portion.
 * Sums raw ingredient costs + sub-menu-item costs.
 *
 * @param {Object} portion — { recipe: [...], sub_items: [...] }
 * @returns {number} total cost in £
 */
export const calcPortionCost = (portion) => {
    let cost = 0;
    // Raw ingredients
    if (portion.recipe) {
        for (const ing of portion.recipe) {
            cost += calcIngredientCost(ing);
        }
    }
    // Sub-menu items (for platters/combos) — multiply unit cost by quantity
    if (portion.sub_items) {
        for (const sub of portion.sub_items) {
            const qty = Number(sub.quantity) || 1;
            cost += (Number(sub.cost) || 0) * qty;
        }
    }
    return Number(cost.toFixed(2));
};

/**
 * Normalise unit names across plural/abbreviation/display variants so
 * CK items, restaurant inventory, and recipe sub-units resolve consistently.
 */
export const normaliseUnitName = (u) => {
    const low = (u || '').toLowerCase().trim();
    if (!low) return '';
    if (low === 'litre (l)' || low === 'litre(l)' || low === 'litre' || low === 'liter' || low === 'litres' || low === 'liters' || low === 'lt' || low === 'ltr') return 'l';
    if (low === 'millilitre (ml)' || low === 'millilitre(ml)' || low === 'millilitre' || low === 'milliliter' || low === 'millilitres' || low === 'milliliters' || low === 'mls') return 'ml';
    if (low === 'kilogram (kg)' || low === 'kilogram(kg)' || low === 'kilogram' || low === 'kilograms' || low === 'kgs') return 'kg';
    if (low === 'gram (g)' || low === 'gram(g)' || low === 'gram' || low === 'grams' || low === 'gms' || low === 'gm') return 'g';
    if (low === 'pieces (pcs)' || low === 'piece' || low === 'pieces' || low === 'pc' || low === 'pcs') return 'pcs';
    if (low === 'packs' || low === 'pack' || low === 'pkt' || low === 'pkts') return 'packs';
    if (low === 'units' || low === 'unit') return 'units';
    if (low === 'boxes' || low === 'box') return 'box';
    if (low === 'bags' || low === 'bag') return 'bag';
    if (low === 'bottles' || low === 'bottle' || low === 'btl') return 'bottle';
    if (low === 'cans' || low === 'can') return 'can';
    if (low === 'tins' || low === 'tin') return 'tin';
    if (low === 'trays' || low === 'tray') return 'tray';
    if (low === 'rolls' || low === 'roll') return 'roll';
    if (low === 'portions' || low === 'portion') return 'portions';
    if (low === 'loaves' || low === 'loaf') return 'loaf';
    if (low === 'tubs' || low === 'tub') return 'tub';
    if (low === 'buckets' || low === 'bucket') return 'bucket';
    if (low === 'cartons' || low === 'carton') return 'carton';
    if (low === 'cases' || low === 'case') return 'case';
    if (low === 'jars' || low === 'jar') return 'jar';
    if (low === 'pouches' || low === 'pouch') return 'pouch';
    if (low === 'sachets' || low === 'sachet') return 'sachet';
    return low;
};

/**
 * Get available units for an ingredient from its inventory item data.
 * Returns array like [{ value: 'kg', label: 'kg', factor: 1 }, { value: 'g', label: 'g', factor: 0.001 }]
 *
 * @param {Object} inventoryItem — from restaurant_inventory with unit_conversion
 * @returns {Array} available units with conversion factors
 */
export const getAvailableUnits = (inventoryItem) => {
    if (!inventoryItem) return [{ value: 'unit', label: 'unit', factor: 1 }];

    const units = [];
    const seenNorms = new Set();
    const pushUnit = (value, label) => {
        if (!value) return;
        const norm = normaliseUnitName(value);
        if (!norm || seenNorms.has(norm)) return;
        seenNorms.add(norm);
        units.push({
            value,
            label: label || value,
            factor: getConversionToMaster(value, inventoryItem),
        });
    };

    const masterUnit = inventoryItem.unit || inventoryItem.base_unit || 'unit';

    // Always add master unit first
    pushUnit(masterUnit, masterUnit);

    // If has unit conversion, add base unit and all intermediate units
    if (inventoryItem.unit_conversion?.has_conversion) {
        const conv = inventoryItem.unit_conversion;

        if (conv.levels) {
            for (const level of conv.levels) {
                pushUnit(level.from, level.from);
                pushUnit(level.to, level.to);
            }
        }

        const baseUnit = conv.base_unit || inventoryItem.base_unit;
        if (baseUnit) {
            pushUnit(baseUnit, baseUnit);
        }
    }

    // Add common sub-units that match ANY unit already in the list
    const commonSubs = {
        kg: [{ value: 'g', label: 'Grams (g)' }],
        g: [{ value: 'kg', label: 'Kilogram (kg)' }],
        l: [{ value: 'ml', label: 'Millilitre (mL)' }],
        ml: [{ value: 'l', label: 'Litre (L)' }],
    };

    for (const normKey of [...seenNorms]) {
        if (commonSubs[normKey]) {
            for (const sub of commonSubs[normKey]) {
                pushUnit(sub.value, sub.label);
            }
        }
    }

    // Always include pcs if not present — useful for piece-based recipes
    pushUnit('pcs', 'Pieces');

    return units;
};

/**
 * Get the conversion factor from a selected sub-unit to the master unit.
 * This is stored as `conversion_to_master` per ingredient.
 *
 * @param {string} selectedUnit — the sub-unit selected
 * @param {Object} inventoryItem — the inventory item with unit_conversion
 * @returns {number} conversion factor (1 sub-unit = factor × master-unit)
 */
export const getConversionToMaster = (selectedUnit, inventoryItem) => {
    if (!inventoryItem) return 1;
    const masterUnit = (inventoryItem.unit || inventoryItem.base_unit || 'unit');
    const normSelected = normaliseUnitName(selectedUnit || 'unit');
    const normMaster = normaliseUnitName(masterUnit);

    if (!normSelected || normSelected === normMaster) return 1;

    // ── Build conversion graph from unit_conversion levels ──
    // Graph: edges[fromUnit][toUnit] = factor (1 fromUnit = factor × toUnit)
    const edges = {};
    const addEdge = (from, to, factor) => {
        const nf = normaliseUnitName(from);
        const nt = normaliseUnitName(to);
        if (!nf || !nt || nf === nt || !factor || factor <= 0) return;
        if (!edges[nf]) edges[nf] = {};
        if (!edges[nt]) edges[nt] = {};
        edges[nf][nt] = factor;
        edges[nt][nf] = 1 / factor;
    };

    // Add breakdown levels only when unit conversion is enabled
    if (inventoryItem.unit_conversion?.has_conversion) {
        if (inventoryItem.unit_conversion.levels) {
            for (const level of inventoryItem.unit_conversion.levels) {
                // level: { from: "Packs", to: "Units", factor: 6 }
                // means 1 Packs = 6 Units → 1 Units = 1/6 Packs
                if (Number(level.factor) > 0) {
                    addEdge(level.to, level.from, 1 / Number(level.factor));
                }
            }
        }

        const baseFactor = Number(inventoryItem.unit_conversion.base_factor);
        if (baseFactor > 0) {
            const baseUnit = normaliseUnitName(inventoryItem.base_unit || inventoryItem.unit_conversion?.base_unit || '');
            if (baseUnit && baseUnit !== normMaster) {
                addEdge(baseUnit, normMaster, 1 / baseFactor);
            }
        }
    }

    // Add metric sub-unit relationships
    const metricEntries = [
        ['ml', 'l', 0.001],
        ['g', 'kg', 0.001],
    ];
    for (const [sub, parent, factor] of metricEntries) {
        addEdge(sub, parent, factor);
    }

    // ── BFS to find conversion path from normSelected → normMaster ──
    const visited = new Set();
    const queue = [[normSelected, 1]]; // [currentUnit, cumulativeFactor]
    visited.add(normSelected);

    while (queue.length > 0) {
        const [current, factor] = queue.shift();

        if (current === normMaster) return factor;

        if (edges[current]) {
            for (const [neighbor, edgeFactor] of Object.entries(edges[current])) {
                if (!visited.has(neighbor)) {
                    visited.add(neighbor);
                    queue.push([neighbor, factor * edgeFactor]);
                }
            }
        }
    }

    console.warn(`[getConversionToMaster] No conversion path found: ${selectedUnit} → ${masterUnit}`);
    return 1;
};

// ═══════════════════════════════════════════
// CRUD OPERATIONS
// ═══════════════════════════════════════════

/**
 * Fetch all menu items for a restaurant.
 */
export const getMenuItems = async (restaurantId, filters = {}) => {
    let items = await cachedQuery(`menus:${restaurantId || 'all'}`, async () => {
        const q = query(collection(db, MENU_ITEMS), where('restaurant_id', '==', restaurantId));
        const snap = await getDocs(q);
        const list = snap.docs.map(d => ({
            id: d.id,
            ...d.data(),
            created_at: d.data().created_at?.toDate?.() || null,
            updated_at: d.data().updated_at?.toDate?.() || null,
        }));
        list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        return list;
    }, { ttlMs: 45000 });

    if (filters.category) {
        items = items.filter(i => i.category === filters.category);
    }
    if (typeof filters.is_active === 'boolean') {
        items = items.filter(i => (i.is_active !== false) === filters.is_active);
    }
    if (filters.search) {
        const s = filters.search.toLowerCase();
        items = items.filter(i =>
            i.name?.toLowerCase().includes(s) ||
            i.description?.toLowerCase().includes(s)
        );
    }

    return items;
};

/**
 * Get a single menu item by ID.
 */
export const getMenuItem = async (menuItemId) => {
    const ref = doc(db, MENU_ITEMS, menuItemId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    return { id: snap.id, ...snap.data() };
};

/**
 * Create a new menu item.
 */
export const createMenuItem = async (data) => {
    if (!data.name?.trim()) throw new Error('Menu item name is required');
    if (!data.category) throw new Error('Category is required');
    if (!data.restaurant_id) throw new Error('Restaurant ID is required');
    if (!data.portions || data.portions.length === 0) {
        throw new Error('At least one portion is required');
    }

    for (const portion of data.portions) {
        if (!portion.name?.trim()) throw new Error('Each portion needs a name');
        if (portion.selling_price == null && portion.price == null) throw new Error('Each portion needs a price');
    }

    const ref = doc(collection(db, MENU_ITEMS));

    const menuItem = {
        restaurant_id: data.restaurant_id,
        name: data.name.trim(),
        category: data.category,
        description: data.description?.trim() || '',
        allergens: data.allergens || [],
        model_type: data.model_type || '',
        is_active: data.is_active !== false,
        portions: data.portions.map(p => ({
            id: p.id || generatePortionId(),
            name: p.name.trim(),
            selling_price: Number(p.selling_price ?? p.price) || 0,
            cost_price: Number(p.cost_price) || 0,
            recipe: (p.recipe || []).map(r => ({
                item_id: r.item_id,
                item_name: r.item_name,
                item_type: r.item_type || '',
                unit: r.unit || '',              // sub-unit used in recipe (e.g., g, pcs)
                master_unit: r.master_unit || '', // master unit of inventory item (e.g., kg)
                quantity: Number(r.quantity) || 0,
                conversion_to_master: Number(r.conversion_to_master) || 1,
                cost_price: Number(r.cost_price) || 0,  // cost per master-unit
                line_cost: Number(r.line_cost) || 0,     // auto-calculated: qty × conv × cost
            })),
            sub_items: (p.sub_items || []).map(s => ({
                menu_item_id: s.menu_item_id,
                menu_item_name: s.menu_item_name,
                portion_id: s.portion_id || '',
                portion_name: s.portion_name || '',
                quantity: Number(s.quantity) || 1,
                cost: Number(s.cost) || 0,
            })),
        })),
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
        created_by: data.created_by || '',
    };

    await setDoc(ref, menuItem);
    invalidateCache('menus');
    await logAuditEvent({
        action: 'menu_item_created',
        category: 'menu',
        module: 'restaurant_menu',
        entity_type: 'menu_item',
        entity_id: ref.id,
        entity_label: menuItem.name || ref.id,
        new_status: menuItem.is_active ? 'active' : 'inactive',
        status_changed: true,
        details: `Created menu item "${menuItem.name}" (${menuItem.category || 'Uncategorized'})`,
    });
    return { id: ref.id, ...menuItem };
};

/**
 * Update an existing menu item.
 */
export const updateMenuItem = async (menuItemId, updates) => {
    const ref = doc(db, MENU_ITEMS, menuItemId);

    if (updates.portions) {
        updates.portions = updates.portions.map(p => ({
            id: p.id || generatePortionId(),
            name: (p.name || '').trim(),
            selling_price: Number(p.selling_price ?? p.price) || 0,
            cost_price: Number(p.cost_price) || 0,
            recipe: (p.recipe || []).map(r => ({
                item_id: r.item_id,
                item_name: r.item_name,
                item_type: r.item_type || '',
                unit: r.unit || '',
                master_unit: r.master_unit || '',
                quantity: Number(r.quantity) || 0,
                conversion_to_master: Number(r.conversion_to_master) || 1,
                cost_price: Number(r.cost_price) || 0,
                line_cost: Number(r.line_cost) || 0,
            })),
            sub_items: (p.sub_items || []).map(s => ({
                menu_item_id: s.menu_item_id,
                menu_item_name: s.menu_item_name,
                portion_id: s.portion_id || '',
                portion_name: s.portion_name || '',
                quantity: Number(s.quantity) || 1,
                cost: Number(s.cost) || 0,
            })),
        }));
    }

    const prevSnap = await getDoc(ref);
    const prev = prevSnap.exists() ? prevSnap.data() : {};
    await updateDoc(ref, {
        ...updates,
        updated_at: serverTimestamp(),
    });
    invalidateCache('menus');
    await logAuditEvent({
        action: 'menu_item_updated',
        category: 'menu',
        module: 'restaurant_menu',
        entity_type: 'menu_item',
        entity_id: menuItemId,
        entity_label: updates.name || prev.name || menuItemId,
        details: `Updated menu item "${updates.name || prev.name || menuItemId}"`,
    });
};

/**
 * Delete a menu item (hard delete).
 */
export const deleteMenuItem = async (menuItemId) => {
    const ref = doc(db, MENU_ITEMS, menuItemId);
    const snap = await getDoc(ref);
    const prev = snap.exists() ? snap.data() : {};
    await deleteDoc(ref);
    invalidateCache('menus');
    await logAuditEvent({
        action: 'menu_item_deleted',
        category: 'menu',
        module: 'restaurant_menu',
        entity_type: 'menu_item',
        entity_id: menuItemId,
        entity_label: prev.name || menuItemId,
        old_status: prev.is_active !== false ? 'active' : 'inactive',
        new_status: 'deleted',
        status_changed: true,
        details: `Deleted menu item "${prev.name || menuItemId}"`,
    });
};

/**
 * Toggle the active status of a menu item.
 */
export const toggleMenuItemActive = async (menuItemId) => {
    const ref = doc(db, MENU_ITEMS, menuItemId);
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('Menu item not found');

    const prev = snap.data();
    const currentActive = prev.is_active !== false;
    await updateDoc(ref, {
        is_active: !currentActive,
        updated_at: serverTimestamp(),
    });
    invalidateCache('menus');

    await logAuditEvent({
        action: 'menu_item_status_changed',
        category: 'menu',
        module: 'restaurant_menu',
        entity_type: 'menu_item',
        entity_id: menuItemId,
        entity_label: prev.name || menuItemId,
        old_status: currentActive ? 'active' : 'inactive',
        new_status: !currentActive ? 'active' : 'inactive',
        status_changed: true,
        details: `Toggled menu item "${prev.name || menuItemId}" to ${!currentActive ? 'active' : 'inactive'}`,
    });

    return !currentActive;
};

/**
 * Get menu items count by category for a restaurant.
 */
export const getMenuStats = async (restaurantId) => {
    const items = await getMenuItems(restaurantId);

    const totalItems = items.length;
    const activeItems = items.filter(i => i.is_active !== false).length;
    const categoriesUsed = new Set(items.map(i => i.category)).size;
    const withoutRecipe = items.filter(i =>
        !i.portions?.length || i.portions.some(p => (!p.recipe?.length && !p.sub_items?.length))
    ).length;

    const byCategory = {};
    items.forEach(item => {
        const cat = item.category || 'other';
        if (!byCategory[cat]) byCategory[cat] = 0;
        byCategory[cat]++;
    });

    return { totalItems, activeItems, categoriesUsed, withoutRecipe, byCategory };
};

// ═══════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════

function generatePortionId() {
    return 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 6);
}
