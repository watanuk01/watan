import React, { useState, useEffect, useCallback } from 'react';
import {
    BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
    ResponsiveContainer, LineChart, Line, PieChart, Pie, Cell, Legend,
} from 'recharts';
import {
    MdInsights, MdRefresh, MdDownload, MdAdd, MdDelete, MdClose,
    MdStore, MdTrendingUp, MdTrendingDown, MdShoppingCart,
    MdInventory2, MdLocalShipping, MdWarning, MdAccessTime,
    MdSyncProblem, MdAccountBalance, MdBarChart, MdDashboard,
    MdInfoOutline, MdAttachMoney, MdEmail, MdSend,
} from 'react-icons/md';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { useAuth } from '../../contexts/AuthContext';
import {
    ANALYTICS_DATE_PRESETS,
    EXPENSE_CATEGORIES,
    fetchAnalyticsRestaurants,
    fetchRestaurantAnalyticsData,
    addRestaurantExpense,
    deleteRestaurantExpense,
} from '../../services/restaurantAnalyticsService';
import { getEmailReportRecipients } from '../../services/settingsService';
import { buildRestaurantAnalyticsEmailHtml } from '../../utils/restaurantAnalyticsEmail';
import { connectWatanStaff, disconnectWatanStaff } from '../../services/watanstaffService';
import toast from 'react-hot-toast';
import './RestaurantAnalytics.css';

const TABS = [
    { id: 'overview', label: 'Overview', icon: MdDashboard },
    { id: 'profitability', label: 'Profitability', icon: MdTrendingUp },
    { id: 'financials', label: 'Financials & P&L', icon: MdAccountBalance },
];

const LINE_COLORS = ['#14b8a6', '#c9a96e', '#3b82f6', '#f59e0b', '#8b5cf6', '#ec4899', '#22c55e', '#f97316'];
const GRID_COLOR = 'rgba(255,255,255,0.08)';
const TEXT_COLOR = '#9ca3af';
const TOOLTIP_STYLE = {
    background: '#181826',
    border: '1px solid rgba(255,255,255,0.14)',
    borderRadius: 8,
    color: '#f1f5f9',
    fontSize: 12,
};

const fmtGbp = (val, decimals = 2) => {
    const n = Number(val) || 0;
    const sign = n < 0 ? '-' : '';
    return `${sign}£${Math.abs(n).toLocaleString('en-GB', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
    })}`;
};

const fmtShortGbp = (v) => (Math.abs(v) >= 1000 ? `£${(v / 1000).toFixed(1)}k` : `£${v}`);

const fmtDateWindow = (from, to) => {
    if (!from || !to) return '';
    const f = new Date(from).toLocaleDateString('en-GB', {
        timeZone: 'Europe/London', day: '2-digit', month: 'short', year: 'numeric',
    });
    const t = new Date(to).toLocaleDateString('en-GB', {
        timeZone: 'Europe/London', day: '2-digit', month: 'short', year: 'numeric',
    });
    return `${f} – ${t} · Europe/London`;
};

