/**
 * WatanStaff Payroll Integration Service
 *
 * Connects via Firebase Web SDK secondary app (`watanstaff-prod`) using the admin's
 * WatanStaff Firebase Auth session (`request.auth != null` on `watanstaff-prod`).
 * Computes exact staff hours & pay per restaurant and date range matching `watanstaff.com/dashboard`:
 *   - Fetches `restaurants`, `staff`, and `attendance`
 *   - Excludes shifts missing clock_out or unedited "System Auto-Logout" entries
 *   - Computes duration with calcCalculatedMinutes (zeroed seconds, clamped 0..1440 mins)
 *   - Multiplies (mins / 60) * parseFloat(staff.hourly_rate || 0)
 */

import { initializeApp, getApps } from 'firebase/app';
import {
    getAuth,
    signInWithEmailAndPassword,
    signOut,
    onAuthStateChanged,
    setPersistence,
    browserLocalPersistence,
} from 'firebase/auth';
import {
    getFirestore,
    collection,
    getDocs,
    query,
    where,
    Timestamp,
} from 'firebase/firestore';
import { parseDateSafe } from '../utils/dateUtils';

const WATANSTAFF_CONFIG = {
    apiKey: process.env.REACT_APP_WATANSTAFF_API_KEY || 'AIzaSyDJwoICI3Vkmq5iwcUz7Joehrp7SXdB6mE',
    authDomain: process.env.REACT_APP_WATANSTAFF_AUTH_DOMAIN || 'watanstaff-prod.firebaseapp.com',
    projectId: process.env.REACT_APP_WATANSTAFF_PROJECT_ID || 'watanstaff-prod',
    storageBucket: process.env.REACT_APP_WATANSTAFF_STORAGE_BUCKET || 'watanstaff-prod.firebasestorage.app',
    messagingSenderId: process.env.REACT_APP_WATANSTAFF_MESSAGING_SENDER_ID || '346578008533',
    appId: process.env.REACT_APP_WATANSTAFF_APP_ID || '1:346578008533:web:ae0d4d3d44ab1083b4e55c',
};

const getWatanStaffApp = () => {
    const existing = getApps().find(a => a.name === 'watanstaff');
    return existing || initializeApp(WATANSTAFF_CONFIG, 'watanstaff');
};

export const watanstaffAuth = getAuth(getWatanStaffApp());
export const watanstaffDb = getFirestore(getWatanStaffApp());

setPersistence(watanstaffAuth, browserLocalPersistence).catch(() => {});

/** Wait briefly for Firebase Auth persistence hydration on initial page load */
export const waitForWatanStaffAuthReady = () => {
    if (watanstaffAuth.currentUser) return Promise.resolve(watanstaffAuth.currentUser);
    return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                unsub();
                resolve(watanstaffAuth.currentUser || null);
            }
        }, 1200);
        const unsub = onAuthStateChanged(watanstaffAuth, (user) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                unsub();
                resolve(user || null);
            }
        });
    });
};

export const connectWatanStaff = async (email, password) => {
    const cleanEmail = (email || '').trim();
    if (!cleanEmail || !password) {
        throw new Error('Please enter your WatanStaff Admin email and password.');
    }
    try {
        const cred = await signInWithEmailAndPassword(watanstaffAuth, cleanEmail, password);
        return cred.user;
    } catch (err) {
        const code = err?.code || '';
        if (code === 'auth/user-not-found' || code === 'auth/invalid-credential') {
            if (cleanEmail.toLowerCase().endsWith('@watan.com')) {
                throw new Error(
                    `${cleanEmail} is a Central Kitchen account, not a WatanStaff account. Sign in with your WatanStaff (watanstaff.com) Admin email (e.g. rahulbadugu22@gmail.com).`
                );
            }
            throw new Error(
                'WatanStaff account not found or password is incorrect. Use your WatanStaff (watanstaff.com) Admin email and password.'
            );
        }
        if (code === 'auth/wrong-password') {
            throw new Error('Incorrect password for this WatanStaff Admin account.');
        }
        if (code === 'auth/invalid-email') {
            throw new Error('Please enter a valid WatanStaff Admin email address.');
        }
        if (code === 'auth/too-many-requests') {
            throw new Error('Too many failed attempts. Please wait a minute and try again.');
        }
        throw err;
    }
};

export const disconnectWatanStaff = async () => {
    await signOut(watanstaffAuth);
};

export const getWatanStaffUser = () => watanstaffAuth.currentUser;

/** Matches WatanStaff timeRounding.js calcCalculatedMinutes */
const calcCalculatedMinutes = (clockIn, clockOut) => {
    const actualIn = parseDateSafe(clockIn);
    const actualOut = parseDateSafe(clockOut);
    if (!actualIn || !actualOut) return 0;

    const inExact = new Date(actualIn);
    const outExact = new Date(actualOut);
    inExact.setSeconds(0, 0);
    outExact.setSeconds(0, 0);

    const diff = Math.floor((outExact.getTime() - inExact.getTime()) / 60000);
    return Math.max(0, Math.min(diff, 1440));
};

const toLondonDateKey = (date) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/London',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(date);
    const get = (t) => parts.find(p => p.type === t)?.value || '00';
    return `${get('year')}-${get('month')}-${get('day')}`;
};

const normName = (v) => (v || '').toString().toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Fetch live payroll data from WatanStaff (`watanstaff-prod`) for a restaurant and date window.
 */
