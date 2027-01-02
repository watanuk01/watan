/**
 * Price & Unit Synchronization Service
 *
 * Ensures that whenever a Central Kitchen master item (`inventory_items`) is updated
 * (cost_price, selling_price, vat_rate, vat_exempt, unit, base_unit, unit_conversion, name),
 * changes propagate immediately across:
 *   1. Dependent CK `cooked_meat` recipes (auto-recalculates unless manually overridden)
 *   2. `restaurant_inventory` items across all restaurants (so My Inventory reflects CK prices)
 *   3. `menu_items` recipes, conversion factors, line_cost, and portion cost_price
 *   4. Parent combo/platter `menu_items` referencing updated sub-menu items
 */

import {
    collection,
    doc,
    getDocs,
    writeBatch,
    serverTimestamp,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
    calcIngredientCost,
    calcPortionCost,
    getConversionToMaster,
} from './menuService';
import { invalidateCache } from '../utils/queryCache';

const CK_ITEMS = 'inventory_items';
const REST_INVENTORY = 'restaurant_inventory';
const MENU_ITEMS = 'menu_items';
const CATEGORIES = 'inventory_categories';

const DEFAULT_CONV = { has_conversion: false, levels: [], base_factor: 1 };

const numbersDiffer = (a, b, eps = 0.0005) => Math.abs((Number(a) || 0) - (Number(b) || 0)) > eps;

const commitBatchOperations = async (operations) => {
    for (let i = 0; i < operations.length; i += 450) {
        const batch = writeBatch(db);
        const chunk = operations.slice(i, i + 450);
        for (const op of chunk) {
            batch.update(op.ref, op.data);
        }
        await batch.commit();
    }
};

/**
 * Compute normalized update patch for a restaurant_inventory doc from its CK master item.
 * Returns null if already in sync.
 */
export const buildRestaurantSyncPatch = (restDocData, ckMaster, catMap = {}) => {
    if (!ckMaster) return null;
    const patch = {};

    const masterCost = Number(ckMaster.cost_price) || 0;
    const masterSell = Number(ckMaster.selling_price) || 0;
    const masterVatExempt = Boolean(ckMaster.vat_exempt);
    const masterVatRate = masterVatExempt ? 0 : (ckMaster.vat_rate != null ? Number(ckMaster.vat_rate) : 20);
    const masterUnit = ckMaster.unit || 'kg';
    const masterBaseUnit = ckMaster.base_unit || masterUnit;
    const masterConv = ckMaster.unit_conversion || DEFAULT_CONV;
    const masterCat = ckMaster.category_name || catMap[ckMaster.category_id] || '';
    const masterName = ckMaster.name || '';

    if (numbersDiffer(restDocData.cost_price, masterCost, 0.001)) patch.cost_price = masterCost;
    if (numbersDiffer(restDocData.selling_price, masterSell, 0.001)) patch.selling_price = masterSell;
    if (Boolean(restDocData.vat_exempt) !== masterVatExempt) patch.vat_exempt = masterVatExempt;
    if (numbersDiffer(restDocData.vat_rate ?? (masterVatExempt ? 0 : 20), masterVatRate, 0.001)) {
        patch.vat_rate = masterVatRate;
    }
    if ((restDocData.unit || '') !== masterUnit) patch.unit = masterUnit;
    if ((restDocData.base_unit || '') !== masterBaseUnit) patch.base_unit = masterBaseUnit;
    if (JSON.stringify(restDocData.unit_conversion || DEFAULT_CONV) !== JSON.stringify(masterConv)) {
        patch.unit_conversion = masterConv;
    }
    if (masterCat && (restDocData.category_name || '') !== masterCat) {
        patch.category_name = masterCat;
    }
    if (masterName && (restDocData.item_name || '') !== masterName) {
        patch.item_name = masterName;
    }
    if (!restDocData.item_id && ckMaster.id) {
        patch.item_id = ckMaster.id;
    }

    return Object.keys(patch).length > 0 ? patch : null;
};

/**
 * Overlay live CK master pricing & unit metadata onto a restaurant_inventory object in memory.
 */
export const overlayMasterPricing = (restItem, ckMaster, catMap = {}) => {
    if (!ckMaster) return restItem;
    const masterVatExempt = Boolean(ckMaster.vat_exempt);
    return {
        ...restItem,
        item_id: restItem.item_id || ckMaster.id,
        item_name: ckMaster.name || restItem.item_name,
        category_name: ckMaster.category_name || catMap[ckMaster.category_id] || restItem.category_name || '',
        cost_price: Number(ckMaster.cost_price) || 0,
        selling_price: Number(ckMaster.selling_price) || 0,
        vat_exempt: masterVatExempt,
        vat_rate: masterVatExempt ? 0 : (ckMaster.vat_rate != null ? Number(ckMaster.vat_rate) : 20),
        unit: ckMaster.unit || restItem.unit || 'kg',
        base_unit: ckMaster.base_unit || ckMaster.unit || restItem.base_unit || 'kg',
        unit_conversion: ckMaster.unit_conversion || restItem.unit_conversion || DEFAULT_CONV,
    };
};

