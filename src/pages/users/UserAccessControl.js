import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Pagination from '../../components/common/Pagination';
import { useAuth } from '../../contexts/AuthContext';
import UserFormModal from './UserFormModal';
import {
    getAllUsers,
    createUser,
    updateUser,
    disableUser,
    enableUser,
    deleteUserDoc,
    resetUserPassword,
    sendResetEmailToUser,
    setUserMaskRecipes,
    ROLE_OPTIONS,
    getRoleLabel,
} from '../../services/userService';
import {
    APP_MODULES,
    PERMISSION_ACTIONS,
    DEFAULT_ROLE_PERMISSIONS,
    getRolePermissionsMatrix,
    saveRolePermissions,
    saveUserAccessOverride,
    discoverAllRoles,
    normalizeRolePermissions,
    resolveEffectivePermissions,
} from '../../services/accessControlService';
import {
    MdAdminPanelSettings,
    MdSecurity,
    MdPeople,
    MdSearch,
    MdRefresh,
    MdSave,
    MdRestore,
    MdVisibility,
    MdVisibilityOff,
    MdContentCopy,
    MdPassword,
    MdTune,
    MdLock,
    MdCheckCircle,
    MdCancel,
    MdBlock,
    MdClose,
    MdInfo,
    MdAdd,
    MdEdit,
    MdDelete,
} from 'react-icons/md';
import toast from 'react-hot-toast';
import './UserAccessControl.css';

const formatDateTime = (d) => {
    if (!d) return '—';
    const date = d instanceof Date ? d : new Date(d);
    if (isNaN(date.getTime())) return '—';
    return date.toLocaleString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
};

const copyText = async (text, label = 'Value') => {
    try {
        await navigator.clipboard.writeText(text || '');
        toast.success(`${label} copied`);
    } catch {
        toast.error('Copy failed');
    }
};

const CredentialPasswordCell = ({ password }) => {
    const [show, setShow] = useState(false);
    if (!password) {
        return (
            <span className="badge badge-warning" style={{ fontSize: 11 }}>
                Legacy / Reset Required
            </span>
        );
    }
    return (
        <div className="uac-cred-box">
            <span>{show ? password : '••••••••'}</span>
            <button
                type="button"
                className="uac-icon-btn"
                onClick={() => setShow(s => !s)}
                title={show ? 'Hide password' : 'View password'}
            >
                {show ? <MdVisibilityOff size={15} /> : <MdVisibility size={15} />}
            </button>
            <button
                type="button"
                className="uac-icon-btn"
                onClick={() => copyText(password, 'Password')}
                title="Copy password"
            >
                <MdContentCopy size={14} />
            </button>
        </div>
    );
};

