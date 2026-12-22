import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Pagination from '../../components/common/Pagination';
import { getAuditLogs } from '../../services/auditService';
import { getItems } from '../../services/inventoryService';
import {
    MdFactCheck,
    MdSearch,
    MdRefresh,
    MdDownload,
    MdVisibility,
    MdArrowForward,
    MdClose,
    MdClear,
} from 'react-icons/md';
import toast from 'react-hot-toast';
import './AuditLogs.css';

const MODULE_LABELS = {
    orders: 'Orders',
    purchase: 'Purchase & Petty Cash',
    production: 'Production',
    butchering: 'Butchering',
    inventory: 'Inventory',
    deliveries: 'Deliveries',
    restaurant_operations: 'Restaurant & Transfers',
    restaurant_menu: 'Menu Management',
    restaurant_epos: 'EPOS Mapping',
    epos: 'EPOS Integration',
    invoices: 'Invoices',
    waste: 'Waste Management',
    notifications: 'Notifications',
    users: 'User Management',
    access_control: 'Access Control',
    settings: 'Settings',
    auth: 'Authentication',
    profile: 'Profile',
};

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
        second: '2-digit',
    });
};

const formatStatusLabel = (status) => {
    if (!status) return '';
    return String(status).replace(/_/g, ' ');
};

const getInitials = (name) => {
    if (!name) return 'S';
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
};