export const fetchWatanStaffPayroll = async ({
    isAllRestaurants = true,
    restaurantName = '',
    from,
    to,
    prevFrom,
    prevTo,
}) => {
    const user = await waitForWatanStaffAuthReady();
    if (!user) {
        return {
            connected: false,
            needsAuth: true,
            accountEmail: null,
            totalMembers: 0,
            totalHours: 0,
            totalPay: 0,
            prevTotalPay: 0,
            dailyPayrollMap: {},
            staffList: [],
            error: null,
        };
    }

    try {
        const qStart = prevFrom && prevFrom < from ? prevFrom : from;
        const [restSnap, staffSnap, attSnap] = await Promise.all([
            getDocs(collection(watanstaffDb, 'restaurants')),
            getDocs(collection(watanstaffDb, 'staff')),
            getDocs(query(
                collection(watanstaffDb, 'attendance'),
                where('clock_in', '>=', Timestamp.fromDate(new Date(qStart.getTime() - 4 * 3600000)))
            )),
        ]);

        const wsRestaurants = restSnap.docs.map(d => ({ id: d.id, ...d.data() }));
        const wsRestById = {};
        wsRestaurants.forEach(r => { wsRestById[String(r.id)] = r; });

        // Resolve matching WatanStaff restaurant ID(s)/name(s) for the selected CK restaurant
        const targetNorm = normName(restaurantName);
        let matchedWsRestIds = new Set();
        if (!isAllRestaurants && targetNorm) {
            wsRestaurants.forEach(r => {
                const rName = normName(r.restaurant_name || r.name);
                if (!rName) return;
                if (rName === targetNorm || rName.includes(targetNorm) || targetNorm.includes(rName)) {
                    matchedWsRestIds.add(String(r.id));
                }
            });
        }

        const staffMatchesFilter = (s) => {
            if (isAllRestaurants) return true;
            const sRestId = String(s.restaurant_id || '').trim();
            const sCreatedBy = String(s.created_by || '').trim();
            const sRestName = normName(s.restaurant_name || wsRestById[sRestId]?.restaurant_name || wsRestById[sCreatedBy]?.restaurant_name);
            if (matchedWsRestIds.has(sRestId) || matchedWsRestIds.has(sCreatedBy)) return true;
            if (sRestName && targetNorm && (sRestName === targetNorm || sRestName.includes(targetNorm) || targetNorm.includes(sRestName))) {
                return true;
            }
            return false;
        };

        const staffMap = {};
        staffSnap.docs.forEach(d => {
            const s = { id: d.id, ...d.data() };
            staffMap[d.id] = {
                ...s,
                hourly_rate: parseFloat(s.hourly_rate) || 0,
                resolved_restaurant: s.restaurant_name
                    || wsRestById[String(s.restaurant_id || '')]?.restaurant_name
                    || wsRestById[String(s.created_by || '')]?.restaurant_name
                    || 'Watan',
            };
        });

        let totalMins = 0;
        let totalPay = 0;
        let prevTotalPay = 0;
        const dailyPayrollMap = {};
        const perStaffAgg = {};

        attSnap.docs.forEach(d => {
            const r = d.data();
            if (!r.clock_in || !r.clock_out) return;
            if (r.location_out === 'System Auto-Logout' && (!r.edit_reason || String(r.edit_reason).trim() === '')) {
                return;
            }

            const staff = staffMap[r.staff_id];
            if (!staff || !staffMatchesFilter(staff)) return;

            const cin = parseDateSafe(r.clock_in);
            if (!cin) return;

            const mins = calcCalculatedMinutes(r.clock_in, r.clock_out);
            if (mins <= 0) return;

            const cost = (mins / 60) * staff.hourly_rate;

            if (cin >= from && cin <= to) {
                totalMins += mins;
                totalPay += cost;

                const dk = toLondonDateKey(cin);
                dailyPayrollMap[dk] = (dailyPayrollMap[dk] || 0) + cost;

                if (!perStaffAgg[staff.id]) {
                    perStaffAgg[staff.id] = {
                        id: staff.id,
                        name: staff.full_name || 'Unknown',
                        designation: staff.designation || 'Staff',
                        restaurant_name: staff.resolved_restaurant,
                        hourly_rate: staff.hourly_rate,
                        mins: 0,
                        cost: 0,
                        shifts: 0,
                    };
                }
                perStaffAgg[staff.id].mins += mins;
                perStaffAgg[staff.id].cost += cost;
                perStaffAgg[staff.id].shifts += 1;
            } else if (prevFrom && prevTo && cin >= prevFrom && cin <= prevTo) {
                prevTotalPay += cost;
            }
        });

        const staffList = Object.values(perStaffAgg)
            .map(st => ({
                ...st,
                hours: Math.round((st.mins / 60) * 10) / 10,
                cost: Math.round(st.cost * 100) / 100,
            }))
            .sort((a, b) => b.cost - a.cost);

        return {
            connected: true,
            needsAuth: false,
            accountEmail: user.email || '',
            totalMembers: staffList.length,
            totalHours: Math.round((totalMins / 60) * 10) / 10,
            totalPay: Math.round(totalPay * 100) / 100,
            prevTotalPay: Math.round(prevTotalPay * 100) / 100,
            dailyPayrollMap,
            staffList,
            error: null,
        };
    } catch (err) {
        console.error('WatanStaff payroll fetch error:', err);
        return {
            connected: true,
            needsAuth: err?.code === 'permission-denied',
            accountEmail: user?.email || '',
            totalMembers: 0,
            totalHours: 0,
            totalPay: 0,
            prevTotalPay: 0,
            dailyPayrollMap: {},
            staffList: [],
            error: err?.message || 'Failed to read WatanStaff payroll data',
        };
    }
};