const UserAccessControl = () => {
    const { userProfile } = useAuth();
    const [activeTab, setActiveTab] = useState('users'); // 'users' | 'roles'
    const [users, setUsers] = useState([]);
    const [roleMatrix, setRoleMatrix] = useState({});
    const [loading, setLoading] = useState(true);

    // Role Matrix Tab State
    const [selectedRole, setSelectedRole] = useState('admin');
    const [draftRolePerms, setDraftRolePerms] = useState({});
    const [savingRole, setSavingRole] = useState(false);

    // Users & Login Details Tab State
    const [searchQuery, setSearchQuery] = useState('');
    const [roleFilter, setRoleFilter] = useState('all');
    const [statusFilter, setStatusFilter] = useState('all');
    const [accessFilter, setAccessFilter] = useState('all');
    const [currentPage, setCurrentPage] = useState(1);
    const [itemsPerPage, setItemsPerPage] = useState(10);

    // Modals
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [editingUser, setEditingUser] = useState(null);
    const [deleteConfirm, setDeleteConfirm] = useState(null);
    const [viewingUser, setViewingUser] = useState(null);
    const [viewShowPassword, setViewShowPassword] = useState(false);

    const [passwordUser, setPasswordUser] = useState(null);
    const [currentPwdInput, setCurrentPwdInput] = useState('');
    const [newPwdInput, setNewPwdInput] = useState('');
    const [updatingPwd, setUpdatingPwd] = useState(false);

    const [accessUser, setAccessUser] = useState(null);
    const [useCustomAccess, setUseCustomAccess] = useState(false);
    const [draftUserPerms, setDraftUserPerms] = useState({});
    const [draftMaskRecipes, setDraftMaskRecipes] = useState(false);
    const [savingUserAccess, setSavingUserAccess] = useState(false);
    const [togglingMaskId, setTogglingMaskId] = useState(null);

    const loadAllData = useCallback(async () => {
        setLoading(true);
        try {
            const fetchedUsers = await getAllUsers();
            const extraRoles = fetchedUsers.map(u => u.role).filter(Boolean);
            const matrix = await getRolePermissionsMatrix(extraRoles);
            setUsers(fetchedUsers);
            setRoleMatrix(matrix);
        } catch (err) {
            console.error('Failed to load access control data:', err);
            toast.error('Failed to load users and permissions');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadAllData();
    }, [loadAllData]);

    const allRoles = useMemo(
        () => discoverAllRoles(ROLE_OPTIONS, users),
        [users]
    );

    useEffect(() => {
        if (selectedRole && roleMatrix[selectedRole]) {
            setDraftRolePerms(normalizeRolePermissions(selectedRole, roleMatrix[selectedRole]));
        } else if (selectedRole) {
            setDraftRolePerms(normalizeRolePermissions(selectedRole, {}));
        }
    }, [selectedRole, roleMatrix]);

    const groupedModules = useMemo(() => {
        const groups = {};
        APP_MODULES.forEach(m => {
            if (!groups[m.category]) groups[m.category] = [];
            groups[m.category].push(m);
        });
        return groups;
    }, []);

    // ─── Role Matrix Handlers ───
    const handleToggleRoleModule = (mod) => {
        if (selectedRole === 'super_admin' || mod.superAdminOnly) return;
        setDraftRolePerms(prev => {
            const cur = prev[mod.key] || { enabled: false, view: false, create: false, edit: false, delete: false };
            const nextEnabled = !cur.enabled;
            return {
                ...prev,
                [mod.key]: {
                    enabled: nextEnabled,
                    view: nextEnabled,
                    create: nextEnabled ? (cur.create || false) : false,
                    edit: nextEnabled ? (cur.edit || false) : false,
                    delete: nextEnabled ? (cur.delete || false) : false,
                },
            };
        });
    };

    const handleToggleRoleAction = (mod, actionKey) => {
        if (selectedRole === 'super_admin' || mod.superAdminOnly) return;
        setDraftRolePerms(prev => {
            const cur = prev[mod.key] || { enabled: false, view: false, create: false, edit: false, delete: false };
            const nextVal = !cur[actionKey];
            const updated = {
                ...cur,
                [actionKey]: nextVal,
            };
            if (nextVal && !updated.enabled) updated.enabled = true;
            if (nextVal && actionKey !== 'view') updated.view = true;
            return { ...prev, [mod.key]: updated };
        });
    };

    const handleResetRoleDefaults = () => {
        const defaults = DEFAULT_ROLE_PERMISSIONS[selectedRole] || {};
        setDraftRolePerms(normalizeRolePermissions(selectedRole, defaults));
        toast('Reset draft to role defaults (click Save to apply)', { icon: '↺' });
    };

    const handleSaveRolePermissions = async () => {
        if (selectedRole === 'super_admin') return;
        setSavingRole(true);
        try {
            const saved = await saveRolePermissions(selectedRole, draftRolePerms);
            setRoleMatrix(prev => ({ ...prev, [selectedRole]: saved }));
            toast.success(`Permissions saved for ${getRoleLabel(selectedRole)}`);
        } catch (err) {
            console.error('Failed to save role permissions:', err);
            toast.error('Failed to save role permissions');
        } finally {
            setSavingRole(false);
        }
    };

    // ─── Users Tab Filtering ───
    const filteredUsers = useMemo(() => {
        let list = [...users];
        if (searchQuery.trim()) {
            const q = searchQuery.toLowerCase();
            list = list.filter(u =>
                u.name?.toLowerCase().includes(q) ||
                u.email?.toLowerCase().includes(q) ||
                u.phone?.toLowerCase().includes(q) ||
                u.restaurant_name?.toLowerCase().includes(q) ||
                u.id?.toLowerCase().includes(q)
            );
        }
        if (roleFilter !== 'all') {
            list = list.filter(u => u.role === roleFilter);
        }
        if (statusFilter !== 'all') {
            list = list.filter(u => (u.status || 'active') === statusFilter);
        }
        if (accessFilter === 'custom') {
            list = list.filter(u => Boolean(u.use_custom_access));
        } else if (accessFilter === 'default') {
            list = list.filter(u => !u.use_custom_access);
        }
        return list;
    }, [users, searchQuery, roleFilter, statusFilter, accessFilter]);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, roleFilter, statusFilter, accessFilter]);

    const paginatedUsers = filteredUsers.slice(
        (currentPage - 1) * itemsPerPage,
        currentPage * itemsPerPage
    );

    // ─── User Create / Edit / Delete Handlers ───
    const handleCreateUser = async (formData) => {
        try {
            await createUser(formData);
            toast.success(`User ${formData.name} created successfully`);
            setShowCreateModal(false);
            await loadAllData();
        } catch (err) {
            console.error('Error creating user:', err);
            if (err.code === 'auth/email-already-in-use') {
                toast.error('A user with this email already exists');
            } else if (err.code === 'auth/weak-password') {
                toast.error('Password must be at least 6 characters');
            } else {
                toast.error('Failed to create user: ' + err.message);
            }
            throw err;
        }
    };

    const handleUpdateUser = async (formData) => {
        try {
            const { id, ...updates } = formData;
            await updateUser(id, updates);
            toast.success(`User ${formData.name} updated successfully`);
            setEditingUser(null);
            await loadAllData();
        } catch (err) {
            console.error('Error updating user:', err);
            toast.error('Failed to update user');
            throw err;
        }
    };

    const handleDeleteUser = async () => {
        if (!deleteConfirm) return;
        try {
            await deleteUserDoc(deleteConfirm.id);
            toast.success(`User ${deleteConfirm.name} deleted`);
            setDeleteConfirm(null);
            await loadAllData();
        } catch (err) {
            console.error('Error deleting user:', err);
            toast.error('Failed to delete user');
        }
    };

    // ─── Password Update Handlers ───
    const openPasswordModal = (user) => {
        setPasswordUser(user);
        setCurrentPwdInput(user.password || '');
        setNewPwdInput('');
    };

    const handleUpdatePassword = async (e) => {
        e.preventDefault();
        if (!passwordUser) return;
        if (!currentPwdInput) {
            toast.error('Current password is required to update Firebase Auth password directly');
            return;
        }
        if (newPwdInput.length < 6) {
            toast.error('New password must be at least 6 characters');
            return;
        }
        setUpdatingPwd(true);
        try {
            await resetUserPassword(passwordUser.id, passwordUser.email, currentPwdInput, newPwdInput);
            toast.success(`Password updated for ${passwordUser.name}`);
            setPasswordUser(null);
            await loadAllData();
        } catch (err) {
            console.error('Password update error:', err);
            toast.error('Could not update password. Verify the current password or send a reset email.');
        } finally {
            setUpdatingPwd(false);
        }
    };

    const handleSendResetEmail = async () => {
        if (!passwordUser?.email) return;
        setUpdatingPwd(true);
        try {
            await sendResetEmailToUser(passwordUser.email);
            toast.success(`Password reset email sent to ${passwordUser.email}`);
            setPasswordUser(null);
        } catch (err) {
            console.error('Reset email error:', err);
            toast.error('Failed to send reset email');
        } finally {
            setUpdatingPwd(false);
        }
    };

    // ─── Per-User Access Override Handlers ───
    const openUserAccessModal = (user) => {
        setAccessUser(user);
        setUseCustomAccess(Boolean(user.use_custom_access));
        setDraftMaskRecipes(Boolean(user.mask_recipes));
        const effective = resolveEffectivePermissions(user, roleMatrix);
        setDraftUserPerms(effective);
    };

    const handleQuickToggleMaskRecipes = async (user) => {
        if (!user || user.role === 'super_admin') return;
        const nextVal = !user.mask_recipes;
        // Optimistic instant update in UI
        setUsers(prev => prev.map(u => u.id === user.id ? { ...u, mask_recipes: nextVal } : u));
        if (viewingUser?.id === user.id) {
            setViewingUser(prev => prev ? { ...prev, mask_recipes: nextVal } : null);
        }
        try {
            await setUserMaskRecipes(user.id, nextVal);
            toast.success(
                nextVal
                    ? `Recipes & ingredients masked for ${user.name}`
                    : `Recipes & ingredients visible for ${user.name}`
            );
        } catch (err) {
            setUsers(prev => prev.map(u => u.id === user.id ? { ...u, mask_recipes: !nextVal } : u));
            if (viewingUser?.id === user.id) {
                setViewingUser(prev => prev ? { ...prev, mask_recipes: !nextVal } : null);
            }
            console.error('Mask toggle error:', err);
            toast.error('Failed to update recipe masking');
        }
    };

    const handleToggleUserModule = (mod) => {
        if (!accessUser || accessUser.role === 'super_admin' || mod.superAdminOnly) return;
        setUseCustomAccess(true);
        setDraftUserPerms(prev => {
            const cur = prev[mod.key] || { enabled: false, view: false, create: false, edit: false, delete: false };
            const nextEnabled = !cur.enabled;
            return {
                ...prev,
                [mod.key]: {
                    enabled: nextEnabled,
                    view: nextEnabled,
                    create: nextEnabled ? (cur.create || false) : false,
                    edit: nextEnabled ? (cur.edit || false) : false,
                    delete: nextEnabled ? (cur.delete || false) : false,
                },
            };
        });
    };

    const handleToggleUserAction = (mod, actionKey) => {
        if (!accessUser || accessUser.role === 'super_admin' || mod.superAdminOnly) return;
        setUseCustomAccess(true);
        setDraftUserPerms(prev => {
            const cur = prev[mod.key] || { enabled: false, view: false, create: false, edit: false, delete: false };
            const nextVal = !cur[actionKey];
            const updated = { ...cur, [actionKey]: nextVal };
            if (nextVal && !updated.enabled) updated.enabled = true;
            if (nextVal && actionKey !== 'view') updated.view = true;
            return { ...prev, [mod.key]: updated };
        });
    };

    const handleSaveUserAccess = async () => {
        if (!accessUser) return;
        setSavingUserAccess(true);
        try {
            await saveUserAccessOverride(accessUser.id, accessUser, {
                use_custom_access: useCustomAccess,
                custom_permissions: draftUserPerms,
            });
            if (accessUser.role !== 'super_admin' && Boolean(accessUser.mask_recipes) !== Boolean(draftMaskRecipes)) {
                await setUserMaskRecipes(accessUser.id, draftMaskRecipes);
            }
            setUsers(prev => prev.map(u => u.id === accessUser.id ? {
                ...u,
                use_custom_access: useCustomAccess,
                custom_permissions: draftUserPerms,
                mask_recipes: accessUser.role !== 'super_admin' ? Boolean(draftMaskRecipes) : false,
            } : u));
            toast.success(`Module access updated for ${accessUser.name}`);
            setAccessUser(null);
        } catch (err) {
            console.error('Failed to save user access:', err);
            toast.error('Failed to update user access');
        } finally {
            setSavingUserAccess(false);
        }
    };

    const handleToggleUserStatus = async (user) => {
        const nextStatus = (user.status || 'active') === 'active' ? 'disabled' : 'active';
        setUsers(prev => prev.map(u => u.id === user.id ? { ...u, status: nextStatus } : u));
        try {
            if (nextStatus === 'disabled') {
                await disableUser(user.id);
                toast.success(`Disabled ${user.name}`);
            } else {
                await enableUser(user.id);
                toast.success(`Enabled ${user.name}`);
            }
        } catch (err) {
            setUsers(prev => prev.map(u => u.id === user.id ? { ...u, status: user.status || 'active' } : u));
            toast.error('Failed to update user status');
        }
    };

    const handleQuickRoleChange = async (user, newRole) => {
        if (!newRole || newRole === user.role) return;
        const prevRole = user.role;
        setUsers(prev => prev.map(u => u.id === user.id ? { ...u, role: newRole } : u));
        if (viewingUser?.id === user.id) {
            setViewingUser(prev => prev ? { ...prev, role: newRole } : null);
        }
        try {
            await updateUser(user.id, { role: newRole });
            toast.success(`Updated ${user.name}'s role to ${getRoleLabel(newRole)}`);
        } catch (err) {
            setUsers(prev => prev.map(u => u.id === user.id ? { ...u, role: prevRole } : u));
            if (viewingUser?.id === user.id) {
                setViewingUser(prev => prev ? { ...prev, role: prevRole } : null);
            }
            toast.error('Failed to update user role');
        }
    };

    const getEnabledModuleCount = (user) => {
        const eff = resolveEffectivePermissions(user, roleMatrix);
        return Object.values(eff).filter(p => p?.enabled).length;
    };

    return (
        <div className="uac-page">
            {/* Header */}
            <div className="page-header">
                <div>
                    <h2 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <MdAdminPanelSettings style={{ color: 'var(--color-primary)' }} /> User Access Control
                    </h2>
                    <p className="page-subtitle">
                        Create users, manage role-based module permissions, inspect complete login details, and update passwords
                    </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                    <button
                        className="btn btn-primary btn-md"
                        onClick={() => setShowCreateModal(true)}
                    >
                        <MdAdd /> Create User
                    </button>
                    <button className="btn-refresh" onClick={loadAllData} title="Refresh">
                        <MdRefresh />
                    </button>
                </div>
            </div>

            {/* Summary Stats */}
            <div className="user-stats">
                <div className="user-stat">
                    <span className="stat-value">{allRoles.length}</span>
                    <span className="stat-label">Total Roles</span>
                </div>
                <div className="user-stat">
                    <span className="stat-value">{users.length}</span>
                    <span className="stat-label">Total Users</span>
                </div>
                <div className="user-stat">
                    <span className="stat-value" style={{ color: 'var(--color-success)' }}>
                        {users.filter(u => (u.status || 'active') === 'active').length}
                    </span>
                    <span className="stat-label">Active Logins</span>
                </div>
                <div className="user-stat">
                    <span className="stat-value" style={{ color: 'var(--color-primary)' }}>
                        {users.filter(u => u.use_custom_access).length}
                    </span>
                    <span className="stat-label">Custom Access Users</span>
                </div>
                <div className="user-stat">
                    <span className="stat-value">{APP_MODULES.length}</span>
                    <span className="stat-label">App Modules</span>
                </div>
            </div>

            {/* Navigation Tabs */}
            <div className="uac-tabs">
                <button
                    className={`uac-tab-btn ${activeTab === 'users' ? 'active' : ''}`}
                    onClick={() => setActiveTab('users')}
                >
                    <MdPeople size={18} /> Users, Login Details &amp; Passwords ({users.length})
                </button>
                <button
                    className={`uac-tab-btn ${activeTab === 'roles' ? 'active' : ''}`}
                    onClick={() => setActiveTab('roles')}
                >
                    <MdSecurity size={18} /> Roles &amp; Module Permissions ({allRoles.length})
                </button>
            </div>

            {/* ═══ TAB 1: USERS & COMPLETE LOGIN DETAILS ═══ */}
            {activeTab === 'users' && (
                <>
                    <div className="filters-bar">
                        <div className="search-filter">
                            <MdSearch className="filter-icon" />
                            <input
                                type="text"
                                className="form-input filter-input"
                                placeholder="Search by name, email, phone, branch, or UID..."
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                            />
                        </div>

                        <div className="filter-group">
                            <select
                                className="form-select filter-select"
                                value={roleFilter}
                                onChange={(e) => setRoleFilter(e.target.value)}
                            >
                                <option value="all">All Roles ({users.length})</option>
                                {allRoles.map(r => (
                                    <option key={r.value} value={r.value}>
                                        {r.label} ({r.userCount})
                                    </option>
                                ))}
                            </select>

                            <select
                                className="form-select filter-select"
                                value={statusFilter}
                                onChange={(e) => setStatusFilter(e.target.value)}
                            >
                                <option value="all">All Status</option>
                                <option value="active">Active</option>
                                <option value="disabled">Disabled</option>
                            </select>

                            <select
                                className="form-select filter-select"
                                value={accessFilter}
                                onChange={(e) => setAccessFilter(e.target.value)}
                            >
                                <option value="all">All Access Modes</option>
                                <option value="default">Role Default</option>
                                <option value="custom">Custom Override</option>
                            </select>
                        </div>
                    </div>

                    <div className="card">
                        <div className="data-table-wrapper uac-table-wrapper">
                            <table className="data-table uac-users-table">
                                <thead>
                                    <tr>
                                        <th className="col-user">User &amp; Branch</th>
                                        <th className="col-role">Role</th>
                                        <th className="col-email">Login Email</th>
                                        <th className="col-pwd">Password</th>
                                        <th className="col-login">Last Login</th>
                                        <th className="col-status">Status</th>
                                        <th className="col-mods">Modules</th>
                                        <th>Mask Recipes</th>
                                        <th className="col-actions">Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {loading ? (
                                        Array.from({ length: 5 }).map((_, i) => (
                                            <tr key={i}>
                                                <td><div className="skeleton skeleton-text" style={{ width: 170 }} /></td>
                                                <td><div className="skeleton skeleton-text" style={{ width: 120 }} /></td>
                                                <td><div className="skeleton skeleton-text" style={{ width: 160 }} /></td>
                                                <td><div className="skeleton skeleton-text" style={{ width: 110 }} /></td>
                                                <td><div className="skeleton skeleton-text" style={{ width: 110 }} /></td>
                                                <td><div className="skeleton skeleton-text" style={{ width: 70 }} /></td>
                                                <td><div className="skeleton skeleton-text" style={{ width: 90 }} /></td>
                                                <td><div className="skeleton skeleton-text" style={{ width: 80 }} /></td>
                                                <td></td>
                                            </tr>
                                        ))
                                    ) : filteredUsers.length === 0 ? (
                                        <tr>
                                            <td colSpan="9">
                                                <div className="empty-state" style={{ padding: 'var(--space-8)' }}>
                                                    <div className="empty-state-icon">🔐</div>
                                                    <div className="empty-state-title">No matching users</div>
                                                    <div className="empty-state-description">
                                                        Try adjusting your search or role filters.
                                                    </div>
                                                </div>
                                            </td>
                                        </tr>
                                    ) : (
                                        paginatedUsers.map(user => {
                                            const modCount = getEnabledModuleCount(user);
                                            const isActive = (user.status || 'active') === 'active';
                                            return (
                                                <tr key={user.id} className={!isActive ? 'row-disabled' : ''}>
                                                    <td>
                                                        <div className="user-cell">
                                                            <div className="user-cell-avatar">
                                                                {user.name?.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2) || 'U'}
                                                            </div>
                                                            <div className="user-cell-info">
                                                                <span className="user-cell-name">{user.name || 'Unnamed User'}</span>
                                                                <span className="user-cell-email">
                                                                    {user.restaurant_name || user.phone || user.id.slice(0, 12)}
                                                                </span>
                                                            </div>
                                                        </div>
                                                    </td>
                                                    <td>
                                                        <span className="badge badge-primary">{getRoleLabel(user.role)}</span>
                                                    </td>
                                                    <td>
                                                        <div className="uac-cred-box">
                                                            <span className="uac-cred-email" title={user.email || ''}>{user.email || '—'}</span>
                                                            {user.email && (
                                                                <button
                                                                    type="button"
                                                                    className="uac-icon-btn"
                                                                    onClick={() => copyText(user.email, 'Email')}
                                                                    title="Copy email"
                                                                >
                                                                    <MdContentCopy size={14} />
                                                                </button>
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td>
                                                        <CredentialPasswordCell password={user.password} />
                                                    </td>
                                                    <td style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-secondary)', whiteSpace: 'nowrap' }}>
                                                        {formatDateTime(user.last_login_at)}
                                                    </td>
                                                    <td>
                                                        {isActive ? (
                                                            <span className="badge badge-success"><MdCheckCircle /> Active</span>
                                                        ) : (
                                                            <span className="badge badge-danger"><MdCancel /> Disabled</span>
                                                        )}
                                                    </td>
                                                    <td>
                                                        <span
                                                            className={`badge ${user.use_custom_access ? 'badge-warning' : 'badge-neutral'}`}
                                                            title={user.use_custom_access ? 'Custom module permissions' : 'Using role defaults'}
                                                        >
                                                            {user.use_custom_access ? `Custom (${modCount})` : `Role (${modCount})`}
                                                        </span>
                                                    </td>
                                                    <td>
                                                        {user.role === 'super_admin' ? (
                                                            <span className="badge badge-neutral" style={{ fontSize: 11 }}>Always Visible</span>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                onClick={() => handleQuickToggleMaskRecipes(user)}
                                                                disabled={togglingMaskId === user.id}
                                                                title={user.mask_recipes ? 'Click to unmask recipes & ingredients' : 'Click to mask/blur recipes & ingredients'}
                                                                style={{
                                                                    display: 'inline-flex',
                                                                    alignItems: 'center',
                                                                    gap: 6,
                                                                    padding: '4px 10px',
                                                                    borderRadius: 999,
                                                                    fontSize: 11,
                                                                    fontWeight: 700,
                                                                    cursor: togglingMaskId === user.id ? 'wait' : 'pointer',
                                                                    border: user.mask_recipes
                                                                        ? '1px solid rgba(245, 158, 11, 0.5)'
                                                                        : '1px solid var(--color-border)',
                                                                    background: user.mask_recipes
                                                                        ? 'rgba(245, 158, 11, 0.16)'
                                                                        : 'var(--color-bg-elevated)',
                                                                    color: user.mask_recipes ? '#fbbf24' : 'var(--color-text-muted)',
                                                                }}
                                                            >
                                                                <MdLock size={12} />
                                                                {togglingMaskId === user.id ? 'Updating...' : (user.mask_recipes ? 'MASKED (ON)' : 'Visible (OFF)')}
                                                            </button>
                                                        )}
                                                    </td>
                                                    <td>
                                                        <div className="uac-row-actions">
                                                            <button
                                                                className="btn btn-ghost btn-sm"
                                                                onClick={() => { setViewingUser(user); setViewShowPassword(false); }}
                                                                title="View complete login details & permissions"
                                                            >
                                                                <MdVisibility />
                                                            </button>
                                                            <button
                                                                className="btn btn-ghost btn-sm"
                                                                onClick={() => setEditingUser(user)}
                                                                title="Edit user profile & role"
                                                            >
                                                                <MdEdit />
                                                            </button>
                                                            <button
                                                                className="btn btn-ghost btn-sm"
                                                                onClick={() => openPasswordModal(user)}
                                                                title="Update password"
                                                            >
                                                                <MdPassword />
                                                            </button>
                                                            <button
                                                                className="btn btn-ghost btn-sm"
                                                                onClick={() => openUserAccessModal(user)}
                                                                title="Assign user modules & permissions"
                                                            >
                                                                <MdTune />
                                                            </button>
                                                            <button
                                                                className="btn btn-ghost btn-sm"
                                                                onClick={() => handleToggleUserStatus(user)}
                                                                title={isActive ? 'Disable user' : 'Enable user'}
                                                                style={{ color: isActive ? 'var(--color-danger)' : 'var(--color-success)' }}
                                                            >
                                                                {isActive ? <MdBlock /> : <MdCheckCircle />}
                                                            </button>
                                                            {user.id !== userProfile?.id && (
                                                                <button
                                                                    className="btn btn-ghost btn-sm"
                                                                    onClick={() => setDeleteConfirm(user)}
                                                                    title="Delete user"
                                                                    style={{ color: 'var(--color-danger)' }}
                                                                >
                                                                    <MdDelete />
                                                                </button>
                                                            )}
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    {!loading && filteredUsers.length > 0 && (
                        <Pagination
                            currentPage={currentPage}
                            totalItems={filteredUsers.length}
                            itemsPerPage={itemsPerPage}
                            onPageChange={setCurrentPage}
                            onItemsPerPageChange={setItemsPerPage}
                        />
                    )}
                </>
            )}

            {/* ═══ TAB 2: ROLES & MODULE PERMISSIONS MATRIX ═══ */}
            {activeTab === 'roles' && (
                <div className="uac-role-layout">
                    {/* Role Selector Sidebar */}
                    <div className="uac-role-list-card">
                        <div className="uac-role-list-title">All Roles ({allRoles.length})</div>
                        {allRoles.map(role => (
                            <button
                                key={role.value}
                                type="button"
                                className={`uac-role-item ${selectedRole === role.value ? 'active' : ''}`}
                                onClick={() => setSelectedRole(role.value)}
                            >
                                <div>
                                    <span className="uac-role-item-name">{role.label}</span>
                                    <span className="uac-role-item-key">{role.value}</span>
                                </div>
                                <span className="uac-role-count" title={`${role.userCount} users`}>
                                    {role.userCount}
                                </span>
                            </button>
                        ))}
                    </div>

                    {/* Permissions Matrix Panel */}
                    <div className="uac-perm-panel">
                        <div className="uac-perm-header">
                            <div>
                                <h3 style={{ margin: 0, fontSize: 'var(--text-lg)' }}>
                                    {getRoleLabel(selectedRole)} — Module Access
                                </h3>
                                <p style={{ margin: '4px 0 0', fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                                    Role key: <code>{selectedRole}</code> · Assign modules and action permissions for all users with this role.
                                </p>
                            </div>
                            {selectedRole !== 'super_admin' && (
                                <div className="uac-perm-actions">
                                    <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        onClick={handleResetRoleDefaults}
                                        disabled={savingRole}
                                    >
                                        <MdRestore /> Reset Defaults
                                    </button>
                                    <button
                                        type="button"
                                        className="btn btn-primary btn-sm"
                                        onClick={handleSaveRolePermissions}
                                        disabled={savingRole}
                                    >
                                        <MdSave /> {savingRole ? 'Saving...' : 'Save Permissions'}
                                    </button>
                                </div>
                            )}
                        </div>

                        {selectedRole === 'super_admin' && (
                            <div className="uac-notice-banner">
                                <MdInfo size={18} />
                                <span>Super Admin always retains full access to all modules, including User Management, User Access Control, Audit Logs, and Settings.</span>
                            </div>
                        )}

                        {selectedRole === 'admin' && (
                            <div className="uac-notice-banner warn">
                                <MdLock size={18} />
                                <span>Per policy, <strong>User Management</strong>, <strong>User Access Control</strong>, <strong>Audit Logs</strong>, and <strong>Settings</strong> are restricted to Super Admin only and cannot be assigned to Admin.</span>
                            </div>
                        )}

                        {Object.entries(groupedModules).map(([category, mods]) => (
                            <div key={category} className="uac-category-group">
                                <div className="uac-category-title">{category}</div>
                                <div className="uac-module-list">
                                    {mods.map(mod => {
                                        const perm = draftRolePerms[mod.key] || { enabled: false, view: false, create: false, edit: false, delete: false };
                                        const isLocked = selectedRole === 'super_admin' || mod.superAdminOnly;
                                        return (
                                            <div key={mod.key} className={`uac-module-row ${isLocked ? 'locked' : ''}`}>
                                                <div className="uac-module-info">
                                                    <button
                                                        type="button"
                                                        className={`uac-switch ${perm.enabled ? 'on' : ''}`}
                                                        onClick={() => handleToggleRoleModule(mod)}
                                                        disabled={isLocked}
                                                        aria-label={`Toggle ${mod.label}`}
                                                    >
                                                        <span className="uac-switch-knob" />
                                                    </button>
                                                    <div>
                                                        <div className="uac-module-title">
                                                            {mod.label}
                                                            {mod.superAdminOnly && (
                                                                <span className="uac-lock-badge">
                                                                    <MdLock size={11} /> Super Admin Only
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="uac-module-desc">{mod.description}</div>
                                                    </div>
                                                </div>

                                                <div className="uac-perm-checks">
                                                    {PERMISSION_ACTIONS.map(act => (
                                                        <label key={act.key} className="uac-check-label">
                                                            <input
                                                                type="checkbox"
                                                                checked={Boolean(perm[act.key])}
                                                                onChange={() => handleToggleRoleAction(mod, act.key)}
                                                                disabled={isLocked || !perm.enabled}
                                                            />
                                                            {act.label}
                                                        </label>
                                                    ))}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* ═══ MODAL 1: VIEW COMPLETE USER LOGIN DETAILS & PERMISSIONS ═══ */}
            {viewingUser && (
                <div className="modal-overlay" onClick={() => setViewingUser(null)}>
                    <div className="modal modal-lg" onClick={(e) => e.stopPropagation()} style={{ maxHeight: '90vh', overflow: 'auto' }}>
                        <div className="modal-header">
                            <h2>Complete User &amp; Login Details</h2>
                            <button className="modal-close" onClick={() => setViewingUser(null)}>
                                <MdClose />
                            </button>
                        </div>
                        <div className="modal-body">
                            <div className="uac-detail-card">
                                <h4>Login Credentials</h4>
                                <div className="uac-detail-grid">
                                    <div className="uac-detail-field">
                                        <label>Login Email</label>
                                        <div className="uac-cred-box">
                                            <span>{viewingUser.email || '—'}</span>
                                            {viewingUser.email && (
                                                <button type="button" className="uac-icon-btn" onClick={() => copyText(viewingUser.email, 'Email')}>
                                                    <MdContentCopy size={14} />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <div className="uac-detail-field">
                                        <label>Password</label>
                                        {viewingUser.password ? (
                                            <div className="uac-cred-box">
                                                <span>{viewShowPassword ? viewingUser.password : '••••••••'}</span>
                                                <button type="button" className="uac-icon-btn" onClick={() => setViewShowPassword(v => !v)}>
                                                    {viewShowPassword ? <MdVisibilityOff size={15} /> : <MdVisibility size={15} />}
                                                </button>
                                                <button type="button" className="uac-icon-btn" onClick={() => copyText(viewingUser.password, 'Password')}>
                                                    <MdContentCopy size={14} />
                                                </button>
                                            </div>
                                        ) : (
                                            <span className="badge badge-warning">Legacy Account — Password Reset Required</span>
                                        )}
                                    </div>
                                    <div className="uac-detail-field">
                                        <label>User UID</label>
                                        <div className="uac-cred-box">
                                            <span>{viewingUser.id}</span>
                                            <button type="button" className="uac-icon-btn" onClick={() => copyText(viewingUser.id, 'UID')}>
                                                <MdContentCopy size={14} />
                                            </button>
                                        </div>
                                    </div>
                                    <div className="uac-detail-field">
                                        <label>Last Login</label>
                                        <span>{formatDateTime(viewingUser.last_login_at)}</span>
                                    </div>
                                </div>
                            </div>

                            <div className="uac-detail-card">
                                <h4>Account &amp; Role Profile</h4>
                                <div className="uac-detail-grid">
                                    <div className="uac-detail-field">
                                        <label>Full Name</label>
                                        <span>{viewingUser.name || '—'}</span>
                                    </div>
                                    <div className="uac-detail-field">
                                        <label>Assigned Role</label>
                                        <select
                                            className="form-select"
                                            style={{ marginTop: 4 }}
                                            value={viewingUser.role || ''}
                                            onChange={(e) => handleQuickRoleChange(viewingUser, e.target.value)}
                                        >
                                            {allRoles.map(r => (
                                                <option key={r.value} value={r.value}>{r.label}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="uac-detail-field">
                                        <label>Phone</label>
                                        <span>{viewingUser.phone || '—'}</span>
                                    </div>
                                    <div className="uac-detail-field">
                                        <label>Status</label>
                                        <span>{(viewingUser.status || 'active') === 'active' ? 'Active' : 'Disabled'}</span>
                                    </div>
                                    {viewingUser.restaurant_name && (
                                        <div className="uac-detail-field">
                                            <label>Restaurant / Branch</label>
                                            <span>{viewingUser.restaurant_name} ({viewingUser.restaurant_id || '—'})</span>
                                        </div>
                                    )}
                                    <div className="uac-detail-field">
                                        <label>Created / Updated</label>
                                        <span>{formatDateTime(viewingUser.created_at)} / {formatDateTime(viewingUser.updated_at)}</span>
                                    </div>
                                    <div className="uac-detail-field">
                                        <label>Recipes &amp; Ingredients Visibility</label>
                                        {viewingUser.role === 'super_admin' ? (
                                            <span className="badge badge-neutral">Always Visible (Super Admin)</span>
                                        ) : (
                                            <button
                                                type="button"
                                                className={`btn btn-sm ${viewingUser.mask_recipes ? 'btn-warning' : 'btn-secondary'}`}
                                                style={{ marginTop: 4 }}
                                                onClick={() => handleQuickToggleMaskRecipes(viewingUser)}
                                                disabled={togglingMaskId === viewingUser.id}
                                            >
                                                <MdLock size={13} /> {viewingUser.mask_recipes ? 'Masked (ON) — Click to Unmask' : 'Visible (OFF) — Click to Mask'}
                                            </button>
                                        )}
                                    </div>
                                </div>
                            </div>

                            <div className="uac-detail-card" style={{ marginBottom: 0 }}>
                                <h4>
                                    Effective Assigned Modules ({viewingUser.use_custom_access ? 'Custom User Override' : 'Role Default'})
                                </h4>
                                <div className="uac-module-chips">
                                    {(() => {
                                        const eff = resolveEffectivePermissions(viewingUser, roleMatrix);
                                        const enabled = APP_MODULES.filter(m => eff[m.key]?.enabled);
                                        if (enabled.length === 0) {
                                            return <span style={{ fontSize: 'var(--text-sm)', color: 'var(--color-text-muted)' }}>No modules assigned.</span>;
                                        }
                                        return enabled.map(m => {
                                            const p = eff[m.key];
                                            const acts = PERMISSION_ACTIONS.filter(a => p[a.key]).map(a => a.label[0]).join('/');
                                            return (
                                                <span key={m.key} className="uac-module-chip">
                                                    {m.label}{acts ? ` (${acts})` : ''}
                                                </span>
                                            );
                                        });
                                    })()}
                                </div>
                            </div>
                        </div>
                        <div className="modal-footer">
                            <button
                                className="btn btn-secondary btn-md"
                                onClick={() => {
                                    const u = viewingUser;
                                    setViewingUser(null);
                                    openPasswordModal(u);
                                }}
                            >
                                <MdPassword /> Update Password
                            </button>
                            <button
                                className="btn btn-primary btn-md"
                                onClick={() => {
                                    const u = viewingUser;
                                    setViewingUser(null);
                                    openUserAccessModal(u);
                                }}
                            >
                                <MdTune /> Configure Modules
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* ═══ MODAL 2: UPDATE PASSWORD ═══ */}
            {passwordUser && (
                <div className="modal-overlay" onClick={() => setPasswordUser(null)}>
                    <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
                        <div className="modal-header">
                            <h2>Update Password</h2>
                            <button className="modal-close" onClick={() => setPasswordUser(null)}>
                                <MdClose />
                            </button>
                        </div>
                        <form onSubmit={handleUpdatePassword}>
                            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                                <p style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--color-text-secondary)' }}>
                                    Updating login credentials for <strong>{passwordUser.name}</strong> ({passwordUser.email})
                                </p>

                                <div className="form-group">
                                    <label className="form-label">Current Password</label>
                                    <input
                                        type="text"
                                        className="form-input"
                                        placeholder={passwordUser.password ? '' : 'Enter known current password'}
                                        value={currentPwdInput}
                                        onChange={(e) => setCurrentPwdInput(e.target.value)}
                                        disabled={updatingPwd}
                                    />
                                    {!passwordUser.password && (
                                        <span className="form-hint">
                                            Legacy user has no stored password. Enter their current password above, or click Send Reset Email below.
                                        </span>
                                    )}
                                </div>

                                <div className="form-group">
                                    <label className="form-label">New Password *</label>
                                    <input
                                        type="text"
                                        className="form-input"
                                        placeholder="Min 6 characters"
                                        value={newPwdInput}
                                        onChange={(e) => setNewPwdInput(e.target.value)}
                                        minLength={6}
                                        required
                                        disabled={updatingPwd}
                                    />
                                </div>
                            </div>
                            <div className="modal-footer" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                                <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    onClick={handleSendResetEmail}
                                    disabled={updatingPwd}
                                >
                                    Send Reset Email
                                </button>
                                <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                    <button type="button" className="btn btn-secondary btn-md" onClick={() => setPasswordUser(null)} disabled={updatingPwd}>
                                        Cancel
                                    </button>
                                    <button type="submit" className="btn btn-primary btn-md" disabled={updatingPwd}>
                                        {updatingPwd ? 'Updating...' : 'Update Password'}
                                    </button>
                                </div>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {/* ═══ MODAL 3: PER-USER MODULE & PERMISSION ASSIGNMENT ═══ */}
            {accessUser && (
                <div className="modal-overlay" onClick={() => setAccessUser(null)}>
                    <div className="modal modal-lg" onClick={(e) => e.stopPropagation()} style={{ maxHeight: '90vh', overflow: 'auto' }}>
                        <div className="modal-header">
                            <h2>Assign Modules — {accessUser.name}</h2>
                            <button className="modal-close" onClick={() => setAccessUser(null)}>
                                <MdClose />
                            </button>
                        </div>
                        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                            <div className="uac-module-row">
                                <div>
                                    <div className="uac-module-title">Access Mode</div>
                                    <div className="uac-module-desc">
                                        Role: <strong>{getRoleLabel(accessUser.role)}</strong> — Choose whether this user inherits role permissions or uses custom per-user modules.
                                    </div>
                                </div>
                                <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                                    <button
                                        type="button"
                                        className={`btn btn-sm ${!useCustomAccess ? 'btn-primary' : 'btn-secondary'}`}
                                        onClick={() => {
                                            setUseCustomAccess(false);
                                            setDraftUserPerms(normalizeRolePermissions(accessUser.role, roleMatrix[accessUser.role] || {}));
                                        }}
                                        disabled={accessUser.role === 'super_admin'}
                                    >
                                        Use Role Default
                                    </button>
                                    <button
                                        type="button"
                                        className={`btn btn-sm ${useCustomAccess ? 'btn-primary' : 'btn-secondary'}`}
                                        onClick={() => setUseCustomAccess(true)}
                                        disabled={accessUser.role === 'super_admin'}
                                    >
                                        Custom User Modules
                                    </button>
                                </div>
                            </div>

                            {accessUser.role !== 'super_admin' && (
                                <div className="uac-module-row" style={{ borderColor: 'rgba(245, 158, 11, 0.35)', background: 'rgba(245, 158, 11, 0.05)' }}>
                                    <div className="uac-module-info">
                                        <button
                                            type="button"
                                            className={`uac-switch ${draftMaskRecipes ? 'on' : ''}`}
                                            onClick={() => setDraftMaskRecipes(v => !v)}
                                            aria-label="Toggle Hide Recipes and Ingredients"
                                        >
                                            <span className="uac-switch-knob" />
                                        </button>
                                        <div>
                                            <div className="uac-module-title">
                                                Hide / Mask Recipes &amp; Ingredients
                                            </div>
                                            <div className="uac-module-desc">
                                                When ON, all recipes &amp; ingredients across Inventory, Item Master, Production, Invoices &amp; Menus are blurred &amp; masked for this user.
                                            </div>
                                        </div>
                                    </div>
                                    <span className={`badge ${draftMaskRecipes ? 'badge-warning' : 'badge-neutral'}`}>
                                        {draftMaskRecipes ? 'MASKED (ON)' : 'Visible (OFF)'}
                                    </span>
                                </div>
                            )}

                            {accessUser.role === 'super_admin' && (
                                <div className="uac-notice-banner">
                                    <MdInfo size={18} />
                                    <span>Super Admin accounts always have access to all modules.</span>
                                </div>
                            )}

                            {Object.entries(groupedModules).map(([category, mods]) => (
                                <div key={category} className="uac-category-group">
                                    <div className="uac-category-title">{category}</div>
                                    <div className="uac-module-list">
                                        {mods.map(mod => {
                                            const perm = draftUserPerms[mod.key] || { enabled: false, view: false, create: false, edit: false, delete: false };
                                            const isLocked = accessUser.role === 'super_admin' || mod.superAdminOnly;
                                            return (
                                                <div key={mod.key} className={`uac-module-row ${isLocked ? 'locked' : ''}`}>
                                                    <div className="uac-module-info">
                                                        <button
                                                            type="button"
                                                            className={`uac-switch ${perm.enabled ? 'on' : ''}`}
                                                            onClick={() => handleToggleUserModule(mod)}
                                                            disabled={isLocked}
                                                        >
                                                            <span className="uac-switch-knob" />
                                                        </button>
                                                        <div>
                                                            <div className="uac-module-title">
                                                                {mod.label}
                                                                {mod.superAdminOnly && (
                                                                    <span className="uac-lock-badge">
                                                                        <MdLock size={11} /> Super Admin Only
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <div className="uac-module-desc">{mod.description}</div>
                                                        </div>
                                                    </div>

                                                    <div className="uac-perm-checks">
                                                        {PERMISSION_ACTIONS.map(act => (
                                                            <label key={act.key} className="uac-check-label">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={Boolean(perm[act.key])}
                                                                    onChange={() => handleToggleUserAction(mod, act.key)}
                                                                    disabled={isLocked || !perm.enabled}
                                                                />
                                                                {act.label}
                                                            </label>
                                                        ))}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary btn-md" onClick={() => setAccessUser(null)} disabled={savingUserAccess}>
                                Cancel
                            </button>
                            {accessUser.role !== 'super_admin' && (
                                <button className="btn btn-primary btn-md" onClick={handleSaveUserAccess} disabled={savingUserAccess}>
                                    <MdSave /> {savingUserAccess ? 'Saving...' : 'Save User Access'}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {/* Create User Modal */}
            {showCreateModal && (
                <UserFormModal
                    mode="create"
                    onSubmit={handleCreateUser}
                    onClose={() => setShowCreateModal(false)}
                />
            )}

            {/* Edit User Modal */}
            {editingUser && (
                <UserFormModal
                    mode="edit"
                    user={editingUser}
                    onSubmit={handleUpdateUser}
                    onClose={() => setEditingUser(null)}
                />
            )}

            {/* Delete Confirmation Modal */}
            {deleteConfirm && (
                <div className="modal-overlay" onClick={() => setDeleteConfirm(null)}>
                    <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
                        <div className="modal-header">
                            <h2>Delete User</h2>
                            <button className="modal-close" onClick={() => setDeleteConfirm(null)}>
                                <MdClose />
                            </button>
                        </div>
                        <div className="modal-body">
                            <p style={{ color: 'var(--color-text-secondary)', marginBottom: 'var(--space-4)' }}>
                                Are you sure you want to delete <strong style={{ color: 'var(--color-text-primary)' }}>{deleteConfirm.name}</strong>?
                            </p>
                            <div style={{
                                padding: 'var(--space-3) var(--space-4)',
                                background: 'var(--color-danger-bg)',
                                borderRadius: 'var(--radius-md)',
                                border: '1px solid rgba(248, 113, 113, 0.2)',
                                fontSize: 'var(--text-sm)',
                                color: 'var(--color-danger)',
                            }}>
                                ⚠ This action cannot be undone. The user&apos;s Firestore profile will be permanently deleted.
                            </div>
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary btn-md" onClick={() => setDeleteConfirm(null)}>
                                Cancel
                            </button>
                            <button className="btn btn-danger btn-md" onClick={handleDeleteUser}>
                                <MdDelete /> Delete User
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default UserAccessControl;
