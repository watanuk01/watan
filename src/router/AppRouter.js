import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import ProtectedRoute, { isSouthallBranch, getFallbackAccessiblePath } from './ProtectedRoute';

// Layout
import DashboardLayout from '../layouts/DashboardLayout';

// Auth Pages
import LoginPage from '../pages/auth/LoginPage';
import ForgotPasswordPage from '../pages/auth/ForgotPasswordPage';

// Dashboard Pages
import AdminDashboard from '../pages/dashboard/AdminDashboard';
import RestaurantDashboard from '../pages/dashboard/RestaurantDashboard';
import DeliveryDashboard from '../pages/dashboard/DeliveryDashboard';

// User Access Control & Governance (Super Admin)
import UserAccessControl from '../pages/users/UserAccessControl';
import AuditLogs from '../pages/audit/AuditLogs';
import ProfilePage from '../pages/profile/ProfilePage';
import SettingsPage from '../pages/settings/SettingsPage';

// Inventory
import InventoryItems from '../pages/inventory/InventoryItems';
import CurrentStock from '../pages/inventory/CurrentStock';
import Batches from '../pages/inventory/Batches';
import LowStockAlerts from '../pages/inventory/LowStockAlerts';
import BulkUpload from '../pages/inventory/BulkUpload';

// Purchase
import CreatePurchaseOrder from '../pages/purchase/CreatePurchaseOrder';
import PendingOrders from '../pages/purchase/PendingOrders';
import PurchaseHistory from '../pages/purchase/PurchaseHistory';
import QuickPurchase from '../pages/purchase/QuickPurchase';
import PettyCashHistory from '../pages/purchase/PettyCashHistory';

// Production
import StartProduction from '../pages/production/StartProduction';
import InProgress from '../pages/production/InProgress';
import ProductionHistory from '../pages/production/ProductionHistory';
import ProductionInvoices from '../pages/production/ProductionInvoices';

// Orders (CK)
import TodaysOrders from '../pages/orders/TodaysOrders';
import UndeliveredOrders from '../pages/orders/UndeliveredOrders';

// Restaurant
import PlaceOrder from '../pages/restaurant/PlaceOrder';
import OrderHistory from '../pages/restaurant/OrderHistory';
import RestaurantInventory from '../pages/restaurant/RestaurantInventory';
import RestaurantInvoices from '../pages/restaurant/RestaurantInvoices';
import MenuManagement from '../pages/restaurant/MenuManagement';
import EposMapping from '../pages/restaurant/EposMapping';
import StockTransfers from '../pages/restaurant/StockTransfers';

// Delivery
import DeliveryOrders from '../pages/delivery/DeliveryOrders';
import AdminDeliveryManagement from '../pages/delivery/AdminDeliveryManagement';
import DeliveryAnalytics from '../pages/delivery/DeliveryAnalytics';

// Invoices
import InvoicesPage from '../pages/invoices/InvoicesPage';

// Waste Management
import WasteManagement from '../pages/waste/WasteManagement';

// Butchering & Traceability
import ButcherDashboard from '../pages/butchering/ButcherDashboard';
import NewButcheringOrder from '../pages/butchering/NewButcheringOrder';
import ButcheringHistory from '../pages/butchering/ButcheringHistory';
import BatchTraceability from '../pages/butchering/BatchTraceability';
import CutTypesAdmin from '../pages/butchering/CutTypesAdmin';
import ButcherPurchaseOrder from '../pages/butchering/ButcherPurchaseOrder';
import ButcherInventory from '../pages/butchering/ButcherInventory';

// QR Scan (public)
import QrScanPage from '../pages/scan/QrScanPage';

// Notifications
import NotificationsPage from '../pages/notifications/NotificationsPage';

// Reports & Analytics
import ReportsPage from '../pages/reports/ReportsPage';
import ItemSalesReport from '../pages/reports/ItemSalesReport';
import RestaurantAnalytics from '../pages/reports/RestaurantAnalytics';

// Restaurants Management
import RestaurantsPage from '../pages/restaurants/RestaurantsPage';

// Xero OAuth Callback
import XeroCallback from '../pages/settings/XeroCallback';

