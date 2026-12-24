/**
 * Executive HTML Email Builder for Restaurant Analytics & P&L Reports
 * Uses email-safe inline styles, vertical-align: top cards, nowrap numeric columns,
 * and consolidated totals compatible with Gmail, Outlook, and Apple Mail.
 */

const fmtGbp = (val, decimals = 2) => {
    const n = Number(val) || 0;
    const sign = n < 0 ? '-' : '';
    return `${sign}&pound;${Math.abs(n).toLocaleString('en-GB', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
    })}`;
};

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const kpiCard = ({ label, value, sub, bg = '#f8fafc', border = '#e2e8f0', valueColor = '#0f172a' }) => `
    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: separate; border-spacing: 0; background: ${bg}; border: 1px solid ${border}; border-radius: 8px;">
        <tr>
            <td style="padding: 14px 16px;">
                <div style="font-size: 10px; font-weight: 700; letter-spacing: 0.7px; text-transform: uppercase; color: #64748b; line-height: 1.3;">${label}</div>
                <div style="font-size: 20px; font-weight: 800; color: ${valueColor}; margin: 6px 0 4px; line-height: 1.2; white-space: nowrap;">${value}</div>
                <div style="font-size: 11px; color: #475569; line-height: 1.35;">${sub}</div>
            </td>
        </tr>
    </table>
`;