const DeltaText = ({ value, suffix = '% vs prev period', invertColor = false, prefix = '' }) => {
    if (value == null || Number.isNaN(value)) {
        return <span style={{ color: 'var(--color-text-muted)' }}>No prev-period baseline</span>;
    }
    const positive = value > 0;
    const isGood = invertColor ? value <= 0 : value >= 0;
    return (
        <span style={{ color: isGood ? '#4ade80' : '#f87171', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            {positive ? '↗' : value < 0 ? '↘' : '→'} {positive ? '+' : ''}{prefix}{value}{suffix}
        </span>
    );
};

const RestaurantAnalytics = () => {
    const { currentUser } = useAuth();

    const [activeTab, setActiveTab] = useState('overview');
    const [restaurants, setRestaurants] = useState([]);
    const [selectedRestaurant, setSelectedRestaurant] = useState('all');
    const [datePreset, setDatePreset] = useState('this_week');
    const [customFrom, setCustomFrom] = useState('');
    const [customTo, setCustomTo] = useState('');

    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);

    // Drill-down modals
    const [expenseModalCat, setExpenseModalCat] = useState(null); // null | 'payroll' | 'utilities' | 'other' | 'all'
    const [batchModalOpen, setBatchModalOpen] = useState(false);
    const [unmappedModalOpen, setUnmappedModalOpen] = useState(false);
    const [wasteModalOpen, setWasteModalOpen] = useState(false);

    // Send Email modal state
    const [emailModalOpen, setEmailModalOpen] = useState(false);
    const [savedRecipients, setSavedRecipients] = useState([]);
    const [selectedRecipientEmails, setSelectedRecipientEmails] = useState([]);
    const [extraEmail, setExtraEmail] = useState('');
    const [emailSections, setEmailSections] = useState({ overview: true, profitability: true, financials: true });
    const [sendingEmail, setSendingEmail] = useState(false);

    // New expense form state inside Expense Modal
    const [expForm, setExpForm] = useState({
        restaurant_id: '',
        category: 'payroll',
        sub_category: 'Wages',
        amount: '',
        expense_date: new Date().toISOString().slice(0, 10),
        description: '',
    });
    const [savingExpense, setSavingExpense] = useState(false);

    // WatanStaff connect form state
    const [wsEmail, setWsEmail] = useState('');
    const [wsPassword, setWsPassword] = useState('');
    const [wsConnecting, setWsConnecting] = useState(false);
    const [wsError, setWsError] = useState('');
    const [wsFieldsUnlocked, setWsFieldsUnlocked] = useState(false);

    // Load restaurant directory once
    useEffect(() => {
        fetchAnalyticsRestaurants()
            .then(list => {
                setRestaurants(list);
                if (list.length > 0) {
                    setExpForm(prev => ({ ...prev, restaurant_id: prev.restaurant_id || list[0].id }));
                }
            })
            .catch(err => console.error('Failed to load restaurants:', err));
    }, []);

    const loadAnalytics = useCallback(async () => {
        if (datePreset === 'custom' && (!customFrom || !customTo)) return;
        setLoading(true);
        try {
            const res = await fetchRestaurantAnalyticsData({
                restaurantId: selectedRestaurant,
                presetId: datePreset,
                customFrom,
                customTo,
                restaurantsList: restaurants.length > 0 ? restaurants : null,
            });
            setData(res);
        } catch (err) {
            console.error('Restaurant analytics error:', err);
            toast.error('Failed to load restaurant analytics');
        } finally {
            setLoading(false);
        }
    }, [selectedRestaurant, datePreset, customFrom, customTo, restaurants]);

    useEffect(() => {
        loadAnalytics();
    }, [loadAnalytics]);

    const openExpenseModal = (catKey = 'payroll') => {
        const effectiveCat = catKey === 'all' ? 'payroll' : catKey;
        const catDef = EXPENSE_CATEGORIES.find(c => c.key === effectiveCat) || EXPENSE_CATEGORIES[0];
        setExpForm(prev => ({
            ...prev,
            restaurant_id: selectedRestaurant !== 'all' ? selectedRestaurant : (prev.restaurant_id || restaurants[0]?.id || ''),
            category: effectiveCat,
            sub_category: catDef.subcategories[0],
        }));
        setWsError('');
        setWsFieldsUnlocked(false);
        setExpenseModalCat(catKey);
    };

    const handleAddExpense = async (e) => {
        e.preventDefault();
        if (!expForm.restaurant_id) { toast.error('Select a restaurant'); return; }
        const amt = Number(expForm.amount);
        if (!amt || amt <= 0) { toast.error('Enter a valid amount > 0'); return; }

        setSavingExpense(true);
        try {
            const restObj = restaurants.find(r => r.id === expForm.restaurant_id);
            await addRestaurantExpense({
                restaurant_id: expForm.restaurant_id,
                restaurant_name: restObj?.name || '',
                category: expForm.category,
                sub_category: expForm.sub_category,
                amount: amt,
                expense_date: expForm.expense_date,
                description: expForm.description,
                created_by: currentUser?.uid || '',
            });
            toast.success('Expense recorded');
            setExpForm(prev => ({ ...prev, amount: '', description: '' }));
            loadAnalytics();
        } catch (err) {
            toast.error(err.message || 'Failed to save expense');
        } finally {
            setSavingExpense(false);
        }
    };

    const handleDeleteExpense = async (id) => {
        try {
            await deleteRestaurantExpense(id);
            toast.success('Expense deleted');
            loadAnalytics();
        } catch (err) {
            toast.error('Failed to delete expense');
        }
    };

    const handleConnectWatanStaff = async (e) => {
        e.preventDefault();
        setWsError('');
        if (!wsEmail.trim() || !wsPassword) {
            const msg = 'Enter your WatanStaff Admin email and password';
            setWsError(msg);
            toast.error(msg);
            return;
        }
        setWsConnecting(true);
        try {
            await connectWatanStaff(wsEmail, wsPassword);
            setWsPassword('');
            setWsError('');
            toast.success('WatanStaff payroll connected');
            loadAnalytics();
        } catch (err) {
            const msg = err.message || 'WatanStaff login failed';
            setWsError(msg);
            toast.error(msg);
        } finally {
            setWsConnecting(false);
        }
    };

    const handleDisconnectWatanStaff = async () => {
        await disconnectWatanStaff();
        setWsError('');
        setWsFieldsUnlocked(false);
        toast.success('Disconnected WatanStaff');
        loadAnalytics();
    };

    const handleOpenEmailModal = async () => {
        setEmailModalOpen(true);
        try {
            const list = await getEmailReportRecipients();
            setSavedRecipients(list);
            setSelectedRecipientEmails(list.filter(r => r.enabled).map(r => r.email));
        } catch (err) {
            console.error('Failed to load recipients:', err);
        }
    };

    const toggleRecipientSelection = (email) => {
        setSelectedRecipientEmails(prev =>
            prev.includes(email) ? prev.filter(e => e !== email) : [...prev, email]
        );
    };

    const handleSendReportEmail = async (e) => {
        e.preventDefault();
        if (!data) return;

        const targets = new Set(selectedRecipientEmails);
        if (extraEmail.trim()) {
            extraEmail.split(',').map(x => x.trim()).filter(Boolean).forEach(x => targets.add(x));
        }
        const toList = [...targets];
        if (toList.length === 0) {
            toast.error('Select at least one recipient (or enter an email address)');
            return;
        }
        if (!emailSections.overview && !emailSections.profitability && !emailSections.financials) {
            toast.error('Select at least one report section to include');
            return;
        }

        setSendingEmail(true);
        try {
            const dateRangeStr = fmtDateWindow(data.meta.from, data.meta.to);
            const reportHtml = buildRestaurantAnalyticsEmailHtml({
                data,
                dateRangeText: dateRangeStr,
                includeOverview: emailSections.overview,
                includeProfitability: emailSections.profitability,
                includeFinancials: emailSections.financials,
            });
            const functions = getFunctions();
            const fn = httpsCallable(functions, 'sendReportEmail');
            await fn({
                recipientEmail: toList.join(', '),
                recipientEmails: toList,
                reportHtml,
                reportTitle: `Watan Analytics — ${data.meta.restaurantName} (${dateRangeStr})`,
            });
            toast.success(`Report delivered to ${toList.length} recipient${toList.length > 1 ? 's' : ''}`);
            setEmailModalOpen(false);
            setExtraEmail('');
        } catch (err) {
            console.error('Send email error:', err);
            toast.error(err.message || 'Failed to send report email');
        } finally {
            setSendingEmail(false);
        }
    };

    const handleExportCsv = () => {
        if (!data) return;
        let headers = [];
        let rows = [];
        const slug = (data.meta.restaurantName || 'all').toLowerCase().replace(/[^a-z0-9]+/g, '_');

        if (activeTab === 'overview') {
            headers = ['Metric', 'Value'];
            const ov = data.overview;
            rows = [
                ['Restaurant', data.meta.restaurantName],
                ['Period', fmtDateWindow(data.meta.from, data.meta.to)],
                ['Food Cost %', `${ov.foodCostPct}%`],
                ['Total EPOS Sales', ov.totalEposSales.toFixed(2)],
                ['EPOS Orders Processed', ov.eposOrdersCount],
                ['Total Purchases', ov.totalPurchases.toFixed(2)],
                ['Food Cost', ov.foodCost.toFixed(2)],
                ['Inventory Valuation', ov.inventoryValuation.toFixed(2)],
                ['Stock Consumption', ov.stockConsumption.toFixed(2)],
                ['Wastage Value', ov.wastageValue.toFixed(2)],
                ['Gross Profit (Sales - Food Cost - Wastage)', ov.grossProfit.toFixed(2)],
                ['Near-Expiry Batches (3 days)', ov.nearExpiry3dCount],
                ['Stock in Transit (£)', ov.stockInTransitValue.toFixed(2)],
                ['Unmapped EPOS Items', ov.unmappedItemsCount],
            ];
        } else if (activeTab === 'profitability') {
            headers = ['Restaurant', 'Orders', 'Total Sales (£)', 'Ingredient Cost (£)', 'Gross Profit (£)', 'Gross Margin %', 'Food Cost %', 'Wastage (£)'];
            rows = data.profitability.locationRows.map(r => [
                r.name, r.orders, r.totalSales.toFixed(2), r.ingredientCost.toFixed(2),
                r.grossProfit.toFixed(2), `${r.grossMarginPct}%`, `${r.foodCostPct}%`, r.wastage.toFixed(2),
            ]);
        } else {
            headers = ['Menu Category', 'Share of Food Cost %', 'Food Cost (£)', 'Category Sales (£)', '% of Total Sales'];
            rows = data.financials.categoryRows.map(c => [
                c.category, `${c.shareOfFoodCost}%`, c.foodCost.toFixed(2), c.sales.toFixed(2), `${c.pctOfTotalSales}%`,
            ]);
        }

        const csv = [headers, ...rows]
            .map(row => row.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
            .join('\n');
        const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `restaurant_${activeTab}_${slug}_${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const ov = data?.overview;
    const prof = data?.profitability;
    const fin = data?.financials;
    const dateRangeDisplay = data ? fmtDateWindow(data.meta.from, data.meta.to) : '';

    const modalExpenses = (fin?.expenseRecords || []).filter(ex =>
        !expenseModalCat || expenseModalCat === 'all' ? true : ex.category === expenseModalCat
    );

    return (
        <div className="ra-page">
            {/* Header */}
            <div className="ra-header">
                <div>
                    <h1 className="ra-title">
                        <MdInsights style={{ color: 'var(--color-primary)' }} />
                        {data?.meta?.restaurantName ? `${data.meta.restaurantName} Overview` : 'Restaurant Analytics & P&L'}
                    </h1>
                    <p className="ra-subtitle">
                        {data ? `${data.meta.restaurantName} · ${dateRangeDisplay}` : 'Loading live restaurant profitability, food cost & finance data...'}
                    </p>
                </div>
                <div className="ra-actions">
                    <button className="btn btn-secondary btn-md" onClick={() => openExpenseModal('all')}>
                        <MdAdd /> Record Expense
                    </button>
                    <button className="btn btn-secondary btn-md" onClick={handleExportCsv} disabled={!data}>
                        <MdDownload /> Export
                    </button>
                    <button className="btn btn-primary btn-md" onClick={handleOpenEmailModal} disabled={!data}>
                        <MdEmail /> Send Email
                    </button>
                    <button className="btn-refresh" onClick={loadAnalytics} disabled={loading} title="Refresh">
                        <MdRefresh className={loading ? 'spin' : ''} />
                    </button>
                </div>
            </div>

            {/* Restaurant & Date Filter Bar */}
            <div className="ra-filter-bar">
                <div className="ra-filter-row">
                    <div className="ra-presets">
                        {ANALYTICS_DATE_PRESETS.map(p => (
                            <button
                                key={p.id}
                                className={`ra-preset-btn ${datePreset === p.id ? 'active' : ''}`}
                                onClick={() => setDatePreset(p.id)}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>

                    <div className="ra-rest-select-wrap">
                        <MdStore style={{ color: 'var(--color-primary)', fontSize: 18, flexShrink: 0 }} />
                        <select
                            className="form-select"
                            value={selectedRestaurant}
                            onChange={e => setSelectedRestaurant(e.target.value)}
                            aria-label="Filter by restaurant"
                        >
                            <option value="all">All Restaurants ({restaurants.length})</option>
                            {restaurants.map(r => (
                                <option key={r.id} value={r.id}>{r.name}</option>
                            ))}
                        </select>
                    </div>
                </div>

                {datePreset === 'custom' && (
                    <div className="ra-custom-dates">
                        <input
                            type="date"
                            className="form-input"
                            style={{ width: 'auto' }}
                            value={customFrom}
                            onChange={e => setCustomFrom(e.target.value)}
                        />
                        <span style={{ color: 'var(--color-text-muted)' }}>to</span>
                        <input
                            type="date"
                            className="form-input"
                            style={{ width: 'auto' }}
                            value={customTo}
                            onChange={e => setCustomTo(e.target.value)}
                        />
                        <button className="btn btn-primary btn-sm" onClick={loadAnalytics} disabled={!customFrom || !customTo}>
                            Apply
                        </button>
                    </div>
                )}
            </div>

            {/* Navigation Tabs */}
            <div className="ra-tabs">
                {TABS.map(tab => {
                    const Icon = tab.icon;
                    return (
                        <button
                            key={tab.id}
                            className={`ra-tab-btn ${activeTab === tab.id ? 'active' : ''}`}
                            onClick={() => setActiveTab(tab.id)}
                        >
                            <Icon size={17} /> {tab.label}
                        </button>
                    );
                })}
            </div>

            {/* Loading Skeleton */}
            {loading && !data ? (
                <div className="ra-ov-grid-4">
                    {Array.from({ length: 8 }).map((_, idx) => (
                        <div key={idx} className="ra-card" style={{ minHeight: 120 }}>
                            <div className="skeleton skeleton-text" style={{ width: '45%', height: 14 }} />
                            <div className="skeleton skeleton-text" style={{ width: '65%', height: 28, marginTop: 12 }} />
                            <div className="skeleton skeleton-text" style={{ width: '80%', height: 12, marginTop: 12 }} />
                        </div>
                    ))}
                </div>
            ) : !data ? null : (
                <>
                    {/* ═══════════════════════════════════════════════════ */}
                    {/* TAB 1: OVERVIEW (Photo 1)                          */}
                    {/* ═══════════════════════════════════════════════════ */}
                    {activeTab === 'overview' && ov && (
                        <>
                            {/* Row 1 */}
                            <div className="ra-ov-top-grid">
                                <div className={`ra-card ${ov.onTarget ? 'tone-success' : 'tone-danger'}`}>
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Food Cost %</span>
                                        <div className={`ra-card-icon ${ov.onTarget ? 'green' : 'red'}`}>
                                            {ov.onTarget ? <MdTrendingDown /> : <MdTrendingUp />}
                                        </div>
                                    </div>
                                    <div className="ra-card-value lg">{ov.foodCostPct.toFixed(1)}%</div>
                                    <div className="ra-card-sub">
                                        Target: {ov.targetFoodCostPct}% · {data.meta.restaurantName}
                                    </div>
                                    <div className="ra-card-foot">
                                        <DeltaText value={ov.foodCostPctDiff} suffix="pp vs prev period" invertColor />
                                        <span className={`ra-badge ${ov.onTarget ? 'ok' : 'bad'}`}>
                                            {ov.onTarget ? 'On target' : 'Above target'}
                                        </span>
                                    </div>
                                </div>

                                <div className="ra-card tone-success">
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Total EPOS Sales</span>
                                        <div className="ra-card-icon green"><MdTrendingUp /></div>
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(ov.totalEposSales)}</div>
                                    <div className="ra-card-sub">{ov.eposOrdersCount.toLocaleString()} orders processed</div>
                                    <div className="ra-card-foot">
                                        <DeltaText value={ov.salesDeltaPct} />
                                    </div>
                                </div>

                                <div className="ra-card">
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Total Purchases</span>
                                        <div className="ra-card-icon blue"><MdShoppingCart /></div>
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(ov.totalPurchases)}</div>
                                    <div className="ra-card-sub">Delivered CK & supplier POs</div>
                                    <div className="ra-card-foot">
                                        <DeltaText value={ov.purchasesDeltaAmount} prefix="£" suffix=" vs prev period" invertColor />
                                    </div>
                                </div>
                            </div>

                            {/* Row 2 */}
                            <div className="ra-ov-grid-4">
                                <div className="ra-card">
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Food Cost</span>
                                        <div className="ra-card-icon gold"><MdAttachMoney /></div>
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(ov.foodCost)}</div>
                                    <div className="ra-card-sub">Recipe-based consumption cost</div>
                                    <div className="ra-card-foot"><span>{ov.foodCostPct.toFixed(1)}% of sales</span></div>
                                </div>

                                <div className="ra-card">
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Inventory Valuation</span>
                                        <div className="ra-card-icon blue"><MdInventory2 /></div>
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(ov.inventoryValuation)}</div>
                                    <div className="ra-card-sub">{data.meta.restaurantName} current stock</div>
                                    <div className="ra-card-foot"><span>Live CK cost-synced</span></div>
                                </div>

                                <div className="ra-card">
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Stock Consumption</span>
                                        <div className="ra-card-icon purple"><MdBarChart /></div>
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(ov.stockConsumption)}</div>
                                    <div className="ra-card-sub">Deducted via approved recipes</div>
                                    <div className="ra-card-foot"><span>Live EPOS deductions</span></div>
                                </div>

                                <div
                                    className={`ra-card clickable ${ov.wastageValue > 0 ? 'tone-danger' : ''}`}
                                    onClick={() => setWasteModalOpen(true)}
                                    title="Click to inspect waste events"
                                >
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Wastage Value</span>
                                        <div className="ra-card-icon red"><MdWarning /></div>
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(ov.wastageValue)}</div>
                                    <div className="ra-card-sub">
                                        {ov.wasteEventsCount > 0
                                            ? `${ov.wasteEventsCount} event${ov.wasteEventsCount === 1 ? '' : 's'} · ${ov.wastagePctOfSales.toFixed(1)}% of sales`
                                            : `0 waste events logged in period · click for details`}
                                    </div>
                                    <div className="ra-card-foot">
                                        {ov.wasteEventsCount === 0 && ov.lastWasteEvent ? (
                                            <span style={{ color: 'var(--color-text-muted)' }}>
                                                Last logged: {ov.lastWasteEvent.dateText} ({ov.lastWasteEvent.locationName})
                                            </span>
                                        ) : (
                                            <DeltaText value={ov.wastageDeltaAmount} prefix="£" suffix=" vs prev period" invertColor />
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Row 3 */}
                            <div className="ra-ov-grid-4">
                                <div className="ra-card tone-success">
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Gross Profit</span>
                                        <div className="ra-card-icon green"><MdAttachMoney /></div>
                                    </div>
                                    <div className="ra-card-value green">{fmtGbp(ov.grossProfit)}</div>
                                    <div className="ra-card-sub">{ov.grossMarginAfterWastePct.toFixed(1)}% margin</div>
                                    <div className="ra-card-foot"><span>Sales – food cost – wastage</span></div>
                                </div>

                                <div className={`ra-card clickable ${ov.nearExpiry3dCount > 0 ? 'tone-warning' : ''}`} onClick={() => setBatchModalOpen(true)}>
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Near-Expiry Batches</span>
                                        <div className="ra-card-icon amber"><MdAccessTime /></div>
                                    </div>
                                    <div className="ra-card-value">{ov.nearExpiry3dCount}</div>
                                    <div className="ra-card-sub">Expiring within 3 days · click to inspect</div>
                                    <div className="ra-card-foot">
                                        <span style={{ color: ov.nearExpiry24hCount > 0 ? '#f87171' : 'var(--color-text-muted)' }}>
                                            {ov.nearExpiry24hCount} within 24 hours
                                        </span>
                                    </div>
                                </div>

                                <div className="ra-card tone-info">
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Stock in Transit</span>
                                        <div className="ra-card-icon purple"><MdLocalShipping /></div>
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(ov.stockInTransitValue)}</div>
                                    <div className="ra-card-sub">Inbound dispatches</div>
                                    <div className="ra-card-foot"><span>{ov.stockInTransitCount} active order(s)</span></div>
                                </div>

                                <div className={`ra-card clickable ${ov.unmappedItemsCount > 0 ? 'tone-danger' : ''}`} onClick={() => setUnmappedModalOpen(true)}>
                                    <div className="ra-card-top">
                                        <span className="ra-card-label">Unmapped EPOS Items</span>
                                        <div className="ra-card-icon red"><MdSyncProblem /></div>
                                    </div>
                                    <div className="ra-card-value">{ov.unmappedItemsCount}</div>
                                    <div className="ra-card-sub">Stock not deducted · click to inspect</div>
                                    <div className="ra-card-foot">
                                        <span style={{ color: ov.unmappedItemsCount > 0 ? '#f87171' : '#4ade80' }}>
                                            {ov.unmappedItemsCount > 0 ? '↗ Action required' : '✓ All mapped'}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </>
                    )}

                    {/* ═══════════════════════════════════════════════════ */}
                    {/* TAB 2: PROFITABILITY (Photo 2)                     */}
                    {/* ═══════════════════════════════════════════════════ */}
                    {activeTab === 'profitability' && prof && (
                        <>
                            <div className="ra-ov-grid-4">
                                <div className="ra-card">
                                    <div className="ra-card-label">Total Sales</div>
                                    <div className="ra-card-value green">{fmtGbp(prof.totalSales)}</div>
                                </div>
                                <div className="ra-card">
                                    <div className="ra-card-label">Ingredient Cost</div>
                                    <div className="ra-card-value red">{fmtGbp(prof.ingredientCost)}</div>
                                </div>
                                <div className="ra-card">
                                    <div className="ra-card-label">Gross Profit</div>
                                    <div className="ra-card-value green">{fmtGbp(prof.grossProfit)}</div>
                                </div>
                                <div className="ra-card">
                                    <div className="ra-card-label">Avg Gross Margin</div>
                                    <div className={`ra-card-value ${prof.avgGrossMarginPct >= 0 ? 'green' : 'red'}`}>
                                        {prof.avgGrossMarginPct.toFixed(1)}%
                                    </div>
                                </div>
                            </div>

                            <div className="ra-charts-grid">
                                <div className="ra-chart-card">
                                    <h3 className="ra-chart-title">Sales vs Ingredient Cost by Location</h3>
                                    {prof.locationRows.length === 0 ? (
                                        <div style={{ padding: 48, textAlign: 'center', color: 'var(--color-text-muted)' }}>No EPOS sales in selected period</div>
                                    ) : (
                                        <ResponsiveContainer width="100%" height={290}>
                                            <BarChart data={prof.locationRows} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                                                <CartesianGrid strokeDasharray="3 3" stroke={GRID_COLOR} />
                                                <XAxis dataKey="name" tick={{ fill: TEXT_COLOR, fontSize: 11 }} />
                                                <YAxis tickFormatter={fmtShortGbp} tick={{ fill: TEXT_COLOR, fontSize: 11 }} />
                                                <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => fmtGbp(v)} />
                                                <Legend />
                                                <Bar dataKey="totalSales" name="Total Sales" fill="#16a34a" radius={[4, 4, 0, 0]} />
                                                <Bar dataKey="ingredientCost" name="Ingredient Cost" fill="#dc2626" radius={[4, 4, 0, 0]} />
                                            </BarChart>
                                        </ResponsiveContainer>
                                    )}
                                </div>

                                <div className="ra-chart-card">
                                    <h3 className="ra-chart-title">Gross Margin % Trend by Location</h3>
                                    {prof.marginTrendData.length === 0 ? (
                                        <div style={{ padding: 48, textAlign: 'center', color: 'var(--color-text-muted)' }}>No margin trend data in selected period</div>
                                    ) : (
                                        <ResponsiveContainer width="100%" height={290}>
                                            <LineChart data={prof.marginTrendData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                                                <CartesianGrid strokeDasharray="3 3" stroke={GRID_COLOR} />
                                                <XAxis dataKey="period" tick={{ fill: TEXT_COLOR, fontSize: 11 }} />
                                                <YAxis tickFormatter={v => `${v}%`} tick={{ fill: TEXT_COLOR, fontSize: 11 }} />
                                                <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => `${v}%`} />
                                                <Legend />
                                                {prof.trendLocations.map((locName, idx) => (
                                                    <Line
                                                        key={locName}
                                                        type="monotone"
                                                        dataKey={locName}
                                                        stroke={LINE_COLORS[idx % LINE_COLORS.length]}
                                                        strokeWidth={2}
                                                        dot={{ r: 3 }}
                                                        connectNulls
                                                    />
                                                ))}
                                            </LineChart>
                                        </ResponsiveContainer>
                                    )}
                                </div>
                            </div>

                            <div className="ra-chart-card" style={{ padding: 0, overflow: 'hidden' }}>
                                <div style={{ padding: 'var(--space-4) var(--space-5)', borderBottom: '1px solid var(--color-border)' }}>
                                    <h3 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 700 }}>Restaurant Profitability Breakdown</h3>
                                </div>
                                <div className="data-table-wrapper">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>Restaurant</th>
                                                <th>Orders</th>
                                                <th>Total Sales</th>
                                                <th>Ingredient Cost</th>
                                                <th>Gross Profit</th>
                                                <th>Gross Margin %</th>
                                                <th>Food Cost %</th>
                                                <th>Wastage</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {prof.locationRows.length === 0 ? (
                                                <tr>
                                                    <td colSpan={8} style={{ textAlign: 'center', padding: 32, color: 'var(--color-text-muted)' }}>
                                                        No restaurant profitability records in this date range
                                                    </td>
                                                </tr>
                                            ) : prof.locationRows.map(row => (
                                                <tr
                                                    key={row.id}
                                                    style={{ cursor: 'pointer' }}
                                                    onClick={() => setSelectedRestaurant(row.id)}
                                                    title="Click to filter to this restaurant"
                                                >
                                                    <td style={{ fontWeight: 600 }}>{row.name}</td>
                                                    <td>{row.orders.toLocaleString()}</td>
                                                    <td style={{ color: '#4ade80', fontWeight: 600 }}>{fmtGbp(row.totalSales)}</td>
                                                    <td style={{ color: '#f87171', fontWeight: 600 }}>{fmtGbp(row.ingredientCost)}</td>
                                                    <td style={{ fontWeight: 700 }}>{fmtGbp(row.grossProfit)}</td>
                                                    <td>
                                                        <div className="ra-margin-bar-wrap">
                                                            <div className="ra-margin-track">
                                                                <div
                                                                    className={`ra-margin-fill ${row.grossMarginPct < 0 ? 'bad' : ''}`}
                                                                    style={{ width: `${Math.min(100, Math.max(0, row.grossMarginPct))}%` }}
                                                                />
                                                            </div>
                                                            <span style={{ fontWeight: 700, color: row.grossMarginPct >= 0 ? '#4ade80' : '#f87171' }}>
                                                                {row.grossMarginPct.toFixed(1)}%
                                                            </span>
                                                        </div>
                                                    </td>
                                                    <td style={{ color: row.foodCostPct <= 30 ? '#4ade80' : '#fbbf24', fontWeight: 600 }}>
                                                        {row.foodCostPct.toFixed(1)}%
                                                    </td>
                                                    <td style={{ color: '#f87171' }}>{fmtGbp(row.wastage)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </>
                    )}

                    {/* ═══════════════════════════════════════════════════ */}
                    {/* TAB 3: FINANCIALS & P&L (Photos 3, 4, 5)           */}
                    {/* ═══════════════════════════════════════════════════ */}
                    {activeTab === 'financials' && fin && (
                        <>
                            {/* 3x3 P&L Grid */}
                            <div className="ra-pnl-grid">
                                <div className="ra-card">
                                    <div className="ra-card-label">Total Sales (EPOS)</div>
                                    <div className="ra-card-value green">{fmtGbp(fin.totalSales)}</div>
                                    <div className="ra-card-sub">
                                        {fin.eposOrdersCount.toLocaleString()} orders · AOV {fmtGbp(fin.avgOrderValue)}
                                    </div>
                                    <div className="ra-card-foot"><DeltaText value={fin.salesDeltaPct} /></div>
                                </div>

                                <div className="ra-card">
                                    <div className="ra-card-label">Food Cost / COGS</div>
                                    <div className="ra-card-value red">{fmtGbp(fin.foodCostCogs)}</div>
                                    <div className="ra-card-sub">{fin.foodCostPct.toFixed(1)}% of sales</div>
                                    <div className="ra-card-foot"><DeltaText value={fin.foodCostPctDelta} suffix="pp vs prev period" invertColor /></div>
                                </div>

                                <div className="ra-card">
                                    <div className="ra-card-label">Gross Profit</div>
                                    <div className={`ra-card-value ${fin.grossProfit >= 0 ? 'green' : 'red'}`}>{fmtGbp(fin.grossProfit)}</div>
                                    <div className="ra-card-sub">{fin.grossMarginPct.toFixed(1)}% gross margin</div>
                                    <div className="ra-card-foot"><DeltaText value={fin.grossMarginDelta} suffix="pp vs prev period" /></div>
                                </div>

                                <div className={`ra-card clickable ${fin.watanstaff?.needsAuth ? 'tone-warning' : ''}`} onClick={() => openExpenseModal('payroll')}>
                                    <div className="ra-card-top">
                                        <div className="ra-card-label">Payroll Expenses</div>
                                        {fin.watanstaff?.connected && !fin.watanstaff?.needsAuth ? (
                                            <span className="ra-badge ok">WatanStaff Live</span>
                                        ) : (
                                            <span className="ra-badge warn">Connect WatanStaff</span>
                                        )}
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(fin.payrollExpenses)}</div>
                                    <div className="ra-card-sub">
                                        {fin.watanstaff?.connected && !fin.watanstaff?.needsAuth
                                            ? `${fin.watanstaff.totalMembers} staff · ${fin.watanstaff.totalHours.toFixed(1)}h · click for staff breakdown`
                                            : 'Click to connect WatanStaff dashboard & pull live payroll'}
                                    </div>
                                    <div className="ra-card-foot"><DeltaText value={fin.payrollDeltaPct} invertColor /></div>
                                </div>

                                <div className="ra-card clickable" onClick={() => openExpenseModal('utilities')}>
                                    <div className="ra-card-top">
                                        <div className="ra-card-label">Utilities Expenses</div>
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(fin.utilitiesExpenses)}</div>
                                    <div className="ra-card-sub">Electricity, Gas, Water · click to drill down</div>
                                    <div className="ra-card-foot"><DeltaText value={fin.utilitiesDeltaPct} invertColor /></div>
                                </div>

                                <div className="ra-card clickable" onClick={() => openExpenseModal('other')}>
                                    <div className="ra-card-top">
                                        <div className="ra-card-label">Other Operating Expenses</div>
                                    </div>
                                    <div className="ra-card-value">{fmtGbp(fin.otherOperatingExpenses)}</div>
                                    <div className="ra-card-sub">Rent, repairs, cleaning, petty cash · click to drill down</div>
                                    <div className="ra-card-foot"><DeltaText value={fin.otherDeltaPct} invertColor /></div>
                                </div>

                                <div
                                    className="ra-card clickable"
                                    onClick={() => setWasteModalOpen(true)}
                                    title="Click to inspect recorded waste logs"
                                >
                                    <div className="ra-card-label">Food Wastage Cost</div>
                                    <div className="ra-card-value red">{fmtGbp(fin.foodWastageCost)}</div>
                                    <div className="ra-card-sub">
                                        {fin.wasteEventsCount > 0
                                            ? `${fin.wasteEventsCount} event${fin.wasteEventsCount === 1 ? '' : 's'} · ${fin.wastagePctOfSales.toFixed(2)}% of sales`
                                            : `0 events logged in period · click for details`}
                                    </div>
                                    <div className="ra-card-foot">
                                        {fin.wasteEventsCount === 0 && fin.lastWasteEvent ? (
                                            <span style={{ color: 'var(--color-text-muted)' }}>
                                                Last logged: {fin.lastWasteEvent.dateText}
                                            </span>
                                        ) : (
                                            <DeltaText value={fin.wastagePctDelta} suffix="pp vs prev period" invertColor />
                                        )}
                                    </div>
                                </div>

                                <div className="ra-card">
                                    <div className="ra-card-label">Total Operating Expenses</div>
                                    <div className="ra-card-value">{fmtGbp(fin.totalOperatingExpenses)}</div>
                                    <div className="ra-card-sub">Payroll + Utilities + Other (excl. COGS & wastage)</div>
                                    <div className="ra-card-foot"><DeltaText value={fin.opExDeltaPct} invertColor /></div>
                                </div>

                                <div className="ra-card tone-success">
                                    <div className="ra-card-label">Net Operating Profit</div>
                                    <div className={`ra-card-value ${fin.netOperatingProfit >= 0 ? 'green' : 'red'}`}>
                                        {fmtGbp(fin.netOperatingProfit)}
                                    </div>
                                    <div className="ra-card-sub">Profit · {fin.netOperatingMarginPct.toFixed(1)}% operating margin</div>
                                    <div className="ra-card-foot"><DeltaText value={fin.netProfitDeltaPct} /></div>
                                </div>
                            </div>

                            {/* Live Costing Methodology Note */}
                            <div className="ra-methodology-note">
                                <MdInfoOutline size={18} style={{ flexShrink: 0, marginTop: 2, color: '#60a5fa' }} />
                                <div>
                                    <strong>Costing methodology (100% live Firestore data):</strong> Food cost = processed EPOS items sold × live menu recipe ingredient cost. Recorded wastage (from <code>waste_events</code>) is deducted separately: <strong>Net Operating Profit = Total Sales − Food COGS − Recorded Operating Expenses − Wastage</strong>. Click Payroll, Utilities, or Other Operating Expenses to view or record real branch operating expenses.
                                </div>
                            </div>

                            {/* 4 Charts Grid */}
                            <div className="ra-charts-grid">
                                <div className="ra-chart-card">
                                    <h3 className="ra-chart-title">Sales vs Food Cost</h3>
                                    <ResponsiveContainer width="100%" height={260}>
                                        <BarChart data={fin.dailyChartData}>
                                            <CartesianGrid strokeDasharray="3 3" stroke={GRID_COLOR} />
                                            <XAxis dataKey="label" tick={{ fill: TEXT_COLOR, fontSize: 10 }} />
                                            <YAxis tickFormatter={fmtShortGbp} tick={{ fill: TEXT_COLOR, fontSize: 11 }} />
                                            <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => fmtGbp(v)} />
                                            <Legend />
                                            <Bar dataKey="sales" name="Sales" fill="#16a34a" radius={[3, 3, 0, 0]} />
                                            <Bar dataKey="foodCost" name="Food Cost" fill="#dc2626" radius={[3, 3, 0, 0]} />
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>

                                <div className="ra-chart-card">
                                    <h3 className="ra-chart-title">Gross Profit vs Operating Expenses</h3>
                                    <ResponsiveContainer width="100%" height={260}>
                                        <BarChart data={fin.dailyChartData}>
                                            <CartesianGrid strokeDasharray="3 3" stroke={GRID_COLOR} />
                                            <XAxis dataKey="label" tick={{ fill: TEXT_COLOR, fontSize: 10 }} />
                                            <YAxis tickFormatter={fmtShortGbp} tick={{ fill: TEXT_COLOR, fontSize: 11 }} />
                                            <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => fmtGbp(v)} />
                                            <Legend />
                                            <Bar dataKey="grossProfit" name="Gross Profit" fill="#6366f1" radius={[3, 3, 0, 0]} />
                                            <Bar dataKey="operatingExpenses" name="Operating Expenses" fill="#f59e0b" radius={[3, 3, 0, 0]} />
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>

                                <div className="ra-chart-card">
                                    <h3 className="ra-chart-title">Daily Operating Profit</h3>
                                    <ResponsiveContainer width="100%" height={260}>
                                        <LineChart data={fin.dailyChartData}>
                                            <CartesianGrid strokeDasharray="3 3" stroke={GRID_COLOR} />
                                            <XAxis dataKey="label" tick={{ fill: TEXT_COLOR, fontSize: 10 }} />
                                            <YAxis tickFormatter={fmtShortGbp} tick={{ fill: TEXT_COLOR, fontSize: 11 }} />
                                            <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => fmtGbp(v)} />
                                            <Line type="monotone" dataKey="operatingProfit" name="Operating Profit" stroke="#22c55e" strokeWidth={2.2} dot={{ r: 2 }} />
                                        </LineChart>
                                    </ResponsiveContainer>
                                </div>

                                <div className="ra-chart-card">
                                    <h3 className="ra-chart-title">Expense Category Distribution</h3>
                                    {fin.expenseDistribution.length === 0 ? (
                                        <div style={{ height: 260, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-muted)', gap: 10 }}>
                                            <span>No recorded operating expenses or wastage in this period</span>
                                            <button className="btn btn-secondary btn-sm" onClick={() => openExpenseModal('payroll')}>
                                                <MdAdd /> Record Expense
                                            </button>
                                        </div>
                                    ) : (
                                        <ResponsiveContainer width="100%" height={260}>
                                            <PieChart>
                                                <Pie
                                                    data={fin.expenseDistribution}
                                                    dataKey="value"
                                                    nameKey="name"
                                                    cx="50%"
                                                    cy="50%"
                                                    innerRadius={58}
                                                    outerRadius={92}
                                                    paddingAngle={3}
                                                >
                                                    {fin.expenseDistribution.map((entry, idx) => (
                                                        <Cell key={idx} fill={entry.color} />
                                                    ))}
                                                </Pie>
                                                <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => fmtGbp(v)} />
                                                <Legend />
                                            </PieChart>
                                        </ResponsiveContainer>
                                    )}
                                </div>
                            </div>

                            {/* Wastage Trend */}
                            <div className="ra-chart-card">
                                <h3 className="ra-chart-title">Wastage Trend</h3>
                                <ResponsiveContainer width="100%" height={220}>
                                    <BarChart data={fin.dailyChartData}>
                                        <CartesianGrid strokeDasharray="3 3" stroke={GRID_COLOR} />
                                        <XAxis dataKey="label" tick={{ fill: TEXT_COLOR, fontSize: 10 }} />
                                        <YAxis tickFormatter={fmtShortGbp} tick={{ fill: TEXT_COLOR, fontSize: 11 }} />
                                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(v) => fmtGbp(v)} />
                                        <Bar dataKey="wastage" name="Wastage" fill="#ef4444" radius={[3, 3, 0, 0]} />
                                    </BarChart>
                                </ResponsiveContainer>
                            </div>

                            {/* Food Cost by Menu Category (100% EPOS + Menu Recipe derived) */}
                            <div className="ra-chart-card" style={{ padding: 0, overflow: 'hidden' }}>
                                <div style={{ padding: 'var(--space-4) var(--space-5)', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <h3 style={{ margin: 0, fontSize: 'var(--text-base)', fontWeight: 700 }}>Food Cost by Menu Category</h3>
                                    <span className="ra-badge ok">Live EPOS & Recipe Derived</span>
                                </div>
                                <div className="data-table-wrapper">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>Menu Category</th>
                                                <th>Share of Food Cost</th>
                                                <th>Food Cost</th>
                                                <th>% of Total Sales</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {fin.categoryRows.length === 0 ? (
                                                <tr>
                                                    <td colSpan={4} style={{ textAlign: 'center', padding: 32, color: 'var(--color-text-muted)' }}>
                                                        No processed menu sales in this period
                                                    </td>
                                                </tr>
                                            ) : fin.categoryRows.map(cat => (
                                                <tr key={cat.category}>
                                                    <td style={{ fontWeight: 600 }}>{cat.category}</td>
                                                    <td>{cat.shareOfFoodCost.toFixed(1)}%</td>
                                                    <td style={{ fontWeight: 600 }}>{fmtGbp(cat.foodCost)}</td>
                                                    <td>{cat.pctOfTotalSales.toFixed(1)}%</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </>
                    )}
                </>
            )}

            {/* ── Expense Drill-Down & Record Modal ── */}
            {expenseModalCat && (
                <div className="modal-overlay" onClick={() => setExpenseModalCat(null)}>
                    <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <h2>Operating Expenses — {data?.meta?.restaurantName}</h2>
                            <button className="modal-close" onClick={() => setExpenseModalCat(null)}><MdClose /></button>
                        </div>
                        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                            {/* WatanStaff Live Payroll Integration & Staff Breakdown */}
                            {(expenseModalCat === 'payroll' || expenseModalCat === 'all') && (
                                <div style={{ background: 'var(--color-bg-elevated)', padding: 'var(--space-4)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--color-border)' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 'var(--space-3)' }}>
                                        <div>
                                            <div style={{ fontWeight: 700, fontSize: 'var(--text-sm)', display: 'flex', alignItems: 'center', gap: 8 }}>
                                                WatanStaff Live Payroll
                                                {fin?.watanstaff?.connected && !fin?.watanstaff?.needsAuth ? (
                                                    <span className="ra-badge ok">Connected ({fin.watanstaff.accountEmail})</span>
                                                ) : (
                                                    <span className="ra-badge warn">Not Connected</span>
                                                )}
                                            </div>
                                            <div style={{ fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)', marginTop: 2 }}>
                                                Filtered for {data?.meta?.restaurantName} · {dateRangeDisplay}
                                            </div>
                                        </div>
                                        {fin?.watanstaff?.connected && !fin?.watanstaff?.needsAuth && (
                                            <button type="button" className="btn btn-secondary btn-sm" onClick={handleDisconnectWatanStaff}>
                                                Disconnect
                                            </button>
                                        )}
                                    </div>

                                    {(!fin?.watanstaff?.connected || fin?.watanstaff?.needsAuth) ? (
                                        <div>
                                            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 8 }}>
                                                Sign in with your <strong>WatanStaff (watanstaff.com)</strong> Admin account (e.g. <code>rahulbadugu22@gmail.com</code>) &mdash; not your Central Kitchen login.
                                            </div>
                                            {(wsError || fin?.watanstaff?.error) && (
                                                <div style={{
                                                    marginBottom: 10,
                                                    padding: '8px 12px',
                                                    borderRadius: 8,
                                                    background: 'rgba(239, 68, 68, 0.12)',
                                                    border: '1px solid rgba(239, 68, 68, 0.35)',
                                                    color: '#fca5a5',
                                                    fontSize: 12,
                                                    lineHeight: 1.45,
                                                }}>
                                                    {wsError || fin?.watanstaff?.error}
                                                </div>
                                            )}
                                            <form onSubmit={handleConnectWatanStaff} className="ra-inline-3" autoComplete="off">
                                                <div className="form-group" style={{ margin: 0 }}>
                                                    <label className="form-label" htmlFor="ws_modal_email">WatanStaff Admin Email</label>
                                                    <input
                                                        id="ws_modal_email"
                                                        name="ws_modal_email_field"
                                                        type="email"
                                                        autoComplete="off"
                                                        readOnly={!wsFieldsUnlocked}
                                                        onFocus={() => setWsFieldsUnlocked(true)}
                                                        onMouseDown={() => setWsFieldsUnlocked(true)}
                                                        className="form-input"
                                                        placeholder="e.g. rahulbadugu22@gmail.com"
                                                        value={wsEmail}
                                                        onChange={e => setWsEmail(e.target.value)}
                                                        required
                                                    />
                                                </div>
                                                <div className="form-group" style={{ margin: 0 }}>
                                                    <label className="form-label" htmlFor="ws_modal_password">WatanStaff Password</label>
                                                    <input
                                                        id="ws_modal_password"
                                                        name="ws_modal_password_field"
                                                        type="password"
                                                        autoComplete="new-password"
                                                        readOnly={!wsFieldsUnlocked}
                                                        onFocus={() => setWsFieldsUnlocked(true)}
                                                        onMouseDown={() => setWsFieldsUnlocked(true)}
                                                        className="form-input"
                                                        placeholder="Enter WatanStaff password"
                                                        value={wsPassword}
                                                        onChange={e => setWsPassword(e.target.value)}
                                                        required
                                                    />
                                                </div>
                                                <button type="submit" className="btn btn-primary btn-md" disabled={wsConnecting}>
                                                    {wsConnecting ? 'Connecting...' : 'Connect WatanStaff'}
                                                </button>
                                            </form>
                                        </div>
                                    ) : (
                                        <>
                                            <div className="ra-modal-kpis">
                                                <div className="ra-card" style={{ padding: 'var(--space-3)' }}>
                                                    <div className="ra-card-label">Total Members</div>
                                                    <div className="ra-card-value">{fin.watanstaff.totalMembers}</div>
                                                </div>
                                                <div className="ra-card" style={{ padding: 'var(--space-3)' }}>
                                                    <div className="ra-card-label">Total Hours</div>
                                                    <div className="ra-card-value">{fin.watanstaff.totalHours.toFixed(1)}h</div>
                                                </div>
                                                <div className="ra-card tone-success" style={{ padding: 'var(--space-3)' }}>
                                                    <div className="ra-card-label">Total Pay (WatanStaff)</div>
                                                    <div className="ra-card-value green">{fmtGbp(fin.watanstaff.totalPay)}</div>
                                                </div>
                                            </div>

                                            <div className="data-table-wrapper" style={{ maxHeight: 260, overflowY: 'auto' }}>
                                                <table className="data-table">
                                                    <thead>
                                                        <tr>
                                                            <th>Staff Member</th>
                                                            <th>Designation</th>
                                                            <th>Restaurant</th>
                                                            <th>Hours</th>
                                                            <th>Rate/hr</th>
                                                            <th>Total Pay</th>
                                                        </tr>
                                                    </thead>
                                                    <tbody>
                                                        {fin.watanstaff.staffList.length === 0 ? (
                                                            <tr>
                                                                <td colSpan={6} style={{ textAlign: 'center', padding: 20, color: 'var(--color-text-muted)' }}>
                                                                    No completed shifts found for {data?.meta?.restaurantName} in this date range
                                                                </td>
                                                            </tr>
                                                        ) : fin.watanstaff.staffList.map((st, idx) => (
                                                            <tr key={st.id}>
                                                                <td style={{ fontWeight: 600 }}>
                                                                    {st.name}
                                                                    {idx === 0 && (
                                                                        <span className="ra-badge warn" style={{ marginLeft: 8, fontSize: 10 }}>TOP EARNER</span>
                                                                    )}
                                                                </td>
                                                                <td>{st.designation}</td>
                                                                <td>{st.restaurant_name}</td>
                                                                <td>{st.hours.toFixed(1)}h</td>
                                                                <td>{fmtGbp(st.hourly_rate)}</td>
                                                                <td style={{ fontWeight: 700, color: '#fbbf24' }}>{fmtGbp(st.cost)}</td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        </>
                                    )}
                                </div>
                            )}

                            {/* Add Real Expense Form */}
                            <form onSubmit={handleAddExpense} style={{ background: 'var(--color-bg-elevated)', padding: 'var(--space-4)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--color-border)' }}>
                                <div style={{ fontWeight: 700, fontSize: 'var(--text-sm)', marginBottom: 'var(--space-3)' }}>+ Record New Operating Expense</div>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 'var(--space-3)' }}>
                                    <div className="form-group">
                                        <label className="form-label">Restaurant</label>
                                        <select
                                            className="form-select"
                                            value={expForm.restaurant_id}
                                            onChange={e => setExpForm(p => ({ ...p, restaurant_id: e.target.value }))}
                                        >
                                            {restaurants.map(r => (
                                                <option key={r.id} value={r.id}>{r.name}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Category</label>
                                        <select
                                            className="form-select"
                                            value={expForm.category}
                                            onChange={e => {
                                                const catDef = EXPENSE_CATEGORIES.find(c => c.key === e.target.value);
                                                setExpForm(p => ({ ...p, category: e.target.value, sub_category: catDef?.subcategories[0] || '' }));
                                            }}
                                        >
                                            {EXPENSE_CATEGORIES.map(c => (
                                                <option key={c.key} value={c.key}>{c.label}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Sub-Category</label>
                                        <select
                                            className="form-select"
                                            value={expForm.sub_category}
                                            onChange={e => setExpForm(p => ({ ...p, sub_category: e.target.value }))}
                                        >
                                            {(EXPENSE_CATEGORIES.find(c => c.key === expForm.category)?.subcategories || ['Other']).map(sc => (
                                                <option key={sc} value={sc}>{sc}</option>
                                            ))}
                                        </select>
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Amount (£)</label>
                                        <input
                                            type="number"
                                            step="0.01"
                                            min="0.01"
                                            className="form-input"
                                            value={expForm.amount}
                                            onChange={e => setExpForm(p => ({ ...p, amount: e.target.value }))}
                                            placeholder="0.00"
                                            required
                                        />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Expense Date</label>
                                        <input
                                            type="date"
                                            className="form-input"
                                            value={expForm.expense_date}
                                            onChange={e => setExpForm(p => ({ ...p, expense_date: e.target.value }))}
                                            required
                                        />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Description / Reference</label>
                                        <input
                                            type="text"
                                            className="form-input"
                                            value={expForm.description}
                                            onChange={e => setExpForm(p => ({ ...p, description: e.target.value }))}
                                            placeholder="e.g. October weekly payroll"
                                        />
                                    </div>
                                </div>
                                <div style={{ marginTop: 'var(--space-3)', display: 'flex', justifyContent: 'flex-end' }}>
                                    <button type="submit" className="btn btn-primary btn-sm" disabled={savingExpense}>
                                        {savingExpense ? 'Saving...' : 'Save Expense'}
                                    </button>
                                </div>
                            </form>

                            {/* Filter Pills inside Modal */}
                            <div className="ra-presets">
                                {[{ key: 'all', label: 'All Categories' }, ...EXPENSE_CATEGORIES].map(c => (
                                    <button
                                        key={c.key}
                                        className={`ra-preset-btn ${expenseModalCat === c.key ? 'active' : ''}`}
                                        onClick={() => setExpenseModalCat(c.key)}
                                    >
                                        {c.label}
                                    </button>
                                ))}
                            </div>

                            {/* Recorded Expense List */}
                            <div className="data-table-wrapper">
                                <table className="data-table">
                                    <thead>
                                        <tr>
                                            <th>Date</th>
                                            <th>Restaurant</th>
                                            <th>Category</th>
                                            <th>Details</th>
                                            <th>Amount</th>
                                            <th>Action</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {modalExpenses.length === 0 ? (
                                            <tr>
                                                <td colSpan={6} style={{ textAlign: 'center', padding: 24, color: 'var(--color-text-muted)' }}>
                                                    No recorded expenses in this period
                                                </td>
                                            </tr>
                                        ) : modalExpenses.map(ex => (
                                            <tr key={ex.id}>
                                                <td>{new Date(ex.expense_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                                                <td>{ex.restaurant_name}</td>
                                                <td style={{ textTransform: 'capitalize' }}>{ex.category} {ex.sub_category ? `· ${ex.sub_category}` : ''}</td>
                                                <td>{ex.description || '—'}</td>
                                                <td style={{ fontWeight: 600 }}>{fmtGbp(ex.amount)}</td>
                                                <td>
                                                    {ex.readOnly ? (
                                                        <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>Petty Cash</span>
                                                    ) : (
                                                        <button className="btn-action delete" onClick={() => handleDeleteExpense(ex.id)} title="Delete">
                                                            <MdDelete />
                                                        </button>
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary btn-md" onClick={() => setExpenseModalCat(null)}>Close</button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Near-Expiry Batches Modal ── */}
            {batchModalOpen && (
                <div className="modal-overlay" onClick={() => setBatchModalOpen(false)}>
                    <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <h2>Near-Expiry Batches (Next 72 Hours)</h2>
                            <button className="modal-close" onClick={() => setBatchModalOpen(false)}><MdClose /></button>
                        </div>
                        <div className="modal-body">
                            <div className="data-table-wrapper">
                                <table className="data-table">
                                    <thead>
                                        <tr>
                                            <th>Batch #</th>
                                            <th>Item</th>
                                            <th>Remaining</th>
                                            <th>Expiry Date</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {(ov?.nearExpiryBatchesList || []).length === 0 ? (
                                            <tr><td colSpan={4} style={{ textAlign: 'center', padding: 24, color: 'var(--color-text-muted)' }}>No batches expiring within 3 days</td></tr>
                                        ) : ov.nearExpiryBatchesList.map(b => (
                                            <tr key={b.id}>
                                                <td style={{ fontFamily: 'var(--font-mono)' }}>{b.batch_number || b.id}</td>
                                                <td style={{ fontWeight: 600 }}>{b.item_name}</td>
                                                <td>{Math.round((Number(b.remaining_qty) || 0) * 100) / 100} {b.unit}</td>
                                                <td>{new Date(b.expiry_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary btn-md" onClick={() => setBatchModalOpen(false)}>Close</button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Recorded Waste Events Modal ── */}
            {wasteModalOpen && (
                <div className="modal-overlay" onClick={() => setWasteModalOpen(false)}>
                    <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <h2>Food Wastage Logs ({ov?.wasteEventsCount || 0})</h2>
                            <button className="modal-close" onClick={() => setWasteModalOpen(false)}><MdClose /></button>
                        </div>
                        <div className="modal-body">
                            <div style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 14 }}>
                                Period: <strong>{dateRangeDisplay}</strong> · Scope: <strong>{data?.meta?.restaurantName}</strong> · Total Wastage: <strong style={{ color: '#f87171' }}>{fmtGbp(ov?.wastageValue || 0)}</strong>
                            </div>
                            {(ov?.wasteRecords || []).length === 0 ? (
                                <div style={{
                                    padding: '24px 20px',
                                    borderRadius: 10,
                                    background: 'rgba(255,255,255,0.03)',
                                    border: '1px solid var(--color-border)',
                                    textAlign: 'center',
                                }}>
                                    <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>
                                        No waste events recorded in Waste Management for {dateRangeDisplay}
                                    </div>
                                    <div style={{ fontSize: 13, color: 'var(--color-text-muted)' }}>
                                        {ov?.lastWasteEvent
                                            ? `The most recent waste entry for this scope was logged on ${ov.lastWasteEvent.dateText} (${ov.lastWasteEvent.locationName} — ${ov.lastWasteEvent.itemName}, ${fmtGbp(ov.lastWasteEvent.value)}). Log new waste under Waste Management or pick an earlier date range to inspect past waste.`
                                            : 'No waste entries exist yet for this restaurant in the Waste Tracking collection.'}
                                    </div>
                                </div>
                            ) : (
                                <div className="data-table-wrapper">
                                    <table className="data-table">
                                        <thead>
                                            <tr>
                                                <th>Date</th>
                                                <th>Restaurant</th>
                                                <th>Item</th>
                                                <th>Category</th>
                                                <th>Qty</th>
                                                <th>Value</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {ov.wasteRecords.map(w => (
                                                <tr key={w.id}>
                                                    <td>{new Date(w.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</td>
                                                    <td>{w.location_name}</td>
                                                    <td style={{ fontWeight: 600 }}>{w.item_name}</td>
                                                    <td style={{ textTransform: 'capitalize' }}>{String(w.category || '').replace(/_/g, ' ')}</td>
                                                    <td>{Math.round(w.quantity * 100) / 100} {w.item_unit}</td>
                                                    <td style={{ color: '#f87171', fontWeight: 600 }}>{fmtGbp(w.total_value)}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary btn-md" onClick={() => setWasteModalOpen(false)}>Close</button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Unmapped EPOS Items Modal ── */}
            {unmappedModalOpen && (
                <div className="modal-overlay" onClick={() => setUnmappedModalOpen(false)}>
                    <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <h2>Unmapped EPOS Items ({ov?.unmappedItemsCount || 0})</h2>
                            <button className="modal-close" onClick={() => setUnmappedModalOpen(false)}><MdClose /></button>
                        </div>
                        <div className="modal-body">
                            <div className="data-table-wrapper">
                                <table className="data-table">
                                    <thead>
                                        <tr>
                                            <th>EPOS Item ID</th>
                                            <th>EPOS Item Name</th>
                                            <th>Portion</th>
                                            <th>Occurrences</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {(ov?.unmappedItemsList || []).length === 0 ? (
                                            <tr><td colSpan={4} style={{ textAlign: 'center', padding: 24, color: 'var(--color-text-muted)' }}>All EPOS items are mapped</td></tr>
                                        ) : ov.unmappedItemsList.map(u => (
                                            <tr key={u.id}>
                                                <td style={{ fontFamily: 'var(--font-mono)' }}>{u.epos_item_id}</td>
                                                <td style={{ fontWeight: 600 }}>{u.epos_item_name}</td>
                                                <td>{u.portion || '—'}</td>
                                                <td>{u.occurrence_count || 1}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                        <div className="modal-footer">
                            <button className="btn btn-secondary btn-md" onClick={() => setUnmappedModalOpen(false)}>Close</button>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Send Report Email Modal ── */}
            {emailModalOpen && data && (
                <div className="modal-overlay" onClick={() => setEmailModalOpen(false)}>
                    <div className="modal modal-lg" onClick={e => e.stopPropagation()}>
                        <div className="modal-header">
                            <h2>Send Executive Report Email</h2>
                            <button className="modal-close" onClick={() => setEmailModalOpen(false)}><MdClose /></button>
                        </div>
                        <form onSubmit={handleSendReportEmail}>
                            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                                <div className="ra-methodology-note" style={{ margin: 0 }}>
                                    <MdInfoOutline size={18} style={{ flexShrink: 0, color: 'var(--color-primary)' }} />
                                    <div>
                                        <strong>Scope:</strong> {data.meta.restaurantName} &nbsp;|&nbsp; <strong>Period:</strong> {dateRangeDisplay}
                                    </div>
                                </div>

                                <div>
                                    <div className="form-label" style={{ marginBottom: 8 }}>Report Sections to Include</div>
                                    <div style={{ display: 'flex', gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                                        {[
                                            { key: 'overview', label: 'Executive Overview KPIs' },
                                            { key: 'profitability', label: 'Profitability Breakdown' },
                                            { key: 'financials', label: 'Financials (P&L & Menu Cost)' },
                                        ].map(sec => (
                                            <label key={sec.key} style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 'var(--text-sm)' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={emailSections[sec.key]}
                                                    onChange={e => setEmailSections(p => ({ ...p, [sec.key]: e.target.checked }))}
                                                />
                                                {sec.label}
                                            </label>
                                        ))}
                                    </div>
                                </div>

                                <div>
                                    <div className="form-label" style={{ marginBottom: 8 }}>
                                        Recipients from Settings → Email Reports ({savedRecipients.filter(r => r.enabled).length} ON)
                                    </div>
                                    {savedRecipients.length === 0 ? (
                                        <div style={{ padding: 12, borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', fontSize: 'var(--text-xs)', color: 'var(--color-text-muted)' }}>
                                            No saved recipients in Settings → Email Reports yet. Add recipients there or enter an email below.
                                        </div>
                                    ) : (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 190, overflowY: 'auto', padding: '4px 2px' }}>
                                            {savedRecipients.map(rec => (
                                                <label
                                                    key={rec.id}
                                                    style={{
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        padding: '8px 12px',
                                                        borderRadius: 'var(--radius-md)',
                                                        border: '1px solid var(--color-border)',
                                                        background: 'var(--color-bg-elevated)',
                                                        cursor: 'pointer',
                                                        opacity: rec.enabled ? 1 : 0.6,
                                                    }}
                                                >
                                                    <span style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 'var(--text-sm)' }}>
                                                        <input
                                                            type="checkbox"
                                                            checked={selectedRecipientEmails.includes(rec.email)}
                                                            onChange={() => toggleRecipientSelection(rec.email)}
                                                        />
                                                        <strong>{rec.name}</strong>
                                                        <span style={{ color: 'var(--color-text-muted)', fontSize: 'var(--text-xs)' }}>{rec.email}</span>
                                                    </span>
                                                    <span className={`badge ${rec.enabled ? 'badge-success' : 'badge-muted'}`}>
                                                        {rec.enabled ? 'ON' : 'OFF in Settings'}
                                                    </span>
                                                </label>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                <div className="form-group" style={{ margin: 0 }}>
                                    <label className="form-label">Additional / One-Off Email(s) (optional, comma-separated)</label>
                                    <input
                                        type="text"
                                        className="form-input"
                                        value={extraEmail}
                                        onChange={e => setExtraEmail(e.target.value)}
                                        placeholder="e.g. director@watankitchen.co.uk"
                                    />
                                </div>
                            </div>
                            <div className="modal-footer">
                                <button type="button" className="btn btn-secondary btn-md" onClick={() => setEmailModalOpen(false)}>Cancel</button>
                                <button type="submit" className="btn btn-primary btn-md" disabled={sendingEmail}>
                                    <MdSend /> {sendingEmail ? 'Sending...' : 'Send Report Email'}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
};

export default RestaurantAnalytics;
