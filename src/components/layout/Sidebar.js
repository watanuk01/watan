import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useSidebar } from '../../contexts/SidebarContext';
import {
    MdDashboard,
    MdInventory2,
    MdShoppingCart,
    MdLocalShipping,
    MdReceipt,
    MdDelete,
    MdStore,
    MdNotifications,
    MdBarChart,
    MdSettings,
    MdMenuBook,
    MdHistory,
    MdOutlineKitchen,
    MdChevronLeft,
    MdChevronRight,
    MdExpandMore,
    MdExpandLess,
    MdPool,
    MdSync,
    MdContentCut,
    MdAdminPanelSettings,
    MdFactCheck,
    MdInsights,
} from 'react-icons/md';
import { isSouthallBranch } from '../../router/ProtectedRoute';
import './Sidebar.css';

const CK_INVENTORY_SUBMENU = {
    type: 'submenu', label: 'Inventory', icon: MdInventory2, key: 'inventory', moduleKey: 'inventory',
    children: [
        { label: 'Items Master', path: '/inventory/items' },
        { label: 'Current Stock', path: '/inventory/stock' },
        { label: 'Batches', path: '/inventory/batches' },
        { label: 'Low Stock Alerts', path: '/inventory/low-stock' },
        { label: 'Bulk Upload', path: '/inventory/bulk-upload' },
    ],
};

const PURCHASE_SUBMENU = {
    type: 'submenu', label: 'Purchase', icon: MdShoppingCart, key: 'purchase', moduleKey: 'purchase',
    children: [
        { label: 'Create Order', path: '/purchase/create' },
        { label: 'Pending Orders', path: '/purchase/pending' },
        { label: 'Purchase History', path: '/purchase/history' },
        { label: 'Quick Purchase', path: '/purchase/quick' },
        { label: 'Petty Cash History', path: '/purchase/petty-cash-history' },
    ],
};

const PRODUCTION_SUBMENU = {
    type: 'submenu', label: 'Production', icon: MdOutlineKitchen, key: 'production', moduleKey: 'production',
    children: [
        { label: 'Start Production', path: '/production/start' },
        { label: 'In Progress', path: '/production/in-progress' },
        { label: 'Production History', path: '/production/history' },
        { label: 'Production Invoices', path: '/production/invoices' },
    ],
};

const BUTCHERING_SUBMENU = {
    type: 'submenu', label: 'Butchering', icon: MdContentCut, key: 'butchering', moduleKey: 'butchering',
    children: [
        { label: 'Butcher Dashboard', path: '/butchering/dashboard' },
        { label: 'Cut Types Admin', path: '/butchering/cut-types' },
        { label: 'Meat Purchase Order', path: '/butchering/purchase-order' },
        { label: 'Butcher Inventory', path: '/butchering/inventory' },
        { label: 'New Butchering Order', path: '/butchering/new' },
        { label: 'Butchering History', path: '/butchering/history' },
        { label: 'Batch Traceability & QR', path: '/traceability' },
    ],
};

const ORDERS_SUBMENU = {
    type: 'submenu', label: 'Orders', icon: MdReceipt, key: 'orders', moduleKey: 'orders',
    children: [
        { label: "Today's Orders", path: '/orders/today' },
        { label: 'Undelivered Orders', path: '/orders/undelivered' },
    ],
};

const DELIVERIES_SUBMENU = {
    type: 'submenu', label: 'Deliveries', icon: MdLocalShipping, key: 'deliveries', moduleKey: 'deliveries',
    children: [
        { label: 'Delivery Management', path: '/deliveries/manage' },
        { label: 'Delivery Analytics', path: '/deliveries/analytics' },
    ],
};

const INVOICES_SUBMENU = {
    type: 'submenu', label: 'Invoices', icon: MdReceipt, key: 'invoices', moduleKey: 'invoices',
    children: [
        { label: 'All Invoices', path: '/invoices/all' },
        { label: 'Consolidated', path: '/invoices/consolidated' },
    ],
};

