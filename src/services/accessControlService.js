/**
 * Access Control Service — Role & User Module Permissions
 *
 * Manages:
 *   - Canonical list of application modules & actions
 *   - Role-based module permissions stored in `settings/role_permissions`
 *   - Per-user custom access overrides stored on `users/{uid}`
 *   - Discovery of all roles (built-in + any custom/legacy roles in Firestore)
 */

import { doc, getDoc, setDoc, updateDoc, onSnapshot, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { logAuditEvent } from './auditService';
import { cachedQuery, invalidateCache } from '../utils/queryCache';

const ROLE_PERMS_DOC = doc(db, 'settings', 'role_permissions');

export const PERMISSION_ACTIONS = [
    { key: 'view', label: 'View' },
    { key: 'create', label: 'Create' },
    { key: 'edit', label: 'Edit / Status' },
    { key: 'delete', label: 'Delete / Cancel' },
];

export const APP_MODULES = [
    {
        key: 'dashboard',
        label: 'Dashboard',
        description: 'Main operational dashboard & KPI overview',
        category: 'Core',
    },
    {
        key: 'inventory',
        label: 'Inventory Management',
        description: 'Items master, current stock, batches, low stock alerts, bulk upload',
        category: 'Central Kitchen',
    },
    {
        key: 'purchase',
        label: 'Purchase & Petty Cash',
        description: 'Purchase orders, pending orders, purchase history, quick purchase, petty cash',
        category: 'Central Kitchen',
    },
    {
        key: 'production',
        label: 'Production Management',
        description: 'Start production, in progress, history, production invoices',
        category: 'Central Kitchen',
    },
    {
        key: 'butchering',
        label: 'Butchering & Traceability',
        description: 'Butcher dashboard, cut types, meat POs, butcher inventory, QR traceability',
        category: 'Central Kitchen',
    },
    {
        key: 'orders',
        label: 'Orders (Central Kitchen)',
        description: "Today's orders and undelivered orders management",
        category: 'Central Kitchen',
    },
    {
        key: 'deliveries',
        label: 'Delivery Management',
        description: 'Assign delivery partners and delivery analytics',
        category: 'Central Kitchen',
    },
    {
        key: 'invoices',
        label: 'Invoices',
        description: 'All invoices, consolidated invoices, restaurant invoices',
        category: 'Central Kitchen',
    },
    {
        key: 'waste',
        label: 'Waste Management',
        description: 'Log, review, edit, and analyze waste events',
        category: 'Operations',
    },
    {
        key: 'restaurants',
        label: 'Restaurants',
        description: 'Manage restaurant branches and inspect restaurant dashboards',
        category: 'Management',
    },
    {
        key: 'notifications',
        label: 'Notifications',
        description: 'View and broadcast system notifications',
        category: 'Management',
    },
    {
        key: 'reports',
        label: 'Reports & Analytics',
        description: 'Business intelligence reports and item sales report',
        category: 'Management',
    },
    {
        key: 'restaurant_operations',
        label: 'Restaurant Ordering & Stock',
        description: 'Order from CK, restaurant inventory, stock transfers, order history',
        category: 'Restaurant Portal',
    },
    {
        key: 'restaurant_menu',
        label: 'Menu Management',
        description: 'Manage restaurant menu items and recipes',
        category: 'Restaurant Portal',
    },
    {
        key: 'restaurant_epos',
        label: 'EPOS Mapping',
        description: 'Map EPOS items to internal menu items',
        category: 'Restaurant Portal',
    },
    {
        key: 'delivery_portal',
        label: 'Delivery Partner Portal',
        description: 'My deliveries, order pool, and delivery history',
        category: 'Delivery Portal',
    },
    {
        key: 'users',
        label: 'User Access Control',
        description: 'Create/edit/delete users, role & module permissions, login credentials & password updates (Super Admin only)',
        category: 'Super Admin',
        superAdminOnly: true,
    },
    {
        key: 'audit_logs',
        label: 'Audit Logs',
        description: 'System-wide activity & status change history with actor tracking (Super Admin only)',
        category: 'Super Admin',
        superAdminOnly: true,
    },
    {
        key: 'restaurant_analytics',
        label: 'Restaurant Analytics',
        description: 'Per-restaurant overview, profitability, food cost %, inventory valuation, and P&L financials (Super Admin only)',
        category: 'Super Admin',
        superAdminOnly: true,
    },
    {
        key: 'settings',
        label: 'Settings',
        description: 'Company, notifications, inventory defaults, integrations, security (Super Admin only)',
        category: 'Super Admin',
        superAdminOnly: true,
    },
];

export const SUPER_ADMIN_ONLY_MODULES = APP_MODULES
    .filter(m => m.superAdminOnly)
    .map(m => m.key);

const perm = (enabled, view = enabled, create = enabled, edit = enabled, del = false) => ({
    enabled,
    view,
    create,
    edit,
    delete: del,
});

const allModulesEnabled = () => {
    const map = {};
    APP_MODULES.forEach(m => {
        map[m.key] = perm(true, true, true, true, true);
    });
    return map;
};

export const DEFAULT_ROLE_PERMISSIONS = {
    super_admin: allModulesEnabled(),
    admin: {
        dashboard: perm(true, true, true, true, false),
        inventory: perm(true, true, true, true, true),
        purchase: perm(true, true, true, true, true),
        production: perm(true, true, true, true, true),
        butchering: perm(true, true, true, true, true),
        orders: perm(true, true, true, true, true),
        deliveries: perm(true, true, true, true, false),
        invoices: perm(true, true, true, true, true),
        waste: perm(true, true, true, true, true),
        restaurants: perm(true, true, true, true, false),
        notifications: perm(true, true, true, true, false),
        reports: perm(true, true, false, false, false),
        restaurant_operations: perm(false),
        restaurant_menu: perm(false),
        restaurant_epos: perm(false),
        delivery_portal: perm(false),
        // Explicitly removed from Admin:
        users: perm(false),
        audit_logs: perm(false),
        settings: perm(false),
    },
    ck_staff: {
        dashboard: perm(true, true, false, false, false),
        inventory: perm(true, true, true, true, false),
        purchase: perm(true, true, true, true, false),
        production: perm(true, true, true, true, false),
        butchering: perm(true, true, true, true, false),
        orders: perm(true, true, true, true, false),
        deliveries: perm(true, true, true, true, false),
        invoices: perm(true, true, true, true, false),
        waste: perm(true, true, true, false, false),
        restaurants: perm(true, true, false, false, false),
        notifications: perm(true, true, false, false, false),
        reports: perm(true, true, false, false, false),
        restaurant_operations: perm(false),
        restaurant_menu: perm(false),
        restaurant_epos: perm(false),
        delivery_portal: perm(false),
        users: perm(false),
        audit_logs: perm(false),
        settings: perm(false),
    },
    chef: {
        dashboard: perm(false),
        inventory: perm(true, true, true, true, false),
        purchase: perm(true, true, true, true, false),
        production: perm(true, true, true, true, false),
        butchering: perm(true, true, true, true, false),
        orders: perm(true, true, false, true, false),
        deliveries: perm(true, true, false, false, false),
        invoices: perm(false),
        waste: perm(false),
        restaurants: perm(false),
        notifications: perm(true, true, false, false, false),
        reports: perm(false),
        restaurant_operations: perm(false),
        restaurant_menu: perm(false),
        restaurant_epos: perm(false),
        delivery_portal: perm(false),
        users: perm(false),
        audit_logs: perm(false),
        settings: perm(false),
    },
    butcher: {
        dashboard: perm(true, true, false, false, false),
        inventory: perm(false),
        purchase: perm(false),
        production: perm(false),
        butchering: perm(true, true, true, true, false),
        orders: perm(false),
        deliveries: perm(false),
        invoices: perm(false),
        waste: perm(false),
        restaurants: perm(false),
        notifications: perm(false),
        reports: perm(true, true, false, false, false),
        restaurant_operations: perm(false),
        restaurant_menu: perm(false),
        restaurant_epos: perm(false),
        delivery_portal: perm(false),
        users: perm(false),
        audit_logs: perm(false),
        settings: perm(false),
    },
    restaurant_manager: {
        dashboard: perm(false),
        inventory: perm(false),
        purchase: perm(true, true, true, true, false),
        production: perm(false),
        butchering: perm(false),
        orders: perm(false),
        deliveries: perm(false),
        invoices: perm(false),
        waste: perm(true, true, true, false, false),
        restaurants: perm(false),
        notifications: perm(true, true, false, false, false),
        reports: perm(false),
        restaurant_operations: perm(true, true, true, true, false),
        restaurant_menu: perm(true, true, true, true, true),
        restaurant_epos: perm(true, true, true, true, false),
        delivery_portal: perm(false),
        users: perm(false),
        audit_logs: perm(false),
        settings: perm(false),
    },
    restaurant_manager_non_managed: {
        dashboard: perm(false),
        inventory: perm(false),
        purchase: perm(true, true, true, true, false),
        production: perm(false),
        butchering: perm(false),
        orders: perm(false),
        deliveries: perm(false),
        invoices: perm(false),
        waste: perm(true, true, true, false, false),
        restaurants: perm(false),
        notifications: perm(true, true, false, false, false),
        reports: perm(false),
        restaurant_operations: perm(true, true, true, true, false),
        restaurant_menu: perm(false),
        restaurant_epos: perm(false),
        delivery_portal: perm(false),
        users: perm(false),
        audit_logs: perm(false),
        settings: perm(false),
    },
    delivery_partner: {
        dashboard: perm(true, true, false, false, false),
        inventory: perm(false),
        purchase: perm(false),
        production: perm(false),
        butchering: perm(false),
        orders: perm(false),
        deliveries: perm(false),
        invoices: perm(false),
        waste: perm(false),
        restaurants: perm(false),
        notifications: perm(true, true, false, false, false),
        reports: perm(false),
        restaurant_operations: perm(false),
        restaurant_menu: perm(false),
        restaurant_epos: perm(false),
        delivery_portal: perm(true, true, false, true, false),
        users: perm(false),
        audit_logs: perm(false),
        settings: perm(false),
    },
};

export const buildEmptyPermissions = () => {
    const map = {};
    APP_MODULES.forEach(m => {
        map[m.key] = perm(false);
    });
    return map;
};

/**
 * Merge stored permissions with defaults for a role, enforcing Super Admin locks.
 */
export const normalizeRolePermissions = (role, storedForRole = {}) => {
    const base = DEFAULT_ROLE_PERMISSIONS[role] || buildEmptyPermissions();
    const merged = {};
    APP_MODULES.forEach(m => {
        if (role === 'super_admin') {
            merged[m.key] = perm(true, true, true, true, true);
            return;
        }
        if (m.superAdminOnly) {
            merged[m.key] = perm(false);
            return;
        }
        const def = base[m.key] || perm(false);
        const ov = storedForRole?.[m.key];
        merged[m.key] = ov ? {
            enabled: Boolean(ov.enabled),
            view: Boolean(ov.view ?? ov.enabled),
            create: Boolean(ov.create),
            edit: Boolean(ov.edit),
            delete: Boolean(ov.delete),
        } : { ...def };
    });
    return merged;
};

/**
 * Merge a full matrix (defaults + stored Firestore overrides).
 */
export const buildFullRoleMatrix = (storedMatrix = {}, extraRoles = []) => {
    const allRoleKeys = new Set([
        ...Object.keys(DEFAULT_ROLE_PERMISSIONS),
        ...Object.keys(storedMatrix || {}),
        ...extraRoles.filter(Boolean),
    ]);
    const matrix = {};
    allRoleKeys.forEach(roleKey => {
        matrix[roleKey] = normalizeRolePermissions(roleKey, storedMatrix?.[roleKey]);
    });
    return matrix;
};

export const getRolePermissionsMatrix = async (extraRoles = []) => {
    try {
        const stored = await cachedQuery('roles:matrix', async () => {
            const snap = await getDoc(ROLE_PERMS_DOC);
            return snap.exists() ? (snap.data().roles || {}) : {};
        }, { ttlMs: 60000 });
        return buildFullRoleMatrix(stored, extraRoles);
    } catch (err) {
        console.warn('Could not load role permissions, using defaults:', err);
        return buildFullRoleMatrix({}, extraRoles);
    }
};

export const subscribeToRolePermissions = (callback) => {
    return onSnapshot(ROLE_PERMS_DOC, (snap) => {
        const stored = snap.exists() ? (snap.data().roles || {}) : {};
        callback(buildFullRoleMatrix(stored));
    }, (err) => {
        console.warn('Role permissions subscription error:', err);
        callback(buildFullRoleMatrix({}));
    });
};

export const saveRolePermissions = async (roleKey, modulePermissions, actor = null) => {
    const normalized = normalizeRolePermissions(roleKey, modulePermissions);
    const snap = await getDoc(ROLE_PERMS_DOC);
    const existingRoles = snap.exists() ? (snap.data().roles || {}) : {};

    await setDoc(ROLE_PERMS_DOC, {
        roles: {
            ...existingRoles,
            [roleKey]: normalized,
        },
        updated_at: serverTimestamp(),
    }, { merge: true });
    invalidateCache('roles');

    const enabledModules = Object.entries(normalized)
        .filter(([, p]) => p.enabled)
        .map(([k]) => k);

    await logAuditEvent({
        action: 'role_permissions_updated',
        category: 'access_control',
        module: 'access_control',
        entity_type: 'role',
        entity_id: roleKey,
        entity_label: `Role: ${roleKey}`,
        details: `Updated module permissions for role "${roleKey}" (${enabledModules.length} modules enabled)`,
        metadata: { role: roleKey, enabled_modules: enabledModules },
        actor,
    });

    return normalized;
};

export const saveUserAccessOverride = async (uid, targetUser, { use_custom_access, custom_permissions }, actor = null) => {
    const role = targetUser?.role || 'ck_staff';
    const normalized = normalizeRolePermissions(role, custom_permissions || {});
    const userRef = doc(db, 'users', uid);

    await updateDoc(userRef, {
        use_custom_access: Boolean(use_custom_access),
        custom_permissions: normalized,
        updated_at: serverTimestamp(),
    });
    invalidateCache('users');

    const enabledModules = Object.entries(normalized)
        .filter(([, p]) => p.enabled)
        .map(([k]) => k);

    await logAuditEvent({
        action: 'user_access_updated',
        category: 'access_control',
        module: 'access_control',
        entity_type: 'user',
        entity_id: uid,
        entity_label: targetUser?.name || targetUser?.email || uid,
        details: use_custom_access
            ? `Custom module access assigned to ${targetUser?.name || uid} (${enabledModules.length} modules)`
            : `Reset ${targetUser?.name || uid} to role default permissions (${role})`,
        metadata: {
            use_custom_access: Boolean(use_custom_access),
            role,
            enabled_modules: enabledModules,
        },
        actor,
    });

    return { use_custom_access: Boolean(use_custom_access), custom_permissions: normalized };
};

/**
 * Resolve effective permissions for the currently logged-in user.
 */
export const resolveEffectivePermissions = (userProfile, roleMatrix = {}) => {
    if (!userProfile) return buildEmptyPermissions();
    const role = userProfile.role || 'restaurant_manager';
    if (role === 'super_admin') {
        return DEFAULT_ROLE_PERMISSIONS.super_admin;
    }
    const rolePerms = roleMatrix?.[role] || normalizeRolePermissions(role);
    if (userProfile.use_custom_access && userProfile.custom_permissions) {
        return normalizeRolePermissions(role, userProfile.custom_permissions);
    }
    return normalizeRolePermissions(role, rolePerms);
};

/**
 * Discover all roles from built-in ROLE_OPTIONS plus any extra roles found on existing users.
 */
export const discoverAllRoles = (builtInOptions = [], users = []) => {
    const roleMap = new Map();
    builtInOptions.forEach(opt => {
        roleMap.set(opt.value, {
            value: opt.value,
            label: opt.label,
            isBuiltIn: true,
        });
    });

    users.forEach(u => {
        if (u.role && !roleMap.has(u.role)) {
            const formatted = u.role
                .split('_')
                .map(w => w.charAt(0).toUpperCase() + w.slice(1))
                .join(' ');
            roleMap.set(u.role, {
                value: u.role,
                label: formatted,
                isBuiltIn: false,
            });
        }
    });

    return Array.from(roleMap.values()).map(r => ({
        ...r,
        userCount: users.filter(u => u.role === r.value).length,
        activeCount: users.filter(u => u.role === r.value && u.status !== 'disabled').length,
    }));
};
