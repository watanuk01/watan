import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { SUPER_ADMIN_ONLY_MODULES } from '../services/accessControlService';

export const getFallbackAccessiblePath = (userProfile, canAccessModule) => {
    if (!userProfile) return '/login';
    const role = userProfile.role;
    const preferred = getDashboardPath(role, userProfile.restaurant_id, userProfile);
    if (!canAccessModule) return preferred;

    const pathToModule = [
        { path: '/dashboard', moduleKey: 'dashboard' },
        { path: '/restaurant/dashboard', moduleKey: 'dashboard' },
        { path: '/butchering/dashboard', moduleKey: 'dashboard' },
        { path: '/delivery/dashboard', moduleKey: 'delivery_portal' },
        { path: '/inventory/items', moduleKey: 'inventory' },
        { path: '/purchase/create', moduleKey: 'purchase' },
        { path: '/production/start', moduleKey: 'production' },
        { path: '/butchering/dashboard', moduleKey: 'butchering' },
        { path: '/orders/today', moduleKey: 'orders' },
        { path: '/deliveries/manage', moduleKey: 'deliveries' },
        { path: '/invoices/all', moduleKey: 'invoices' },
        { path: '/waste', moduleKey: 'waste' },
        { path: '/restaurants', moduleKey: 'restaurants' },
        { path: '/reports', moduleKey: 'reports' },
        { path: '/restaurant/order', moduleKey: 'restaurant_operations' },
        { path: '/restaurant/menu', moduleKey: 'restaurant_menu' },
        { path: '/restaurant/epos-mapping', moduleKey: 'restaurant_epos' },
        { path: '/notifications', moduleKey: 'notifications' },
        { path: '/restaurant-analytics', moduleKey: 'restaurant_analytics' },
        { path: '/access-control', moduleKey: 'users' },
    ];

    const preferredEntry = pathToModule.find(p => p.path === preferred);
    if (preferredEntry && canAccessModule(preferredEntry.moduleKey)) {
        return preferred;
    }

    const firstAllowed = pathToModule.find(p => canAccessModule(p.moduleKey));
    return firstAllowed ? firstAllowed.path : '/profile';
};

const ProtectedRoute = ({ children, allowedRoles, moduleKey }) => {
    const { currentUser, userProfile, loading, canAccessModule, rolePermissions } = useAuth();
    const location = useLocation();

    if (loading) {
        return <LoadingSpinner fullScreen />;
    }

    if (!currentUser) {
        return <Navigate to="/login" state={{ from: location }} replace />;
    }

    if (userProfile) {
        const role = userProfile.role;
        const isSuperAdmin = role === 'super_admin';

        // Strict lock on Super Admin modules (users, settings, access_control, audit_logs)
        if (moduleKey && SUPER_ADMIN_ONLY_MODULES.includes(moduleKey) && !isSuperAdmin) {
            const fallback = getFallbackAccessiblePath(userProfile, canAccessModule);
            return <Navigate to={fallback} replace />;
        }

        // If moduleKey is provided and access control has explicit configuration for this role/user
        if (moduleKey && !isSuperAdmin) {
            const hasExplicitMatrix = Boolean(userProfile.use_custom_access || rolePermissions?.[role]);
            if (hasExplicitMatrix) {
                if (!canAccessModule(moduleKey)) {
                    const fallback = getFallbackAccessiblePath(userProfile, canAccessModule);
                    return <Navigate to={fallback} replace />;
                }
                return children;
            }
        }

        if (allowedRoles && !allowedRoles.includes(role)) {
            const fallback = getFallbackAccessiblePath(userProfile, canAccessModule);
            return <Navigate to={fallback} replace />;
        }
    }

    return children;
};

export const isSouthallBranch = (profile) => {
    if (!profile) return false;
    const str = `${profile.restaurant_id || ''} ${profile.restaurant_name || ''} ${profile.name || ''}`.toLowerCase();
    return str.includes('southall');
};

export const getDashboardPath = (role, restaurantId, userProfile) => {
    switch (role) {
        case 'super_admin':
        case 'admin':
        case 'ck_staff':
            return '/dashboard';
        case 'chef':
            return '/inventory/items';
        case 'butcher':
            return '/butchering/dashboard';
        case 'restaurant_manager':
        case 'restaurant_manager_non_managed':
            if (!isSouthallBranch(userProfile || { restaurant_id: restaurantId })) {
                return '/restaurant/order';
            }
            return '/restaurant/dashboard';
        case 'delivery_partner':
            return '/delivery/dashboard';
        default:
            return '/dashboard';
    }
};

export default ProtectedRoute;