const Sidebar = () => {
    const { userProfile, canAccessModule } = useAuth();
    const {
        isCollapsed,
        isMobileOpen,
        activeSubmenu,
        toggleCollapse,
        closeMobile,
        toggleSubmenu,
    } = useSidebar();

    const location = useLocation();
    const role = userProfile?.role || 'admin';

    const getRawNavItems = () => {
        const isSouthall = isSouthallBranch(userProfile);

        switch (role) {
            case 'super_admin':
            case 'admin':
            case 'ck_staff':
                return [
                    { type: 'item', label: 'Dashboard', icon: MdDashboard, path: '/dashboard', moduleKey: 'dashboard' },
                    { type: 'divider' },
                    { type: 'section', label: 'Central Kitchen' },
                    CK_INVENTORY_SUBMENU,
                    PURCHASE_SUBMENU,
                    PRODUCTION_SUBMENU,
                    BUTCHERING_SUBMENU,
                    ORDERS_SUBMENU,
                    DELIVERIES_SUBMENU,
                    INVOICES_SUBMENU,
                    { type: 'item', label: 'Waste Management', icon: MdDelete, path: '/waste', moduleKey: 'waste' },
                    { type: 'divider' },
                    { type: 'section', label: 'Management' },
                    { type: 'item', label: 'Restaurants', icon: MdStore, path: '/restaurants', moduleKey: 'restaurants' },
                    { type: 'item', label: 'Notifications', icon: MdNotifications, path: '/notifications', moduleKey: 'notifications' },
                    { type: 'item', label: 'Reports & Analytics', icon: MdBarChart, path: '/reports', moduleKey: 'reports' },
                    { type: 'item', label: 'Item Sales Report', icon: MdReceipt, path: '/reports/item-sales', moduleKey: 'reports' },
                    ...(role === 'super_admin' ? [
                        { type: 'divider' },
                        { type: 'section', label: 'Super Admin' },
                        { type: 'item', label: 'Restaurant Analytics', icon: MdInsights, path: '/restaurant-analytics', moduleKey: 'restaurant_analytics' },
                        { type: 'item', label: 'User Access Control', icon: MdAdminPanelSettings, path: '/access-control', moduleKey: 'users' },
                        { type: 'item', label: 'Audit Logs', icon: MdFactCheck, path: '/audit-logs', moduleKey: 'audit_logs' },
                        { type: 'item', label: 'Settings', icon: MdSettings, path: '/settings', moduleKey: 'settings' },
                    ] : []),
                ];

            case 'chef':
                return [
                    { type: 'section', label: 'Central Kitchen' },
                    CK_INVENTORY_SUBMENU,
                    PURCHASE_SUBMENU,
                    {
                        type: 'submenu', label: 'Production', icon: MdOutlineKitchen, key: 'production', moduleKey: 'production',
                        children: [
                            { label: 'Start Production', path: '/production/start' },
                            { label: 'In Progress', path: '/production/in-progress' },
                            { label: 'Production History', path: '/production/history' },
                        ],
                    },
                    BUTCHERING_SUBMENU,
                    ORDERS_SUBMENU,
                    {
                        type: 'submenu', label: 'Deliveries', icon: MdLocalShipping, key: 'deliveries', moduleKey: 'deliveries',
                        children: [
                            { label: 'Delivery Management', path: '/deliveries/manage' },
                        ],
                    },
                    { type: 'divider' },
                    { type: 'item', label: 'Notifications', icon: MdNotifications, path: '/notifications', moduleKey: 'notifications' },
                ];

            case 'butcher':
                return [
                    { type: 'item', label: 'Dashboard', icon: MdDashboard, path: '/butchering/dashboard', moduleKey: 'dashboard' },
                    { type: 'divider' },
                    { type: 'section', label: 'Butchering Operations' },
                    BUTCHERING_SUBMENU,
                    { type: 'divider' },
                    { type: 'section', label: 'Analytics' },
                    { type: 'item', label: 'Reports & Analytics', icon: MdBarChart, path: '/reports', moduleKey: 'reports' },
                ];

            case 'restaurant_manager':
                return [
                    ...(isSouthall ? [
                        { type: 'item', label: 'Dashboard', icon: MdDashboard, path: '/restaurant/dashboard', moduleKey: 'dashboard' },
                    ] : []),
                    { type: 'divider' },
                    { type: 'section', label: 'Operations' },
                    { type: 'item', label: 'Order from CK', icon: MdShoppingCart, path: '/restaurant/order', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'My Inventory', icon: MdInventory2, path: '/restaurant/inventory', moduleKey: 'restaurant_operations' },
                    PURCHASE_SUBMENU,
                    { type: 'item', label: 'Stock Transfers', icon: MdSync, path: '/restaurant/stock-transfers', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'Order History', icon: MdHistory, path: '/restaurant/orders', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'Waste Management', icon: MdDelete, path: '/waste', moduleKey: 'waste' },
                    { type: 'item', label: 'Menu Management', icon: MdMenuBook, path: '/restaurant/menu', moduleKey: 'restaurant_menu' },
                    { type: 'item', label: 'EPOS Mapping', icon: MdSync, path: '/restaurant/epos-mapping', moduleKey: 'restaurant_epos' },
                    { type: 'divider' },
                    { type: 'item', label: 'Notifications', icon: MdNotifications, path: '/notifications', moduleKey: 'notifications' },
                ];

            case 'restaurant_manager_non_managed':
                return [
                    ...(isSouthall ? [
                        { type: 'item', label: 'Dashboard', icon: MdDashboard, path: '/restaurant/dashboard', moduleKey: 'dashboard' },
                    ] : []),
                    { type: 'divider' },
                    { type: 'section', label: 'Operations' },
                    { type: 'item', label: 'Order from CK', icon: MdShoppingCart, path: '/restaurant/order', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'My Inventory', icon: MdInventory2, path: '/restaurant/inventory', moduleKey: 'restaurant_operations' },
                    PURCHASE_SUBMENU,
                    { type: 'item', label: 'Stock Transfers', icon: MdSync, path: '/restaurant/stock-transfers', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'Order History', icon: MdHistory, path: '/restaurant/orders', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'Waste Management', icon: MdDelete, path: '/waste', moduleKey: 'waste' },
                    { type: 'divider' },
                    { type: 'item', label: 'Notifications', icon: MdNotifications, path: '/notifications', moduleKey: 'notifications' },
                ];

            case 'delivery_partner':
                return [
                    { type: 'item', label: 'My Deliveries', icon: MdLocalShipping, path: '/delivery/dashboard', moduleKey: 'delivery_portal' },
                    { type: 'item', label: 'Order Pool', icon: MdPool, path: '/delivery/pool', moduleKey: 'delivery_portal' },
                    { type: 'item', label: 'Delivery History', icon: MdHistory, path: '/delivery/history', moduleKey: 'delivery_portal' },
                    { type: 'divider' },
                    { type: 'item', label: 'Notifications', icon: MdNotifications, path: '/notifications', moduleKey: 'notifications' },
                ];

            default:
                // Custom / unknown role: populate based on assigned modules
                return [
                    { type: 'item', label: 'Dashboard', icon: MdDashboard, path: '/dashboard', moduleKey: 'dashboard' },
                    CK_INVENTORY_SUBMENU,
                    PURCHASE_SUBMENU,
                    PRODUCTION_SUBMENU,
                    BUTCHERING_SUBMENU,
                    ORDERS_SUBMENU,
                    DELIVERIES_SUBMENU,
                    INVOICES_SUBMENU,
                    { type: 'item', label: 'Waste Management', icon: MdDelete, path: '/waste', moduleKey: 'waste' },
                    { type: 'item', label: 'Restaurants', icon: MdStore, path: '/restaurants', moduleKey: 'restaurants' },
                    { type: 'item', label: 'Notifications', icon: MdNotifications, path: '/notifications', moduleKey: 'notifications' },
                    { type: 'item', label: 'Reports & Analytics', icon: MdBarChart, path: '/reports', moduleKey: 'reports' },
                    { type: 'item', label: 'Order from CK', icon: MdShoppingCart, path: '/restaurant/order', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'My Inventory', icon: MdInventory2, path: '/restaurant/inventory', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'Stock Transfers', icon: MdSync, path: '/restaurant/stock-transfers', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'Order History', icon: MdHistory, path: '/restaurant/orders', moduleKey: 'restaurant_operations' },
                    { type: 'item', label: 'Menu Management', icon: MdMenuBook, path: '/restaurant/menu', moduleKey: 'restaurant_menu' },
                    { type: 'item', label: 'EPOS Mapping', icon: MdSync, path: '/restaurant/epos-mapping', moduleKey: 'restaurant_epos' },
                    { type: 'item', label: 'My Deliveries', icon: MdLocalShipping, path: '/delivery/dashboard', moduleKey: 'delivery_portal' },
                    { type: 'item', label: 'Order Pool', icon: MdPool, path: '/delivery/pool', moduleKey: 'delivery_portal' },
                    { type: 'item', label: 'Delivery History', icon: MdHistory, path: '/delivery/history', moduleKey: 'delivery_portal' },
                ];
        }
    };

    const getNavItems = () => {
        const rawItems = getRawNavItems();
        const presentModules = new Set(rawItems.map(i => i.moduleKey).filter(Boolean));

        // Extra modules granted dynamically via User Access Control for non-default roles
        const extraModuleDefs = [
            { type: 'item', label: 'Dashboard', icon: MdDashboard, path: '/dashboard', moduleKey: 'dashboard' },
            CK_INVENTORY_SUBMENU,
            PURCHASE_SUBMENU,
            PRODUCTION_SUBMENU,
            BUTCHERING_SUBMENU,
            ORDERS_SUBMENU,
            DELIVERIES_SUBMENU,
            INVOICES_SUBMENU,
            { type: 'item', label: 'Waste Management', icon: MdDelete, path: '/waste', moduleKey: 'waste' },
            { type: 'item', label: 'Restaurants', icon: MdStore, path: '/restaurants', moduleKey: 'restaurants' },
            { type: 'item', label: 'Reports & Analytics', icon: MdBarChart, path: '/reports', moduleKey: 'reports' },
            { type: 'item', label: 'Notifications', icon: MdNotifications, path: '/notifications', moduleKey: 'notifications' },
            { type: 'item', label: 'Order from CK', icon: MdShoppingCart, path: '/restaurant/order', moduleKey: 'restaurant_operations' },
            { type: 'item', label: 'Menu Management', icon: MdMenuBook, path: '/restaurant/menu', moduleKey: 'restaurant_menu' },
            { type: 'item', label: 'EPOS Mapping', icon: MdSync, path: '/restaurant/epos-mapping', moduleKey: 'restaurant_epos' },
            { type: 'item', label: 'Delivery Portal', icon: MdLocalShipping, path: '/delivery/dashboard', moduleKey: 'delivery_portal' },
        ];

        const extraItems = extraModuleDefs.filter(
            def => !presentModules.has(def.moduleKey) && canAccessModule(def.moduleKey)
        );

        const combined = extraItems.length > 0
            ? [...rawItems, { type: 'divider' }, { type: 'section', label: 'Assigned Access' }, ...extraItems]
            : rawItems;

        // Filter out items disabled in access control, then strip orphan dividers/section headers
        const filtered = combined.filter(item => {
            if (!item.moduleKey) return true;
            return canAccessModule(item.moduleKey);
        });

        const cleaned = [];
        for (let i = 0; i < filtered.length; i++) {
            const item = filtered[i];
            if (item.type === 'section') {
                const next = filtered[i + 1];
                if (!next || next.type === 'divider' || next.type === 'section') continue;
            }
            if (item.type === 'divider') {
                if (cleaned.length === 0) continue;
                if (cleaned[cleaned.length - 1].type === 'divider') continue;
            }
            cleaned.push(item);
        }
        while (cleaned.length > 0 && cleaned[cleaned.length - 1].type === 'divider') {
            cleaned.pop();
        }
        return cleaned;
    };

    const isSubmenuActive = (children) => {
        return children?.some(child => location.pathname.startsWith(child.path));
    };

    const navItems = getNavItems();

    // On mobile, always show expanded sidebar when open (ignore isCollapsed)
    const showExpanded = isMobileOpen || !isCollapsed;

    return (
        <aside className={`sidebar ${isCollapsed && !isMobileOpen ? 'collapsed' : ''} ${isMobileOpen ? 'mobile-open' : ''}`}>
            {/* Logo Section */}
            <div className="sidebar-logo">
                <div className="sidebar-logo-icon">
                    <span className="logo-arabic">وطن</span>
                </div>
                {showExpanded && (
                    <div className="sidebar-logo-text">
                        <span className="logo-brand">WATAN</span>
                        <span className="logo-sub">Central Kitchen</span>
                    </div>
                )}
            </div>

            {/* Navigation */}
            <nav className="sidebar-nav">
                {navItems.map((item, index) => {
                    if (item.type === 'divider') {
                        return <div key={`d-${index}`} className="sidebar-divider" />;
                    }

                    if (item.type === 'section') {
                        if (!showExpanded) return null;
                        return (
                            <div key={`s-${index}`} className="sidebar-section-label">
                                {item.label}
                            </div>
                        );
                    }

                    if (item.type === 'submenu') {
                        const isActive = activeSubmenu === item.key || isSubmenuActive(item.children);
                        const isOpen = activeSubmenu === item.key;

                        return (
                            <div key={item.key} className={`sidebar-submenu ${isActive ? 'active' : ''}`}>
                                <button
                                    className={`sidebar-nav-item submenu-trigger ${isActive ? 'active' : ''}`}
                                    onClick={() => toggleSubmenu(item.key)}
                                    title={!showExpanded ? item.label : undefined}
                                >
                                    <item.icon className="nav-icon" />
                                    {showExpanded && (
                                        <>
                                            <span className="nav-label">{item.label}</span>
                                            {isOpen ? <MdExpandLess className="nav-arrow" /> : <MdExpandMore className="nav-arrow" />}
                                        </>
                                    )}
                                </button>
                                {showExpanded && isOpen && (
                                    <div className="submenu-items">
                                        {item.children.map(child => (
                                            <NavLink
                                                key={child.path}
                                                to={child.path}
                                                className={({ isActive }) =>
                                                    `sidebar-nav-item submenu-item ${isActive ? 'active' : ''}`
                                                }
                                                onClick={closeMobile}
                                            >
                                                <span className="submenu-dot" />
                                                <span className="nav-label">{child.label}</span>
                                            </NavLink>
                                        ))}
                                    </div>
                                )}
                            </div>
                        );
                    }

                    // Regular nav item
                    return (
                        <NavLink
                            key={item.path}
                            to={item.path}
                            className={({ isActive }) =>
                                `sidebar-nav-item ${isActive ? 'active' : ''}`
                            }
                            onClick={closeMobile}
                            title={!showExpanded ? item.label : undefined}
                        >
                            <item.icon className="nav-icon" />
                            {showExpanded && <span className="nav-label">{item.label}</span>}
                        </NavLink>
                    );
                })}
            </nav>

            {/* Collapse Toggle */}
            <button
                className="sidebar-toggle hide-mobile"
                onClick={toggleCollapse}
                aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
                {isCollapsed ? <MdChevronRight /> : <MdChevronLeft />}
            </button>
        </aside>
    );
};

export default Sidebar;
