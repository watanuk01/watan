/**
 * User Service — Firebase operations for user management
 * Uses a secondary Firebase app instance to create auth users
 * without affecting the current admin session.
 */

import { initializeApp, deleteApp } from 'firebase/app';
import {
    getAuth,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    updatePassword,
    sendPasswordResetEmail,
} from 'firebase/auth';
import {
    collection,
    doc,
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    deleteDoc,
    query,
    orderBy,
    where,
    serverTimestamp,
} from 'firebase/firestore';
import { db } from '../firebase';
import { logAuditEvent } from './auditService';
import { cachedQuery, invalidateCache } from '../utils/queryCache';

// Firebase config for secondary app instance
const firebaseConfig = {
    apiKey: "AIzaSyC9jzSpsomTnfU5nJXx3hynQ94-wc924fE",
    authDomain: "watan-e8290.firebaseapp.com",
    projectId: "watan-e8290",
    storageBucket: "watan-e8290.firebasestorage.app",
    messagingSenderId: "759777665562",
    appId: "1:759777665562:web:c4a7827bd5223002bae7a3",
};

/**
 * Create a new user (Auth + Firestore)
 * Uses a secondary Firebase app so the admin stays logged in
 */
export const createUser = async (userData) => {
    const { email, password, name, role, phone, restaurant_id, restaurant_name } = userData;

    // Create secondary app to avoid signing out admin
    let secondaryApp;
    try {
        secondaryApp = initializeApp(firebaseConfig, `secondary-${Date.now()}`);
        const secondaryAuth = getAuth(secondaryApp);

        // Create user in Firebase Auth
        const credential = await createUserWithEmailAndPassword(secondaryAuth, email, password);
        const uid = credential.user.uid;

        // Sign out from secondary auth immediately
        await secondaryAuth.signOut();

        // Create user profile in Firestore
        const userDocRef = doc(db, 'users', uid);
        const profileData = {
            name,
            email,
            role,
            phone: phone || '',
            status: 'active',
            password, // Store password for admin visibility per requirements
            mask_recipes: Boolean(userData.mask_recipes),
            created_at: serverTimestamp(),
            updated_at: serverTimestamp(),
        };

        if (restaurant_id) {
            profileData.restaurant_id = restaurant_id;
            profileData.restaurant_name = restaurant_name || '';
        }

        await setDoc(userDocRef, profileData);
        invalidateCache('users', 'analytics');

        await logAuditEvent({
            action: 'user_created',
            category: 'user_management',
            module: 'users',
            entity_type: 'user',
            entity_id: uid,
            entity_label: `${name} (${email})`,
            new_status: 'active',
            status_changed: true,
            details: `Created user ${name} with role "${getRoleLabel(role)}"`,
            metadata: { role, email, restaurant_name: restaurant_name || '' },
        });

        return { uid, ...profileData };
    } finally {
        // Clean up secondary app
        if (secondaryApp) {
            await deleteApp(secondaryApp);
        }
    }
};

/**
 * Get all users from Firestore
 */
export const getAllUsers = () => cachedQuery('users:all', async () => {
    const usersRef = collection(db, 'users');
    const q = query(usersRef, orderBy('created_at', 'desc'));
    const snapshot = await getDocs(q);

    return snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        created_at: doc.data().created_at?.toDate?.() || null,
        updated_at: doc.data().updated_at?.toDate?.() || null,
        last_login_at: doc.data().last_login_at?.toDate?.() || null,
    }));
}, { ttlMs: 60000 });

/**
 * Get a single user by UID
 */
export const getUserById = async (uid) => {
    const userDoc = await getDoc(doc(db, 'users', uid));
    if (!userDoc.exists()) return null;
    return {
        id: userDoc.id,
        ...userDoc.data(),
        created_at: userDoc.data().created_at?.toDate?.() || null,
        updated_at: userDoc.data().updated_at?.toDate?.() || null,
    };
};

/**
 * Update user profile in Firestore
 */
