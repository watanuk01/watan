import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import {
    signInWithEmailAndPassword,
    signOut,
    sendPasswordResetEmail,
    onAuthStateChanged,
} from 'firebase/auth';
import { doc, getDoc, updateDoc, onSnapshot, serverTimestamp } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { setAuditActor, logAuditEvent } from '../services/auditService';
import {
    subscribeToRolePermissions,
    resolveEffectivePermissions,
    SUPER_ADMIN_ONLY_MODULES,
} from '../services/accessControlService';

const AuthContext = createContext(null);

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};

export const AuthProvider = ({ children }) => {
    const [currentUser, setCurrentUser] = useState(null);
    const [userProfile, setUserProfile] = useState(null);
    const [rolePermissions, setRolePermissions] = useState({});
    const [loading, setLoading] = useState(true);

    // Subscribe to role permissions matrix only after Firebase Auth has a signed-in user;
    // subscribing before auth fails with permission-denied and leaves fallback defaults stuck.
    useEffect(() => {
        if (!currentUser?.uid) {
            setRolePermissions({});
            return undefined;
        }
        const unsub = subscribeToRolePermissions((matrix) => {
            setRolePermissions(matrix || {});
        });
        return () => unsub && unsub();
    }, [currentUser?.uid]);

    // Keep audit actor synced with userProfile
    useEffect(() => {
        setAuditActor(userProfile);
    }, [userProfile]);

    useEffect(() => {
        let userDocUnsub = null;

        const authUnsub = onAuthStateChanged(auth, async (user) => {
            if (userDocUnsub) {
                userDocUnsub();
                userDocUnsub = null;
            }

            setCurrentUser(user);
            if (user) {
                const userRef = doc(db, 'users', user.uid);
                try {
                    const userDoc = await getDoc(userRef);
                    if (userDoc.exists()) {
                        const data = userDoc.data();
                        if (data.status === 'disabled') {
                            await signOut(auth);
                            setUserProfile(null);
                            setLoading(false);
                            return;
                        }
                        setUserProfile({ id: user.uid, ...data });
                    } else {
                        setUserProfile({
                            id: user.uid,
                            email: user.email,
                            name: user.displayName || 'User',
                            role: 'restaurant_manager',
                        });
                    }

                    // Listen for live profile/permission overrides for the active user
                    userDocUnsub = onSnapshot(userRef, (snap) => {
                        if (snap.exists()) {
                            const liveData = snap.data();
                            if (liveData.status === 'disabled') {
                                signOut(auth);
                                setUserProfile(null);
                                return;
                            }
                            setUserProfile({ id: snap.id, ...liveData });
                        }
                    });
                } catch (error) {
                    console.error('Error fetching user profile:', error);
                    setUserProfile({
                        id: user.uid,
                        email: user.email,
                        name: user.displayName || 'User',
                        role: 'restaurant_manager',
                    });
                }
            } else {
                setUserProfile(null);
            }
            setLoading(false);
        });

        return () => {
            if (userDocUnsub) userDocUnsub();
            authUnsub();
        };
    }, []);

    const login = async (email, password) => {
        const result = await signInWithEmailAndPassword(auth, email, password);
        const uid = result.user.uid;
        try {
            const userRef = doc(db, 'users', uid);
            const snap = await getDoc(userRef);
            if (snap.exists()) {
                const data = snap.data();
                if (data.status === 'disabled') {
                    await signOut(auth);
                    const disabledErr = new Error('This account has been disabled');
                    disabledErr.code = 'auth/user-disabled';
                    throw disabledErr;
                }
                const profile = { id: uid, ...data };
                setAuditActor(profile);
                await updateDoc(userRef, {
                    last_login_at: serverTimestamp(),
                });
                await logAuditEvent({
                    action: 'user_login',
                    category: 'auth',
                    module: 'auth',
                    entity_type: 'user',
                    entity_id: uid,
                    entity_label: profile.name || profile.email || email,
                    details: `Signed in as ${profile.name || email} (${profile.role})`,
                    actor: profile,
                });
            }
        } catch (err) {
            if (err.code === 'auth/user-disabled') throw err;
            console.warn('Post-login profile tracking warning:', err);
        }
        return result;
    };

    const logout = async () => {
        if (userProfile) {
            await logAuditEvent({
                action: 'user_logout',
                category: 'auth',
                module: 'auth',
                entity_type: 'user',
                entity_id: userProfile.id,
                entity_label: userProfile.name || userProfile.email,
                details: `Signed out (${userProfile.role})`,
                actor: userProfile,
            });
        }
        await signOut(auth);
        setUserProfile(null);
        setAuditActor(null);
    };

    const resetPassword = async (email) => {
        await sendPasswordResetEmail(auth, email);
    };

    const hasRole = (roles) => {
        if (!userProfile) return false;
        if (typeof roles === 'string') return userProfile.role === roles;
        return roles.includes(userProfile.role);
    };

    const effectivePermissions = useMemo(
        () => resolveEffectivePermissions(userProfile, rolePermissions),
        [userProfile, rolePermissions]
    );

    const maskRecipes = Boolean(
        userProfile?.mask_recipes && userProfile?.role !== 'super_admin'
    );

    const isSuperAdmin = () => hasRole('super_admin');
    const isAdmin = () => hasRole(['admin', 'super_admin']);
    const isCKStaff = () => hasRole(['admin', 'super_admin', 'ck_staff']);
    const isChef = () => hasRole('chef');
    const isButcher = () => hasRole('butcher');
    const isRestaurantManager = () => hasRole(['restaurant_manager', 'restaurant_manager_non_managed']);
    const isDeliveryPartner = () => hasRole('delivery_partner');

    const canAccessModule = useCallback((moduleKey) => {
        if (!userProfile) return false;
        const role = userProfile.role;
        if (role === 'super_admin') return true;
        // Hard lock: admin and all other non-super_admin roles never access super_admin-only modules
        if (SUPER_ADMIN_ONLY_MODULES.includes(moduleKey)) return false;
        return Boolean(effectivePermissions?.[moduleKey]?.enabled);
    }, [userProfile, effectivePermissions]);

    const hasPermission = useCallback((moduleKey, action = 'view') => {
        if (!userProfile) return false;
        const role = userProfile.role;
        if (role === 'super_admin') return true;
        if (SUPER_ADMIN_ONLY_MODULES.includes(moduleKey)) return false;
        const mod = effectivePermissions?.[moduleKey];
        if (!mod?.enabled) return false;
        return Boolean(mod[action]);
    }, [userProfile, effectivePermissions]);

    const value = {
        currentUser,
        userProfile,
        rolePermissions,
        effectivePermissions,
        loading,
        login,
        logout,
        resetPassword,
        hasRole,
        isSuperAdmin,
        isAdmin,
        isCKStaff,
        isChef,
        isButcher,
        isRestaurantManager,
        isDeliveryPartner,
        canAccessModule,
        hasPermission,
        maskRecipes,
    };

    return (
        <AuthContext.Provider value={value}>
            {children}
        </AuthContext.Provider>
    );
};

export default AuthContext;
