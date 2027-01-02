/**
 * Audit Service — Centralized Audit Trail & Status Change Tracking
 *
 * Stores immutable audit events in Firestore `audit_logs` collection,
 * capturing WHO changed WHAT status, when, from which role, and details.
 */

import {
    collection,
    addDoc,
    getDocs,
    query,
    orderBy,
    limit,
    serverTimestamp,
} from 'firebase/firestore';
import { auth, db } from '../firebase';

const AUDIT_LOGS = 'audit_logs';

// Module-level cached actor populated by AuthContext whenever userProfile updates
let currentActorProfile = null;

export const setAuditActor = (profile) => {
    currentActorProfile = profile || null;
};

const ROLE_LABELS_MAP = {
    super_admin: 'Super Admin',
    admin: 'Admin',
    ck_staff: 'Central Kitchen Staff',
    chef: 'Chef',
    butcher: 'Butcher',
    restaurant_manager: 'Restaurant Manager (Managed)',
    restaurant_manager_non_managed: 'Restaurant Manager (Non-Managed)',
    delivery_partner: 'Delivery Partner',
};

export const getCurrentActor = (overrideActor = null) => {
    const src = overrideActor || currentActorProfile;
    const fbUser = auth.currentUser;
    const role = src?.role || 'system';
    return {
        actor_id: src?.id || src?.uid || fbUser?.uid || 'system',
        actor_name: src?.name || src?.displayName || fbUser?.displayName || fbUser?.email || 'System',
        actor_email: src?.email || fbUser?.email || '',
        actor_role: role,
        actor_role_label: ROLE_LABELS_MAP[role] || role,
    };
};

/**
 * Record an audit log entry in Firestore.
 * Safe: never throws so it won't block primary business operations.
 */
export const logAuditEvent = async ({
    action,
    category = 'general',
    module = 'system',
    entity_type = '',
    entity_id = '',
    entity_label = '',
    old_status = null,
    new_status = null,
    status_changed = false,
    details = '',
    metadata = null,
    actor = null,
}) => {
    try {
        const actorInfo = getCurrentActor(actor);
        const isStatusChange = Boolean(
            status_changed || (old_status !== null && old_status !== undefined) || (new_status !== null && new_status !== undefined)
        );

        const entry = {
            action: action || (isStatusChange ? 'status_changed' : 'updated'),
            category,
            module,
            entity_type,
            entity_id: entity_id || '',
            entity_label: entity_label || entity_id || '',
            old_status: old_status ?? null,
            new_status: new_status ?? null,
            status_changed: isStatusChange,
            details: details || '',
            metadata: metadata || null,
            ...actorInfo,
            created_at: serverTimestamp(),
            created_at_iso: new Date().toISOString(),
        };

        // Fire-and-forget audit write so interactive UI buttons update instantaneously
        addDoc(collection(db, AUDIT_LOGS), entry).catch((err) => {
            console.warn('Audit log write failed:', err);
        });
        return entry;
    } catch (err) {
        console.warn('Audit log write failed:', err);
        return null;
    }
};

/**
 * Fetch recent audit logs ordered newest first.
 * Uses single-field orderBy so no composite Firestore index is required.
 */
export const getAuditLogs = async (maxResults = 500) => {
    const q = query(
        collection(db, AUDIT_LOGS),
        orderBy('created_at', 'desc'),
        limit(maxResults)
    );
    const snap = await getDocs(q);
    return snap.docs.map(d => {
        const data = d.data();
        const createdAt = data.created_at?.toDate?.()
            || (data.created_at_iso ? new Date(data.created_at_iso) : null);
        return {
            id: d.id,
            ...data,
            created_at: createdAt,
        };
    });
};