export const updateUser = async (uid, updates) => {
    const userRef = doc(db, 'users', uid);
    const prevSnap = await getDoc(userRef);
    const prevData = prevSnap.exists() ? prevSnap.data() : {};

    const updateData = {
        ...updates,
        updated_at: serverTimestamp(),
    };

    // Remove undefined values
    Object.keys(updateData).forEach(key => {
        if (updateData[key] === undefined) delete updateData[key];
    });

    await updateDoc(userRef, updateData);
    invalidateCache('users', 'analytics');

    const statusChanged = updates.status && updates.status !== prevData.status;
    const roleChanged = updates.role && updates.role !== prevData.role;
    const targetName = updates.name || prevData.name || prevData.email || uid;

    await logAuditEvent({
        action: statusChanged ? 'user_status_changed' : (roleChanged ? 'user_role_changed' : 'user_updated'),
        category: 'user_management',
        module: 'users',
        entity_type: 'user',
        entity_id: uid,
        entity_label: targetName,
        old_status: statusChanged ? (prevData.status || 'active') : null,
        new_status: statusChanged ? updates.status : null,
        status_changed: Boolean(statusChanged),
        details: roleChanged
            ? `Changed role for ${targetName} from "${getRoleLabel(prevData.role)}" to "${getRoleLabel(updates.role)}"`
            : statusChanged
                ? `Changed status for ${targetName} from "${prevData.status || 'active'}" to "${updates.status}"`
                : `Updated profile details for ${targetName}`,
        metadata: {
            updated_fields: Object.keys(updates),
            previous_role: prevData.role || null,
            new_role: updates.role || prevData.role || null,
        },
    });

    return { id: uid, ...updateData };
};

/**
 * Delete user profile from Firestore
 * Note: Firebase Auth deletion requires Admin SDK (Cloud Function)
 * For now, we mark the user as 'disabled' in Firestore
 */
export const disableUser = async (uid) => {
    const userRef = doc(db, 'users', uid);
    const prevSnap = await getDoc(userRef);
    const prevData = prevSnap.exists() ? prevSnap.data() : {};

    await updateDoc(userRef, {
        status: 'disabled',
        status_changed_at: serverTimestamp(),
        updated_at: serverTimestamp(),
    });
    invalidateCache('users');

    await logAuditEvent({
        action: 'user_disabled',
        category: 'user_management',
        module: 'users',
        entity_type: 'user',
        entity_id: uid,
        entity_label: prevData.name || prevData.email || uid,
        old_status: prevData.status || 'active',
        new_status: 'disabled',
        status_changed: true,
        details: `Disabled user account ${prevData.name || prevData.email || uid}`,
    });
};

export const enableUser = async (uid) => {
    const userRef = doc(db, 'users', uid);
    const prevSnap = await getDoc(userRef);
    const prevData = prevSnap.exists() ? prevSnap.data() : {};

    await updateDoc(userRef, {
        status: 'active',
        status_changed_at: serverTimestamp(),
        updated_at: serverTimestamp(),
    });
    invalidateCache('users');

    await logAuditEvent({
        action: 'user_enabled',
        category: 'user_management',
        module: 'users',
        entity_type: 'user',
        entity_id: uid,
        entity_label: prevData.name || prevData.email || uid,
        old_status: prevData.status || 'disabled',
        new_status: 'active',
        status_changed: true,
        details: `Enabled user account ${prevData.name || prevData.email || uid}`,
    });
};

export const setUserMaskRecipes = async (uid, maskRecipes) => {
    const userRef = doc(db, 'users', uid);
    const prevSnap = await getDoc(userRef);
    const prevData = prevSnap.exists() ? prevSnap.data() : {};
    const nextVal = Boolean(maskRecipes);

    await updateDoc(userRef, {
        mask_recipes: nextVal,
        updated_at: serverTimestamp(),
    });
    invalidateCache('users');

    await logAuditEvent({
        action: 'user_recipe_mask_updated',
        category: 'access_control',
        module: 'access_control',
        entity_type: 'user',
        entity_id: uid,
        entity_label: prevData.name || prevData.email || uid,
        old_status: prevData.mask_recipes ? 'masked' : 'visible',
        new_status: nextVal ? 'masked' : 'visible',
        status_changed: true,
        details: `${nextVal ? 'Masked' : 'Unmasked'} recipes & ingredients for ${prevData.name || prevData.email || uid}`,
    });

    return nextVal;
};