// Restaurant Dashboard Guard — only Southall branch gets access
const RestaurantDashboardGuard = () => {
    const { userProfile } = useAuth();
    if (!userProfile) return null;
    if (!isSouthallBranch(userProfile)) {
        return <Navigate to="/restaurant/order" replace />;
    }
    return <RestaurantDashboard />;
};

const AppRouter = () => {
    const { currentUser, userProfile, canAccessModule } = useAuth();

    return (
        <BrowserRouter>
            <Routes>
                {/* ─── Public Routes ─── */}
                <Route
                    path="/login"
                    element={
                        currentUser ? (
                            <Navigate to={getFallbackAccessiblePath(userProfile, canAccessModule)} replace />
                        ) : (
                            <LoginPage />
                        )
                    }
                />
                <Route
                    path="/forgot-password"
                    element={
                        currentUser ? (
                            <Navigate to={getFallbackAccessiblePath(userProfile, canAccessModule)} replace />
                        ) : (
                            <ForgotPasswordPage />
                        )
                    }
                />

                {/* ─── QR Scan — Public (no auth) ─── */}
                <Route path="/scan" element={<QrScanPage />} />

                {/* ─── Xero OAuth Callback (Super Admin only) ─── */}
                <Route
                    path="/callback"
                    element={
                        <ProtectedRoute allowedRoles={['super_admin']} moduleKey="settings">
                            <XeroCallback />
                        </ProtectedRoute>
                    }
                />

                {/* ─── Protected Routes (Dashboard Layout) ─── */}
                <Route
                    element={
                        <ProtectedRoute>
                            <DashboardLayout />
                        </ProtectedRoute>
                    }
                >
                    {/* Admin / Super Admin / CK Staff Dashboard */}
                    <Route
                        path="/dashboard"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff']} moduleKey="dashboard">
                                <AdminDashboard />
                            </ProtectedRoute>
                        }
                    />

                    {/* ─── Central Kitchen Modules ─── */}

                    {/* Inventory Sub-routes */}
                    <Route
                        path="/inventory/items"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="inventory">
                                <InventoryItems />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/inventory/stock"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="inventory">
                                <CurrentStock />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/inventory/batches"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="inventory">
                                <Batches />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/inventory/low-stock"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="inventory">
                                <LowStockAlerts />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/inventory/bulk-upload"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="inventory">
                                <BulkUpload />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/purchase/create"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="purchase">
                                <CreatePurchaseOrder />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/purchase/pending"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="purchase">
                                <PendingOrders />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/purchase/history"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="purchase">
                                <PurchaseHistory />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/purchase/quick"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="purchase">
                                <QuickPurchase />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/purchase/petty-cash-history"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="purchase">
                                <PettyCashHistory />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/production/start"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="production">
                                <StartProduction />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/production/in-progress"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="production">
                                <InProgress />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/production/history"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="production">
                                <ProductionHistory />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/production/invoices"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="production">
                                <ProductionInvoices />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/orders/today"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="orders">
                                <TodaysOrders />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/orders/undelivered"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="orders">
                                <UndeliveredOrders />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/orders/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="orders">
                                <TodaysOrders />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/deliveries/manage"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="deliveries">
                                <AdminDeliveryManagement />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/deliveries/analytics"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef']} moduleKey="deliveries">
                                <DeliveryAnalytics />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/invoices/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff']} moduleKey="invoices">
                                <InvoicesPage />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/waste/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="waste">
                                <WasteManagement />
                            </ProtectedRoute>
                        }
                    />

                    {/* ─── Butchering & Traceability Modules ─── */}
                    <Route
                        path="/butchering"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'butcher']} moduleKey="butchering">
                                <ButcherDashboard />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/butchering/dashboard"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'butcher']} moduleKey="butchering">
                                <ButcherDashboard />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/butchering/new"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'butcher']} moduleKey="butchering">
                                <NewButcheringOrder />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/butchering/history"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'butcher']} moduleKey="butchering">
                                <ButcheringHistory />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/traceability"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'butcher', 'restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="butchering">
                                <BatchTraceability />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/butchering/cut-types"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'butcher']} moduleKey="butchering">
                                <CutTypesAdmin />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/butchering/purchase-order"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'butcher']} moduleKey="butchering">
                                <ButcherPurchaseOrder />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/butchering/inventory"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'chef', 'butcher']} moduleKey="butchering">
                                <ButcherInventory />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/restaurants/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff']} moduleKey="restaurants">
                                <RestaurantsPage />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/restaurants/:id/dashboard"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff']} moduleKey="restaurants">
                                <RestaurantDashboard />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/notifications/*"
                        element={
                            <ProtectedRoute moduleKey="notifications">
                                <NotificationsPage />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/reports/item-sales"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff']} moduleKey="reports">
                                <ItemSalesReport />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/reports/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin', 'ck_staff', 'butcher']} moduleKey="reports">
                                <ReportsPage />
                            </ProtectedRoute>
                        }
                    />

                    {/* ─── Super Admin Only Modules (Removed from Admin) ─── */}
                    <Route
                        path="/users/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin']} moduleKey="users">
                                <Navigate to="/access-control" replace />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/access-control/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin']} moduleKey="users">
                                <UserAccessControl />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/audit-logs/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin']} moduleKey="audit_logs">
                                <AuditLogs />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/restaurant-analytics/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin']} moduleKey="restaurant_analytics">
                                <RestaurantAnalytics />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/settings/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin']} moduleKey="settings">
                                <SettingsPage />
                            </ProtectedRoute>
                        }
                    />

                    {/* Profile — accessible to all roles */}
                    <Route path="/profile" element={<ProfilePage />} />

                    {/* ─── Restaurant Modules ─── */}
                    <Route
                        path="/restaurant/dashboard"
                        element={
                            <ProtectedRoute allowedRoles={['restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="dashboard">
                                <RestaurantDashboardGuard />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/restaurant/order/*"
                        element={
                            <ProtectedRoute allowedRoles={['restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="restaurant_operations">
                                <PlaceOrder />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/restaurant/inventory/*"
                        element={
                            <ProtectedRoute allowedRoles={['restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="restaurant_operations">
                                <RestaurantInventory />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/restaurant/stock-transfers"
                        element={
                            <ProtectedRoute allowedRoles={['restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="restaurant_operations">
                                <StockTransfers />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/restaurant/orders/*"
                        element={
                            <ProtectedRoute allowedRoles={['restaurant_manager', 'restaurant_manager_non_managed']} moduleKey="restaurant_operations">
                                <OrderHistory />
                            </ProtectedRoute>
                        }
                    />
                    {/* Restaurant Invoices — admin & super_admin */}
                    <Route
                        path="/restaurant/invoices/*"
                        element={
                            <ProtectedRoute allowedRoles={['super_admin', 'admin']} moduleKey="invoices">
                                <RestaurantInvoices />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/restaurant/menu/*"
                        element={
                            <ProtectedRoute allowedRoles={['restaurant_manager']} moduleKey="restaurant_menu">
                                <MenuManagement />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/restaurant/epos-mapping"
                        element={
                            <ProtectedRoute allowedRoles={['restaurant_manager']} moduleKey="restaurant_epos">
                                <EposMapping />
                            </ProtectedRoute>
                        }
                    />

                    {/* ─── Delivery Partner Modules ─── */}
                    <Route
                        path="/delivery/dashboard"
                        element={
                            <ProtectedRoute allowedRoles={['delivery_partner']} moduleKey="delivery_portal">
                                <DeliveryDashboard />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/delivery/pool/*"
                        element={
                            <ProtectedRoute allowedRoles={['delivery_partner']} moduleKey="delivery_portal">
                                <DeliveryOrders />
                            </ProtectedRoute>
                        }
                    />
                    <Route
                        path="/delivery/history/*"
                        element={
                            <ProtectedRoute allowedRoles={['delivery_partner']} moduleKey="delivery_portal">
                                <DeliveryOrders />
                            </ProtectedRoute>
                        }
                    />
                </Route>

                {/* ─── Catch-all Redirect ─── */}
                <Route path="*" element={<Navigate to="/login" replace />} />
            </Routes>
        </BrowserRouter>
    );
};

export default AppRouter;