/**
 * Propagate CK master item updates across cooked_meat recipes, restaurant_inventory, and menu_items.
 * @param {string|string[]} itemIds
 */
export const propagateMasterItemUpdates = async (itemIds) => {
    const idList = (Array.isArray(itemIds) ? itemIds : [itemIds]).filter(Boolean);
    if (idList.length === 0) return { cookedUpdated: 0, restaurantUpdated: 0, menusUpdated: 0 };

    const changedSet = new Set(idList);

    const [ckSnap, catSnap] = await Promise.all([
        getDocs(collection(db, CK_ITEMS)),
        getDocs(collection(db, CATEGORIES)),
    ]);

    const catMap = {};
    catSnap.docs.forEach(d => { catMap[d.id] = d.data().name || ''; });

    const ckById = {};
    const ckByNameType = {};
    ckSnap.docs.forEach(d => {
        const data = { id: d.id, ...d.data() };
        ckById[d.id] = data;
        if (data.name) {
            ckByNameType[`${data.name.toLowerCase().trim()}::${(data.item_type || '').toLowerCase()}`] = data;
        }
    });

    // ── 1. Recalculate dependent CK cooked_meat items (up to 2 passes) ──
    const ckOpsMap = new Map();
    for (let pass = 0; pass < 2; pass++) {
        let anyNewCooked = false;
        for (const ck of Object.values(ckById)) {
            if (ck.item_type !== 'cooked_meat' || !ck.recipe?.ingredients?.length) continue;

            const usesChanged = ck.recipe.ingredients.some(ing => changedSet.has(ing.item_id));
            if (!usesChanged) continue;

            let recipeModified = false;
            const updatedIngredients = ck.recipe.ingredients.map(ing => {
                const masterIng = ckById[ing.item_id];
                if (!masterIng) return ing;
                const conv = getConversionToMaster(ing.unit, masterIng);
                const nextMasterUnit = masterIng.unit || ing.master_unit || '';
                const nextName = masterIng.name || ing.item_name;
                if (
                    numbersDiffer(ing.conversion_to_master, conv, 0.000001) ||
                    (nextName && nextName !== ing.item_name) ||
                    (nextMasterUnit && nextMasterUnit !== (ing.master_unit || ''))
                ) {
                    recipeModified = true;
                    return {
                        ...ing,
                        item_name: nextName,
                        master_unit: nextMasterUnit,
                        conversion_to_master: conv,
                    };
                }
                return ing;
            });

            const batchSize = Number(ck.recipe.base_batch_size) || 1;
            let totCost = 0;
            let totSell = 0;
            for (const ing of updatedIngredients) {
                const masterIng = ckById[ing.item_id];
                if (!masterIng) continue;
                const conv = Number(ing.conversion_to_master) || 1;
                const qty = Number(ing.quantity) || 0;
                totCost += (Number(masterIng.cost_price) || 0) * qty * conv;
                totSell += (Number(masterIng.selling_price) || 0) * qty * conv;
            }
            const calcCost = Number((totCost / batchSize).toFixed(2));
            const calcSell = Number((totSell / batchSize).toFixed(2));

            const ckPatch = {};
            if (recipeModified) {
                ckPatch.recipe = { ...ck.recipe, ingredients: updatedIngredients };
            }
            if (ck.cost_manually_set === false && numbersDiffer(ck.cost_price, calcCost, 0.009)) {
                ckPatch.cost_price = calcCost;
            }
            if (ck.selling_manually_set === false && numbersDiffer(ck.selling_price, calcSell, 0.009)) {
                ckPatch.selling_price = calcSell;
            }

            if (Object.keys(ckPatch).length > 0) {
                ckPatch.updated_at = serverTimestamp();
                ckOpsMap.set(ck.id, { ref: doc(db, CK_ITEMS, ck.id), data: ckPatch });
                ckById[ck.id] = {
                    ...ck,
                    ...ckPatch,
                    recipe: ckPatch.recipe || ck.recipe,
                };
                if (!changedSet.has(ck.id)) {
                    changedSet.add(ck.id);
                    anyNewCooked = true;
                }
            }
        }
        if (!anyNewCooked) break;
    }

    // ── 2. Sync restaurant_inventory documents ──
    const restSnap = await getDocs(collection(db, REST_INVENTORY));
    const restOps = [];
    for (const d of restSnap.docs) {
        const r = d.data();
        const ckMaster = ckById[r.item_id]
            || ckByNameType[`${(r.item_name || '').toLowerCase().trim()}::${(r.item_type || '').toLowerCase()}`];
        if (!ckMaster || !changedSet.has(ckMaster.id)) continue;

        const patch = buildRestaurantSyncPatch(r, ckMaster, catMap);
        if (patch) {
            patch.last_updated = serverTimestamp();
            restOps.push({ ref: doc(db, REST_INVENTORY, d.id), data: patch });
        }
    }

    // ── 3. Recalculate affected menu_items (ingredients + sub-items) ──
    const menuSnap = await getDocs(collection(db, MENU_ITEMS));
    const menuMap = {};
    menuSnap.docs.forEach(d => { menuMap[d.id] = { id: d.id, ...d.data() }; });

    const menuOpsMap = new Map();
    const changedMenuIds = new Set();

    for (const m of Object.values(menuMap)) {
        if (!Array.isArray(m.portions) || m.portions.length === 0) continue;

        let menuModified = false;
        const nextPortions = m.portions.map(p => {
            let portionModified = false;
            const nextRecipe = (p.recipe || []).map(ing => {
                const ckMaster = ckById[ing.item_id];
                if (!ckMaster) return ing;

                const conv = getConversionToMaster(ing.unit, ckMaster);
                const liveCost = Number(ckMaster.cost_price) || 0;
                const nextMasterUnit = ckMaster.unit || ckMaster.base_unit || ing.master_unit || '';
                const nextName = ckMaster.name || ing.item_name;

                const updatedIng = {
                    ...ing,
                    item_name: nextName,
                    master_unit: nextMasterUnit,
                    conversion_to_master: conv,
                    cost_price: liveCost,
                };
                updatedIng.line_cost = calcIngredientCost(updatedIng);

                if (
                    changedSet.has(ckMaster.id) ||
                    numbersDiffer(ing.cost_price, liveCost, 0.001) ||
                    numbersDiffer(ing.conversion_to_master, conv, 0.000001) ||
                    numbersDiffer(ing.line_cost, updatedIng.line_cost, 0.001) ||
                    nextMasterUnit !== (ing.master_unit || '') ||
                    nextName !== ing.item_name
                ) {
                    portionModified = true;
                    return updatedIng;
                }
                return ing;
            });

            const nextPortionCost = calcPortionCost({ ...p, recipe: nextRecipe });
            if (portionModified || numbersDiffer(p.cost_price, nextPortionCost, 0.009)) {
                menuModified = true;
                return { ...p, recipe: nextRecipe, cost_price: nextPortionCost };
            }
            return p;
        });

        if (menuModified) {
            menuMap[m.id] = { ...m, portions: nextPortions };
            changedMenuIds.add(m.id);
            menuOpsMap.set(m.id, {
                ref: doc(db, MENU_ITEMS, m.id),
                data: { portions: nextPortions, updated_at: serverTimestamp() },
            });
        }
    }

    // Cascade parent platters/combos whose sub_items reference changed menu items
    for (let pass = 0; pass < 2; pass++) {
        if (changedMenuIds.size === 0) break;
        let anyParentChanged = false;
        for (const m of Object.values(menuMap)) {
            if (!Array.isArray(m.portions) || m.portions.length === 0) continue;

            let menuModified = false;
            const nextPortions = m.portions.map(p => {
                if (!p.sub_items?.length) return p;
                let subModified = false;
                const nextSubs = p.sub_items.map(sub => {
                    const subMenu = menuMap[sub.menu_item_id];
                    if (!subMenu?.portions?.length) return sub;
                    const subPortion = (sub.portion_id
                        ? subMenu.portions.find(sp => sp.id === sub.portion_id)
                        : null) || subMenu.portions[0];
                    if (!subPortion) return sub;
                    const liveSubCost = Number(subPortion.cost_price) || 0;
                    if (numbersDiffer(sub.cost, liveSubCost, 0.009) || subMenu.name !== sub.menu_item_name) {
                        subModified = true;
                        return {
                            ...sub,
                            menu_item_name: subMenu.name || sub.menu_item_name,
                            portion_name: subPortion.name || sub.portion_name,
                            cost: liveSubCost,
                        };
                    }
                    return sub;
                });

                const nextCost = calcPortionCost({ ...p, sub_items: nextSubs });
                if (subModified || numbersDiffer(p.cost_price, nextCost, 0.009)) {
                    menuModified = true;
                    return { ...p, sub_items: nextSubs, cost_price: nextCost };
                }
                return p;
            });

            if (menuModified) {
                menuMap[m.id] = { ...m, portions: nextPortions };
                changedMenuIds.add(m.id);
                anyParentChanged = true;
                menuOpsMap.set(m.id, {
                    ref: doc(db, MENU_ITEMS, m.id),
                    data: { portions: nextPortions, updated_at: serverTimestamp() },
                });
            }
        }
        if (!anyParentChanged) break;
    }

    const allOps = [
        ...Array.from(ckOpsMap.values()),
        ...restOps,
        ...Array.from(menuOpsMap.values()),
    ];
    await commitBatchOperations(allOps);
    invalidateCache('inv', 'rest_inv', 'menus', 'analytics');

    return {
        cookedUpdated: ckOpsMap.size,
        restaurantUpdated: restOps.length,
        menusUpdated: menuOpsMap.size,
    };
};

/**
 * Fire-and-forget wrapper for propagateMasterItemUpdates so Save / Receive / Complete
 * buttons return to the user immediately instead of blocking on thousands of sync reads/writes.
 */
export const propagateMasterItemUpdatesInBackground = (itemIds) => {
    const idList = (Array.isArray(itemIds) ? itemIds : [itemIds]).filter(Boolean);
    if (idList.length === 0) return;
    Promise.resolve()
        .then(() => propagateMasterItemUpdates(idList))
        .catch(err => console.warn('Background price propagation warning:', err));
};