/**
 * Permanently delete user from Firestore
 * Note: Auth account remains (requires Admin SDK to delete)
 */
export const deleteUserDoc = async (uid) => {
    const userRef = doc(db, 'users', uid);
    const prevSnap = await getDoc(userRef);
    const prevData = prevSnap.exists() ? prevSnap.data() : {};

    await deleteDoc(userRef);
    invalidateCache('users', 'analytics');

    await logAuditEvent({
        action: 'user_deleted',
        category: 'user_management',
        module: 'users',
        entity_type: 'user',
        entity_id: uid,
        entity_label: prevData.name || prevData.email || uid,
        old_status: prevData.status || 'active',
        new_status: 'deleted',
        status_changed: true,
        details: `Deleted user profile ${prevData.name || prevData.email || uid} (${prevData.role || 'unknown'})`,
    });
};

/**
 * Get users by role
 */
export const getUsersByRole = async (role) => {
    const usersRef = collection(db, 'users');
    const q = query(usersRef, where('role', '==', role));
    const snapshot = await getDocs(q);

    return snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data(),
        created_at: doc.data().created_at?.toDate?.() || null,
        updated_at: doc.data().updated_at?.toDate?.() || null,
    }));
};

/**
 * Role labels for display
 */
export const ROLE_OPTIONS = [
    { value: 'super_admin', label: 'Super Admin' },
    { value: 'admin', label: 'Admin' },
    { value: 'ck_staff', label: 'Central Kitchen Staff' },
    { value: 'chef', label: 'Chef' },
    { value: 'butcher', label: 'Butcher' },
    { value: 'restaurant_manager', label: 'Restaurant Manager (Managed)' },
    { value: 'restaurant_manager_non_managed', label: 'Restaurant Manager (Non-Managed)' },
    { value: 'delivery_partner', label: 'Delivery Partner' },
];

export const getRoleLabel = (role) => {
    const found = ROLE_OPTIONS.find(r => r.value === role);
    return found ? found.label : role;
};

/**
 * Reset User Password
 * Uses the secondary app trick to login as the user, change their password, and update Firestore
 */
export const resetUserPassword = async (uid, email, currentPassword, newPassword) => {
    let secondaryApp;
    try {
        secondaryApp = initializeApp(firebaseConfig, `secondary-${Date.now()}`);
        const secondaryAuth = getAuth(secondaryApp);

        // 1. Log in the secondary instance as the target user using their current known password
        const credential = await signInWithEmailAndPassword(secondaryAuth, email, currentPassword);

        // 2. Change their auth password
        await updatePassword(credential.user, newPassword);

        // 3. Sign out of secondary instance
        await secondaryAuth.signOut();

        // 4. Update the password stored in Firestore so admins can continue to see it
        const userRef = doc(db, 'users', uid);
        const snap = await getDoc(userRef);
        const targetData = snap.exists() ? snap.data() : {};

        await updateDoc(userRef, {
            password: newPassword,
            password_updated_at: serverTimestamp(),
            updated_at: serverTimestamp(),
        });

        await logAuditEvent({
            action: 'password_updated',
            category: 'security',
            module: 'access_control',
            entity_type: 'user',
            entity_id: uid,
            entity_label: targetData.name || email,
            details: `Password updated for ${targetData.name || email} (${email})`,
        });

    } finally {
        if (secondaryApp) {
            await deleteApp(secondaryApp);
        }
    }
};

/**
 * Send Password Reset Email (Fallback for Legacy Users)
 */
export const sendResetEmailToUser = async (email) => {
    const auth = getAuth();
    await sendPasswordResetEmail(auth, email);
};