const AuditLogs = () => {
    const [logs, setLogs] = useState([]);
    const [loading, setLoading] = useState(true);
    const [searchQuery, setSearchQuery] = useState('');
    const [moduleFilter, setModuleFilter] = useState('all');
    const [typeFilter, setTypeFilter] = useState('all');
    const [actorFilter, setActorFilter] = useState('all');
    const [roleFilter, setRoleFilter] = useState('all');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [selectedLog, setSelectedLog] = useState(null);
    const [currentPage, setCurrentPage] = useState(1);
    const [itemsPerPage, setItemsPerPage] = useState(15);

    const fetchLogs = useCallback(async () => {
        setLoading(true);
        try {
            const [data, items] = await Promise.all([
                getAuditLogs(1000),
                getItems().catch(() => []),
            ]);
            const itemNameById = {};
            (items || []).forEach(it => {
                if (it?.id && it?.name) itemNameById[it.id] = it.name;
            });

            // Resolve legacy inventory_item audit entries that stored raw document ID as entity_label
            const enriched = (data || []).map(log => {
                if (
                    log.entity_type === 'inventory_item' &&
                    log.entity_id &&
                    (!log.entity_label || log.entity_label === log.entity_id) &&
                    itemNameById[log.entity_id]
                ) {
                    return { ...log, entity_label: itemNameById[log.entity_id] };
                }
                return log;
            });
            setLogs(enriched);
        } catch (err) {
            console.error('Error loading audit logs:', err);
            toast.error('Failed to load audit logs');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchLogs();
    }, [fetchLogs]);

    const distinctActors = useMemo(() => {
        const map = new Map();
        logs.forEach(l => {
            const key = l.actor_id || l.actor_email || l.actor_name;
            if (key && !map.has(key)) {
                map.set(key, {
                    key,
                    name: l.actor_name || l.actor_email || 'System',
                    role: l.actor_role_label || l.actor_role || '',
                });
            }
        });
        return Array.from(map.values());
    }, [logs]);

    const distinctRoles = useMemo(() => {
        const map = new Map();
        logs.forEach(l => {
            if (l.actor_role && !map.has(l.actor_role)) {
                map.set(l.actor_role, l.actor_role_label || l.actor_role);
            }
        });
        return Array.from(map.entries()).map(([value, label]) => ({ value, label }));
    }, [logs]);

    const filteredLogs = useMemo(() => {
        let result = [...logs];

        if (searchQuery.trim()) {
            const q = searchQuery.toLowerCase();
            result = result.filter(l =>
                l.actor_name?.toLowerCase().includes(q) ||
                l.actor_email?.toLowerCase().includes(q) ||
                l.actor_role_label?.toLowerCase().includes(q) ||
                l.entity_label?.toLowerCase().includes(q) ||
                l.entity_id?.toLowerCase().includes(q) ||
                l.old_status?.toLowerCase().includes(q) ||
                l.new_status?.toLowerCase().includes(q) ||
                l.details?.toLowerCase().includes(q) ||
                l.action?.toLowerCase().includes(q)
            );
        }

        if (moduleFilter !== 'all') {
            result = result.filter(l => l.module === moduleFilter);
        }

        if (typeFilter === 'status_changes') {
            result = result.filter(l => l.status_changed);
        } else if (typeFilter === 'security') {
            result = result.filter(l => ['access_control', 'user_management', 'security', 'settings', 'auth'].includes(l.category));
        } else if (typeFilter === 'auth') {
            result = result.filter(l => l.category === 'auth');
        }

        if (actorFilter !== 'all') {
            result = result.filter(l => (l.actor_id || l.actor_email || l.actor_name) === actorFilter);
        }

        if (roleFilter !== 'all') {
            result = result.filter(l => l.actor_role === roleFilter);
        }

        if (dateFrom) {
            const from = new Date(dateFrom);
            from.setHours(0, 0, 0, 0);
            result = result.filter(l => l.created_at && l.created_at >= from);
        }

        if (dateTo) {
            const to = new Date(dateTo);
            to.setHours(23, 59, 59, 999);
            result = result.filter(l => l.created_at && l.created_at <= to);
        }

        return result;
    }, [logs, searchQuery, moduleFilter, typeFilter, actorFilter, roleFilter, dateFrom, dateTo]);

    useEffect(() => {
        setCurrentPage(1);
    }, [searchQuery, moduleFilter, typeFilter, actorFilter, roleFilter, dateFrom, dateTo]);

    const paginatedLogs = filteredLogs.slice(
        (currentPage - 1) * itemsPerPage,
        currentPage * itemsPerPage
    );

    const todayCount = useMemo(() => {
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        return logs.filter(l => l.created_at && l.created_at >= startOfToday).length;
    }, [logs]);

    const statusChangeCount = useMemo(
        () => logs.filter(l => l.status_changed).length,
        [logs]
    );

    const securityCount = useMemo(
        () => logs.filter(l => ['access_control', 'user_management', 'security', 'settings'].includes(l.category)).length,
        [logs]
    );

    const clearFilters = () => {
        setSearchQuery('');
        setModuleFilter('all');
        setTypeFilter('all');
        setActorFilter('all');
        setRoleFilter('all');
        setDateFrom('');
        setDateTo('');
    };

    const handleExportCsv = () => {
        if (filteredLogs.length === 0) {
            toast.error('No audit logs to export');
            return;
        }
        const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const headers = ['Timestamp', 'Changed By', 'Email', 'Role', 'Module', 'Action', 'Entity', 'Old Status', 'New Status', 'Details'];
        const rows = filteredLogs.map(l => [
            formatDateTime(l.created_at),
            l.actor_name || 'System',
            l.actor_email || '',
            l.actor_role_label || l.actor_role || '',
            MODULE_LABELS[l.module] || l.module || '',
            l.action || '',
            l.entity_label || l.entity_id || '',
            l.old_status || '',
            l.new_status || '',
            l.details || '',
        ].map(esc).join(','));

        const csv = [headers.join(','), ...rows].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `watan-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`;
        link.click();
        URL.revokeObjectURL(url);
        toast.success(`Exported ${filteredLogs.length} audit entries`);
    };

    const isNegativeStatus = (status) => ['cancelled', 'rejected', 'void', 'disabled', 'deleted'].includes(String(status || '').toLowerCase());

    return (
        <div className="audit-logs-page">
            <div className="page-header">
                <div>
                    <h2 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <MdFactCheck style={{ color: 'var(--color-primary)' }} /> Audit Logs
                    </h2>
                    <p className="page-subtitle">
                        Complete activity trail showing who changed statuses, modified permissions, or updated records
                    </p>
                </div>
                <div className="audit-header-actions">
                    <button className="btn btn-secondary btn-md" onClick={handleExportCsv}>
                        <MdDownload /> Export CSV
                    </button>
                    <button className="btn-refresh" onClick={fetchLogs} title="Refresh">
                        <MdRefresh />
                    </button>
                </div>
            </div>

            {/* Stats */}
            <div className="audit-stats-grid">
                <div className="audit-stat-card">
                    <span className="audit-stat-value">{logs.length}</span>
                    <span className="audit-stat-label">Loaded Events</span>
                </div>
                <div className="audit-stat-card">
                    <span className="audit-stat-value" style={{ color: 'var(--color-primary)' }}>{statusChangeCount}</span>
                    <span className="audit-stat-label">Status Changes</span>
                </div>
                <div className="audit-stat-card">
                    <span className="audit-stat-value" style={{ color: 'var(--color-info)' }}>{securityCount}</span>
                    <span className="audit-stat-label">User &amp; Access Events</span>
                </div>
                <div className="audit-stat-card">
                    <span className="audit-stat-value" style={{ color: 'var(--color-success)' }}>{todayCount}</span>
                    <span className="audit-stat-label">Today&apos;s Activity</span>
                </div>
            </div>

            {/* Filters */}
            <div className="audit-filters-card">
                <div className="audit-filters-row">
                    <div className="audit-search-box">
                        <MdSearch className="filter-icon" />
                        <input
                            type="text"
                            className="form-input"
                            placeholder="Search by user, order/PO/invoice, status, or details..."
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                        />
                    </div>

                    <select
                        className="form-select audit-filter-select"
                        value={moduleFilter}
                        onChange={(e) => setModuleFilter(e.target.value)}
                    >
                        <option value="all">All Modules</option>
                        {Object.entries(MODULE_LABELS).map(([k, label]) => (
                            <option key={k} value={k}>{label}</option>
                        ))}
                    </select>

                    <select
                        className="form-select audit-filter-select"
                        value={typeFilter}
                        onChange={(e) => setTypeFilter(e.target.value)}
                    >
                        <option value="all">All Event Types</option>
                        <option value="status_changes">Status Changes Only</option>
                        <option value="security">Access, Users &amp; Settings</option>
                        <option value="auth">Sign-Ins / Sign-Outs</option>
                    </select>

                    <select
                        className="form-select audit-filter-select"
                        value={actorFilter}
                        onChange={(e) => setActorFilter(e.target.value)}
                    >
                        <option value="all">Changed By: All Users</option>
                        {distinctActors.map(a => (
                            <option key={a.key} value={a.key}>
                                {a.name}{a.role ? ` (${a.role})` : ''}
                            </option>
                        ))}
                    </select>

                    <select
                        className="form-select audit-filter-select"
                        value={roleFilter}
                        onChange={(e) => setRoleFilter(e.target.value)}
                    >
                        <option value="all">Role: All Roles</option>
                        {distinctRoles.map(r => (
                            <option key={r.value} value={r.value}>{r.label}</option>
                        ))}
                    </select>
                </div>

                <div className="audit-filters-row audit-filters-secondary">
                    <div className="audit-date-range">
                        <label className="audit-date-field">
                            <span>From</span>
                            <input
                                type="date"
                                className="form-input audit-date-input"
                                value={dateFrom}
                                onChange={(e) => setDateFrom(e.target.value)}
                                title="From date"
                            />
                        </label>
                        <label className="audit-date-field">
                            <span>To</span>
                            <input
                                type="date"
                                className="form-input audit-date-input"
                                value={dateTo}
                                onChange={(e) => setDateTo(e.target.value)}
                                title="To date"
                            />
                        </label>
                    </div>

                    <div className="audit-filter-meta">
                        <span className="audit-result-count">
                            Showing <strong>{filteredLogs.length}</strong> of {logs.length} events
                        </span>
                        {(searchQuery || moduleFilter !== 'all' || typeFilter !== 'all' || actorFilter !== 'all' || roleFilter !== 'all' || dateFrom || dateTo) && (
                            <button className="btn btn-ghost btn-sm" onClick={clearFilters}>
                                <MdClear /> Clear Filters
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* Table */}
            <div className="card">
                <div className="data-table-wrapper audit-table-wrapper">
                    <table className="data-table audit-table">
                        <thead>
                            <tr>
                                <th className="col-time">Date &amp; Time</th>
                                <th className="col-actor">Changed By</th>
                                <th className="col-module">Module</th>
                                <th className="col-entity">Record / Entity</th>
                                <th className="col-status">Status Change</th>
                                <th className="col-details">Details</th>
                                <th className="col-view">View</th>
                            </tr>
                        </thead>
                        <tbody>
                            {loading ? (
                                Array.from({ length: 6 }).map((_, idx) => (
                                    <tr key={idx}>
                                        <td><div className="skeleton skeleton-text" style={{ width: 130 }} /></td>
                                        <td><div className="skeleton skeleton-text" style={{ width: 170 }} /></td>
                                        <td><div className="skeleton skeleton-text" style={{ width: 90 }} /></td>
                                        <td><div className="skeleton skeleton-text" style={{ width: 130 }} /></td>
                                        <td><div className="skeleton skeleton-text" style={{ width: 150 }} /></td>
                                        <td><div className="skeleton skeleton-text" style={{ width: 200 }} /></td>
                                        <td></td>
                                    </tr>
                                ))
                            ) : filteredLogs.length === 0 ? (
                                <tr>
                                    <td colSpan="7">
                                        <div className="empty-state" style={{ padding: 'var(--space-8)' }}>
                                            <div className="empty-state-icon">📜</div>
                                            <div className="empty-state-title">No audit logs found</div>
                                            <div className="empty-state-description">
                                                Status changes, user updates, permission changes, and logins will appear here automatically.
                                            </div>
                                        </div>
                                    </td>
                                </tr>
                            ) : (
                                paginatedLogs.map(log => (
                                    <tr key={log.id}>
                                        <td className="audit-time-cell">
                                            {formatDateTime(log.created_at)}
                                        </td>
                                        <td>
                                            <div className="audit-actor-cell">
                                                <div className="audit-actor-avatar">{getInitials(log.actor_name)}</div>
                                                <div className="audit-actor-meta">
                                                    <span className="audit-actor-name" title={log.actor_name || 'System'}>
                                                        {log.actor_name || 'System'}
                                                    </span>
                                                    <span className="audit-actor-sub">
                                                        {log.actor_role_label && (
                                                            <span className="audit-role-pill">{log.actor_role_label}</span>
                                                        )}
                                                        {log.actor_email && (
                                                            <span className="audit-actor-email" title={log.actor_email}>{log.actor_email}</span>
                                                        )}
                                                    </span>
                                                </div>
                                            </div>
                                        </td>
                                        <td>
                                            <span className="badge badge-primary">
                                                {MODULE_LABELS[log.module] || log.module || 'System'}
                                            </span>
                                        </td>
                                        <td>
                                            <div className="audit-entity-label" title={log.entity_label || log.entity_id || '—'}>
                                                {log.entity_label || log.entity_id || '—'}
                                            </div>
                                            {log.entity_type && (
                                                <div className="audit-entity-type">
                                                    {log.entity_type.replace(/_/g, ' ')}
                                                </div>
                                            )}
                                        </td>
                                        <td>
                                            {log.status_changed ? (
                                                <div className="audit-status-flow">
                                                    {log.old_status && (
                                                        <>
                                                            <span className="audit-status-pill old">
                                                                {formatStatusLabel(log.old_status)}
                                                            </span>
                                                            <MdArrowForward size={13} style={{ color: 'var(--color-text-muted)', flexShrink: 0 }} />
                                                        </>
                                                    )}
                                                    {log.new_status && (
                                                        <span className={`audit-status-pill ${isNegativeStatus(log.new_status) ? 'danger' : 'new'}`}>
                                                            {formatStatusLabel(log.new_status)}
                                                        </span>
                                                    )}
                                                </div>
                                            ) : (
                                                <span className="audit-action-text">
                                                    {formatStatusLabel(log.action)}
                                                </span>
                                            )}
                                        </td>
                                        <td className="audit-details-cell" title={log.details || ''}>
                                            {log.details || '—'}
                                        </td>
                                        <td className="audit-view-cell">
                                            <button
                                                className="btn btn-ghost btn-sm audit-view-btn"
                                                onClick={() => setSelectedLog(log)}
                                                title="View full audit details"
                                            >
                                                <MdVisibility />
                                            </button>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {!loading && filteredLogs.length > 0 && (
                <Pagination
                    currentPage={currentPage}
                    totalItems={filteredLogs.length}
                    itemsPerPage={itemsPerPage}
                    onPageChange={setCurrentPage}
                    onItemsPerPageChange={setItemsPerPage}
                />
            )}

            {/* Detail Modal */}
            {selectedLog && (
                <div className="modal-overlay" onClick={() => setSelectedLog(null)}>
                    <div className="modal modal-md" onClick={(e) => e.stopPropagation()}>
                        <div className="modal-header">
                            <h2>Audit Event Details</h2>
                            <button className="modal-close" onClick={() => setSelectedLog(null)}>
                                <MdClose />
                            </button>
                        </div>
                        <div className="modal-body">
                            <div className="audit-detail-grid">
                                <div className="audit-detail-item">
                                    <label>Timestamp</label>
                                    <span>{formatDateTime(selectedLog.created_at)}</span>
                                </div>
                                <div className="audit-detail-item">
                                    <label>Changed By</label>
                                    <span>
                                        {selectedLog.actor_name || 'System'} ({selectedLog.actor_role_label || selectedLog.actor_role || 'system'})
                                    </span>
                                </div>
                                <div className="audit-detail-item">
                                    <label>Actor Email / ID</label>
                                    <span>{selectedLog.actor_email || '—'} ({selectedLog.actor_id || '—'})</span>
                                </div>
                                <div className="audit-detail-item">
                                    <label>Module &amp; Action</label>
                                    <span>{MODULE_LABELS[selectedLog.module] || selectedLog.module} · {selectedLog.action}</span>
                                </div>
                                <div className="audit-detail-item">
                                    <label>Entity</label>
                                    <span>{selectedLog.entity_label || selectedLog.entity_id || '—'}</span>
                                </div>
                                <div className="audit-detail-item">
                                    <label>Status Transition</label>
                                    <span>
                                        {selectedLog.status_changed
                                            ? `${selectedLog.old_status ? formatStatusLabel(selectedLog.old_status) + ' → ' : ''}${formatStatusLabel(selectedLog.new_status)}`
                                            : 'No status transition'}
                                    </span>
                                </div>
                            </div>

                            <div className="audit-detail-item" style={{ marginBottom: 'var(--space-4)' }}>
                                <label>Details</label>
                                <span>{selectedLog.details || '—'}</span>
                            </div>

                            {selectedLog.metadata && (
                                <div>
                                    <label style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', textTransform: 'uppercase', marginBottom: 6 }}>
                                        Metadata
                                    </label>
                                    <pre className="audit-json-box">
                                        {JSON.stringify(selectedLog.metadata, null, 2)}
                                    </pre>
                                </div>
                            )}
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary btn-md" onClick={() => setSelectedLog(null)}>
                                Close
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AuditLogs;