export function buildRestaurantAnalyticsEmailHtml({
    data,
    dateRangeText,
    includeOverview = true,
    includeProfitability = true,
    includeFinancials = true,
}) {
    const ov = data.overview;
    const prof = data.profitability;
    const fin = data.financials;
    const restName = esc(data.meta.restaurantName || 'All Restaurants');
    const generatedAt = new Date().toLocaleString('en-GB', {
        timeZone: 'Europe/London',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });

    const sectionOverview = includeOverview && ov ? `
        <tr>
            <td style="padding: 24px 28px 8px;">
                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse; margin-bottom: 12px;">
                    <tr>
                        <td style="border-left: 4px solid #c9a96e; padding-left: 10px;">
                            <div style="font-size: 14px; font-weight: 800; color: #181826; text-transform: uppercase; letter-spacing: 0.7px;">Executive Overview</div>
                            <div style="font-size: 11px; color: #64748b; margin-top: 2px;">Key operational &amp; stock performance metrics for ${restName}</div>
                        </td>
                    </tr>
                </table>

                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse;">
                    <tr>
                        <td width="32%" valign="top" style="padding: 0 6px 12px 0;">
                            ${kpiCard({
                                label: 'Food Cost %',
                                value: `${ov.foodCostPct.toFixed(1)}%`,
                                sub: `Target: ${ov.targetFoodCostPct}% &middot; ${ov.onTarget ? 'On Target' : 'Above Target'}`,
                                bg: ov.onTarget ? '#ecfdf5' : '#fef2f2',
                                border: ov.onTarget ? '#a7f3d0' : '#fecaca',
                                valueColor: ov.onTarget ? '#047857' : '#b91c1c',
                            })}
                        </td>
                        <td width="34%" valign="top" style="padding: 0 6px 12px 6px;">
                            ${kpiCard({
                                label: 'Total EPOS Sales',
                                value: fmtGbp(ov.totalEposSales),
                                sub: `${ov.eposOrdersCount.toLocaleString()} EPOS orders processed`,
                                bg: '#f0fdf4',
                                border: '#bbf7d0',
                                valueColor: '#15803d',
                            })}
                        </td>
                        <td width="34%" valign="top" style="padding: 0 0 12px 6px;">
                            ${kpiCard({
                                label: 'Total Purchases',
                                value: fmtGbp(ov.totalPurchases),
                                sub: 'Delivered CK orders &amp; supplier POs',
                                bg: '#eff6ff',
                                border: '#bfdbfe',
                                valueColor: '#1d4ed8',
                            })}
                        </td>
                    </tr>
                    <tr>
                        <td width="32%" valign="top" style="padding: 0 6px 12px 0;">
                            ${kpiCard({
                                label: 'Inventory Valuation',
                                value: fmtGbp(ov.inventoryValuation),
                                sub: 'Live CK-synced stock value',
                                bg: '#f8fafc',
                                border: '#e2e8f0',
                                valueColor: '#0f172a',
                            })}
                        </td>
                        <td width="34%" valign="top" style="padding: 0 6px 12px 6px;">
                            ${kpiCard({
                                label: 'Wastage Value',
                                value: fmtGbp(ov.wastageValue),
                                sub: `${ov.wastagePctOfSales.toFixed(1)}% of EPOS sales`,
                                bg: '#fef2f2',
                                border: '#fecaca',
                                valueColor: '#dc2626',
                            })}
                        </td>
                        <td width="34%" valign="top" style="padding: 0 0 12px 6px;">
                            ${kpiCard({
                                label: 'Gross Profit (Post-Waste)',
                                value: fmtGbp(ov.grossProfit),
                                sub: `${ov.grossMarginAfterWastePct.toFixed(1)}% net food margin`,
                                bg: '#ecfdf5',
                                border: '#a7f3d0',
                                valueColor: '#047857',
                            })}
                        </td>
                    </tr>
                </table>

                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px;">
                    <tr>
                        <td width="25%" valign="top" style="padding: 10px 12px; border-right: 1px solid #e2e8f0;">
                            <div style="font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700;">Food Cost</div>
                            <div style="font-size: 13px; font-weight: 700; color: #0f172a; margin-top: 2px;">${fmtGbp(ov.foodCost)}</div>
                        </td>
                        <td width="25%" valign="top" style="padding: 10px 12px; border-right: 1px solid #e2e8f0;">
                            <div style="font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700;">Stock Consumption</div>
                            <div style="font-size: 13px; font-weight: 700; color: #0f172a; margin-top: 2px;">${fmtGbp(ov.stockConsumption)}</div>
                        </td>
                        <td width="25%" valign="top" style="padding: 10px 12px; border-right: 1px solid #e2e8f0;">
                            <div style="font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700;">Stock in Transit</div>
                            <div style="font-size: 13px; font-weight: 700; color: #0f172a; margin-top: 2px;">${fmtGbp(ov.stockInTransitValue)} <span style="font-weight: 400; color: #64748b; font-size: 11px;">(${ov.stockInTransitCount})</span></div>
                        </td>
                        <td width="25%" valign="top" style="padding: 10px 12px;">
                            <div style="font-size: 10px; text-transform: uppercase; color: #64748b; font-weight: 700;">Batch / Unmapped Alerts</div>
                            <div style="font-size: 13px; font-weight: 700; color: ${ov.unmappedItemsCount > 0 ? '#b91c1c' : '#0f172a'}; margin-top: 2px;">${ov.nearExpiry3dCount} exp &middot; ${ov.unmappedItemsCount} unmapped</div>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    ` : '';

    const sectionProfitability = includeProfitability && prof ? `
        <tr>
            <td style="padding: 22px 28px 8px;">
                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse; margin-bottom: 12px;">
                    <tr>
                        <td style="border-left: 4px solid #c9a96e; padding-left: 10px;">
                            <div style="font-size: 14px; font-weight: 800; color: #181826; text-transform: uppercase; letter-spacing: 0.7px;">Restaurant Profitability Breakdown</div>
                            <div style="font-size: 11px; color: #64748b; margin-top: 2px;">Location-level sales, recipe ingredient cost, gross profit &amp; wastage</div>
                        </td>
                    </tr>
                </table>

                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 12px; border: 1px solid #cbd5e1;">
                    <thead>
                        <tr style="background: #181826; color: #c9a96e;">
                            <th style="padding: 10px 12px; text-align: left; font-size: 11px; letter-spacing: 0.4px; text-transform: uppercase;">Restaurant</th>
                            <th style="padding: 10px 10px; text-align: right; font-size: 11px; letter-spacing: 0.4px; text-transform: uppercase; white-space: nowrap;">Orders</th>
                            <th style="padding: 10px 10px; text-align: right; font-size: 11px; letter-spacing: 0.4px; text-transform: uppercase; white-space: nowrap;">Total Sales</th>
                            <th style="padding: 10px 10px; text-align: right; font-size: 11px; letter-spacing: 0.4px; text-transform: uppercase; white-space: nowrap;">Food Cost</th>
                            <th style="padding: 10px 10px; text-align: right; font-size: 11px; letter-spacing: 0.4px; text-transform: uppercase; white-space: nowrap;">Gross Profit</th>
                            <th style="padding: 10px 10px; text-align: right; font-size: 11px; letter-spacing: 0.4px; text-transform: uppercase; white-space: nowrap;">Margin %</th>
                            <th style="padding: 10px 10px; text-align: right; font-size: 11px; letter-spacing: 0.4px; text-transform: uppercase; white-space: nowrap;">Food %</th>
                            <th style="padding: 10px 12px; text-align: right; font-size: 11px; letter-spacing: 0.4px; text-transform: uppercase; white-space: nowrap;">Wastage</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${prof.locationRows.length === 0 ? `
                            <tr><td colspan="8" style="padding: 16px; text-align: center; color: #64748b;">No location EPOS sales recorded in this period</td></tr>
                        ` : prof.locationRows.map((r, i) => `
                            <tr style="background: ${i % 2 === 0 ? '#ffffff' : '#f8fafc'}; border-bottom: 1px solid #e2e8f0;">
                                <td style="padding: 10px 12px; font-weight: 600; color: #0f172a;">${esc(r.name)}</td>
                                <td style="padding: 10px 10px; text-align: right; color: #475569; white-space: nowrap;">${r.orders.toLocaleString()}</td>
                                <td style="padding: 10px 10px; text-align: right; font-weight: 600; color: #15803d; white-space: nowrap;">${fmtGbp(r.totalSales)}</td>
                                <td style="padding: 10px 10px; text-align: right; color: #b91c1c; white-space: nowrap;">${fmtGbp(r.ingredientCost)}</td>
                                <td style="padding: 10px 10px; text-align: right; font-weight: 700; color: #0f172a; white-space: nowrap;">${fmtGbp(r.grossProfit)}</td>
                                <td style="padding: 10px 10px; text-align: right; font-weight: 700; color: ${r.grossMarginPct >= 0 ? '#15803d' : '#b91c1c'}; white-space: nowrap;">${r.grossMarginPct.toFixed(1)}%</td>
                                <td style="padding: 10px 10px; text-align: right; font-weight: 600; color: ${r.foodCostPct <= 30 ? '#15803d' : '#d97706'}; white-space: nowrap;">${r.foodCostPct.toFixed(1)}%</td>
                                <td style="padding: 10px 12px; text-align: right; color: #b91c1c; white-space: nowrap;">${fmtGbp(r.wastage)}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                    ${prof.locationRows.length > 0 ? `
                        <tfoot>
                            <tr style="background: #f1f5f9; border-top: 2px solid #cbd5e1; font-weight: 800; color: #0f172a;">
                                <td style="padding: 11px 12px;">TOTAL (${prof.locationRows.length} Locations)</td>
                                <td style="padding: 11px 10px; text-align: right; white-space: nowrap;">${prof.locationRows.reduce((s, r) => s + r.orders, 0).toLocaleString()}</td>
                                <td style="padding: 11px 10px; text-align: right; color: #15803d; white-space: nowrap;">${fmtGbp(prof.totalSales)}</td>
                                <td style="padding: 11px 10px; text-align: right; color: #b91c1c; white-space: nowrap;">${fmtGbp(prof.ingredientCost)}</td>
                                <td style="padding: 11px 10px; text-align: right; white-space: nowrap;">${fmtGbp(prof.grossProfit)}</td>
                                <td style="padding: 11px 10px; text-align: right; color: ${prof.avgGrossMarginPct >= 0 ? '#15803d' : '#b91c1c'}; white-space: nowrap;">${prof.avgGrossMarginPct.toFixed(1)}%</td>
                                <td style="padding: 11px 10px; text-align: right; white-space: nowrap;">${prof.totalSales > 0 ? ((prof.ingredientCost / prof.totalSales) * 100).toFixed(1) : '0.0'}%</td>
                                <td style="padding: 11px 12px; text-align: right; color: #b91c1c; white-space: nowrap;">${fmtGbp(prof.locationRows.reduce((s, r) => s + r.wastage, 0))}</td>
                            </tr>
                        </tfoot>
                    ` : ''}
                </table>
            </td>
        </tr>
    ` : '';

    const sectionFinancials = includeFinancials && fin ? `
        <tr>
            <td style="padding: 22px 28px 20px;">
                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse; margin-bottom: 12px;">
                    <tr>
                        <td style="border-left: 4px solid #c9a96e; padding-left: 10px;">
                            <div style="font-size: 14px; font-weight: 800; color: #181826; text-transform: uppercase; letter-spacing: 0.7px;">Financial Statement (P&amp;L)</div>
                            <div style="font-size: 11px; color: #64748b; margin-top: 2px;">Sales revenue, recipe food COGS, recorded operating expenses, wastage &amp; operating profit</div>
                        </td>
                    </tr>
                </table>

                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 13px; border: 1px solid #cbd5e1; margin-bottom: 18px;">
                    <tr style="background: #f8fafc; border-bottom: 1px solid #e2e8f0;">
                        <td style="padding: 11px 14px; font-weight: 700; color: #0f172a;">Total Sales (EPOS) <span style="font-weight: 400; color: #64748b; font-size: 11px;">&mdash; ${fin.eposOrdersCount.toLocaleString()} orders &middot; AOV ${fmtGbp(fin.avgOrderValue)}</span></td>
                        <td style="padding: 11px 14px; text-align: right; font-weight: 700; color: #15803d; white-space: nowrap;">${fmtGbp(fin.totalSales)}</td>
                    </tr>
                    <tr style="background: #ffffff; border-bottom: 1px solid #e2e8f0;">
                        <td style="padding: 10px 14px; color: #334155;">Food Cost / COGS <span style="color: #64748b; font-size: 11px;">(${fin.foodCostPct.toFixed(1)}% of sales)</span></td>
                        <td style="padding: 10px 14px; text-align: right; color: #b91c1c; white-space: nowrap;">&minus;${fmtGbp(fin.foodCostCogs)}</td>
                    </tr>
                    <tr style="background: #f0fdf4; border-bottom: 1px solid #bbf7d0;">
                        <td style="padding: 11px 14px; font-weight: 700; color: #0f172a;">Gross Profit <span style="font-weight: 600; color: #15803d; font-size: 11px;">(${fin.grossMarginPct.toFixed(1)}% gross margin)</span></td>
                        <td style="padding: 11px 14px; text-align: right; font-weight: 800; color: #15803d; white-space: nowrap;">${fmtGbp(fin.grossProfit)}</td>
                    </tr>
                    <tr style="background: #ffffff; border-bottom: 1px solid #e2e8f0;">
                        <td style="padding: 9px 14px 9px 26px; color: #475569; font-size: 12px;">Payroll Expenses${fin.watanstaff?.connected && !fin.watanstaff?.needsAuth ? ` <span style="color:#64748b;font-size:11px;">(WatanStaff Live: ${fin.watanstaff.totalMembers} staff &middot; ${fin.watanstaff.totalHours.toFixed(1)}h)</span>` : ''}</td>
                        <td style="padding: 9px 14px; text-align: right; color: #334155; font-size: 12px; white-space: nowrap;">${fmtGbp(fin.payrollExpenses)}</td>
                    </tr>
                    <tr style="background: #f8fafc; border-bottom: 1px solid #e2e8f0;">
                        <td style="padding: 9px 14px 9px 26px; color: #475569; font-size: 12px;">Utilities Expenses</td>
                        <td style="padding: 9px 14px; text-align: right; color: #334155; font-size: 12px; white-space: nowrap;">${fmtGbp(fin.utilitiesExpenses)}</td>
                    </tr>
                    <tr style="background: #ffffff; border-bottom: 1px solid #e2e8f0;">
                        <td style="padding: 9px 14px 9px 26px; color: #475569; font-size: 12px;">Other Operating Expenses (incl. Petty Cash)</td>
                        <td style="padding: 9px 14px; text-align: right; color: #334155; font-size: 12px; white-space: nowrap;">${fmtGbp(fin.otherOperatingExpenses)}</td>
                    </tr>
                    <tr style="background: #f8fafc; border-bottom: 1px solid #e2e8f0;">
                        <td style="padding: 10px 14px; font-weight: 600; color: #334155;">Total Operating Expenses</td>
                        <td style="padding: 10px 14px; text-align: right; font-weight: 600; color: #b91c1c; white-space: nowrap;">&minus;${fmtGbp(fin.totalOperatingExpenses)}</td>
                    </tr>
                    <tr style="background: #ffffff; border-bottom: 1px solid #cbd5e1;">
                        <td style="padding: 10px 14px; color: #334155;">Food Wastage Cost <span style="color: #64748b; font-size: 11px;">(${fin.wastagePctOfSales.toFixed(2)}% of sales)</span></td>
                        <td style="padding: 10px 14px; text-align: right; color: #b91c1c; white-space: nowrap;">&minus;${fmtGbp(fin.foodWastageCost)}</td>
                    </tr>
                    <tr style="background: ${fin.netOperatingProfit >= 0 ? '#ecfdf5' : '#fef2f2'};">
                        <td style="padding: 13px 14px; font-weight: 800; color: #0f172a;">Net Operating Profit <span style="font-weight: 600; color: ${fin.netOperatingProfit >= 0 ? '#047857' : '#b91c1c'}; font-size: 11px;">(${fin.netOperatingMarginPct.toFixed(1)}% operating margin)</span></td>
                        <td style="padding: 13px 14px; text-align: right; font-weight: 800; font-size: 16px; color: ${fin.netOperatingProfit >= 0 ? '#047857' : '#b91c1c'}; white-space: nowrap;">${fmtGbp(fin.netOperatingProfit)}</td>
                    </tr>
                </table>

                ${fin.watanstaff?.connected && !fin.watanstaff?.needsAuth && fin.watanstaff?.staffList?.length > 0 ? `
                    <div style="font-size: 13px; font-weight: 700; color: #181826; margin: 16px 0 8px;">WatanStaff Payroll Breakdown (${fin.watanstaff.totalMembers} Staff &middot; ${fin.watanstaff.totalHours.toFixed(1)}h)</div>
                    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 12px; border: 1px solid #cbd5e1; margin-bottom: 18px;">
                        <thead>
                            <tr style="background: #181826; color: #c9a96e;">
                                <th style="padding: 9px 12px; text-align: left; font-size: 11px; text-transform: uppercase;">Staff Member</th>
                                <th style="padding: 9px 10px; text-align: left; font-size: 11px; text-transform: uppercase;">Designation</th>
                                <th style="padding: 9px 10px; text-align: left; font-size: 11px; text-transform: uppercase;">Restaurant</th>
                                <th style="padding: 9px 10px; text-align: right; font-size: 11px; text-transform: uppercase; white-space: nowrap;">Hours</th>
                                <th style="padding: 9px 12px; text-align: right; font-size: 11px; text-transform: uppercase; white-space: nowrap;">Total Pay</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${fin.watanstaff.staffList.map((st, idx) => `
                                <tr style="background: ${idx % 2 === 0 ? '#ffffff' : '#f8fafc'}; border-bottom: 1px solid #e2e8f0;">
                                    <td style="padding: 8px 12px; font-weight: 600; color: #0f172a;">${esc(st.name)}${idx === 0 ? ' <span style="background:#fef3c7;color:#b45309;font-size:10px;padding:1px 6px;border-radius:999px;font-weight:700;">TOP EARNER</span>' : ''}</td>
                                    <td style="padding: 8px 10px; color: #475569;">${esc(st.designation)}</td>
                                    <td style="padding: 8px 10px; color: #475569;">${esc(st.restaurant_name)}</td>
                                    <td style="padding: 8px 10px; text-align: right; white-space: nowrap;">${Number(st.hours || 0).toFixed(1)}h</td>
                                    <td style="padding: 8px 12px; text-align: right; font-weight: 700; color: #b45309; white-space: nowrap;">${fmtGbp(st.cost)}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                        <tfoot>
                            <tr style="background: #f1f5f9; border-top: 2px solid #cbd5e1; font-weight: 800; color: #0f172a;">
                                <td colspan="3" style="padding: 9px 12px;">TOTAL (${fin.watanstaff.totalMembers} Members)</td>
                                <td style="padding: 9px 10px; text-align: right; white-space: nowrap;">${fin.watanstaff.totalHours.toFixed(1)}h</td>
                                <td style="padding: 9px 12px; text-align: right; color: #b45309; white-space: nowrap;">${fmtGbp(fin.watanstaff.totalPay)}</td>
                            </tr>
                        </tfoot>
                    </table>
                ` : ''}

                ${fin.categoryRows.length > 0 ? `
                    <div style="font-size: 13px; font-weight: 700; color: #181826; margin: 16px 0 8px;">Food Cost by Menu Category</div>
                    <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 12px; border: 1px solid #cbd5e1;">
                        <thead>
                            <tr style="background: #181826; color: #c9a96e;">
                                <th style="padding: 9px 12px; text-align: left; font-size: 11px; text-transform: uppercase;">Menu Category</th>
                                <th style="padding: 9px 12px; text-align: right; font-size: 11px; text-transform: uppercase; white-space: nowrap;">Share of Food Cost</th>
                                <th style="padding: 9px 12px; text-align: right; font-size: 11px; text-transform: uppercase; white-space: nowrap;">Food Cost</th>
                                <th style="padding: 9px 12px; text-align: right; font-size: 11px; text-transform: uppercase; white-space: nowrap;">Category Sales</th>
                                <th style="padding: 9px 12px; text-align: right; font-size: 11px; text-transform: uppercase; white-space: nowrap;">% of Total Sales</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${fin.categoryRows.map((c, idx) => `
                                <tr style="background: ${idx % 2 === 0 ? '#ffffff' : '#f8fafc'}; border-bottom: 1px solid #e2e8f0;">
                                    <td style="padding: 9px 12px; font-weight: 600; color: #0f172a;">${esc(c.category)}</td>
                                    <td style="padding: 9px 12px; text-align: right; color: #475569; white-space: nowrap;">${c.shareOfFoodCost.toFixed(1)}%</td>
                                    <td style="padding: 9px 12px; text-align: right; font-weight: 600; color: #b91c1c; white-space: nowrap;">${fmtGbp(c.foodCost)}</td>
                                    <td style="padding: 9px 12px; text-align: right; color: #15803d; white-space: nowrap;">${fmtGbp(c.sales)}</td>
                                    <td style="padding: 9px 12px; text-align: right; color: #334155; white-space: nowrap;">${c.pctOfTotalSales.toFixed(1)}%</td>
                                </tr>
                            `).join('')}
                        </tbody>
                        <tfoot>
                            <tr style="background: #f1f5f9; border-top: 2px solid #cbd5e1; font-weight: 800; color: #0f172a;">
                                <td style="padding: 10px 12px;">TOTAL</td>
                                <td style="padding: 10px 12px; text-align: right;">100.0%</td>
                                <td style="padding: 10px 12px; text-align: right; color: #b91c1c; white-space: nowrap;">${fmtGbp(fin.foodCostCogs)}</td>
                                <td style="padding: 10px 12px; text-align: right; color: #15803d; white-space: nowrap;">${fmtGbp(fin.totalSales)}</td>
                                <td style="padding: 10px 12px; text-align: right; white-space: nowrap;">${fin.foodCostPct.toFixed(1)}%</td>
                            </tr>
                        </tfoot>
                    </table>
                ` : ''}
            </td>
        </tr>
    ` : '';

    return `<!DOCTYPE html>
<html data-watan-full-email="true">
<head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /></head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #1e293b;">
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f1f5f9; padding: 24px 12px;">
        <tr>
            <td align="center">
                <table width="860" cellpadding="0" cellspacing="0" style="max-width: 860px; width: 100%; background: #ffffff; border-radius: 10px; overflow: hidden; border: 1px solid #cbd5e1;">
                    <tr>
                        <td style="background: #181826; padding: 24px 28px; border-bottom: 4px solid #c9a96e;">
                            <div style="font-size: 11px; letter-spacing: 1.4px; text-transform: uppercase; color: #c9a96e; font-weight: 700;">WATAN CENTRAL KITCHEN &bull; EXECUTIVE ANALYTICS</div>
                            <h1 style="margin: 6px 0 4px; font-size: 22px; color: #ffffff; line-height: 1.25;">${restName} &mdash; Performance &amp; P&amp;L Report</h1>
                            <div style="font-size: 13px; color: #cbd5e1;">Reporting Window: ${esc(dateRangeText)}</div>
                        </td>
                    </tr>
                    <tr>
                        <td style="background: #f8fafc; padding: 12px 28px; border-bottom: 1px solid #e2e8f0; font-size: 12px; color: #475569; line-height: 1.5;">
                            <strong>Restaurant Scope:</strong> ${restName} &nbsp;&nbsp;|&nbsp;&nbsp;
                            <strong>Period:</strong> ${esc(dateRangeText)} &nbsp;&nbsp;|&nbsp;&nbsp;
                            <strong>Generated:</strong> ${esc(generatedAt)} (London)
                        </td>
                    </tr>
                    ${sectionOverview}
                    ${sectionProfitability}
                    ${sectionFinancials}
                    <tr>
                        <td style="background: #f8fafc; padding: 16px 28px; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b; text-align: center; line-height: 1.5;">
                            100% live figures derived from Watan Central Kitchen &amp; EPOS Firestore records (no simulated or estimated data).<br />
                            Watan Central Kitchen Management System &bull; Automated Executive Report
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    </table>
</body>
</html>`;
}
