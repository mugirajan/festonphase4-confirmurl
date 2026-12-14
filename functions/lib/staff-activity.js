'use strict';

/**
 * Staff activity (2026-12-14): a record of what each Team & Access login
 * changed in the Feston admin portal.
 *
 * The portal notices when a staff login presses a button that changes
 * something and what the page answered ("Installer company added."), and
 * posts that here. It is written with admin credentials so that
 *   • WHO did it comes from the verified ID token, never from the request, and
 *   • a staff login can add to the record but can neither read nor alter it.
 *
 *   op "record" — any Feston-side login, a Feston admin included (asked for 2026-12-14): `{ path, page, section, action, detail, result, confirmed }`
 *   op "list"   — Feston admins only: `{ uid?, fromMs?, toMs?, order?, limit? }`
 *
 * A Feston admin's own changes are not recorded here (the call is accepted and
 * skipped): this is the record of what staff did with the access they were given.
 *
 * Collection: `staff_activity`. `atMs` is the server's clock and is what the
 * list is filtered and sorted by — one field, so no composite index is needed;
 * the per-person filter is applied in memory.
 */

const COLLECTION = 'staff_activity';

const GOVERNED_ROLE_LABELS = {
    staff: 'Staff',
    engineers: 'Engineers',
    crm: 'CRM',
    'regions-head': 'Region Head',
    agents: 'Region Service Engineer',
    'otp-auditor': 'OTP Audit',
    'consent-agent': 'Consent Callbacks',
    'rewards-manager': 'Reward Points',
    'installer-manager': 'Installer Onboarding',
};
const COMPANY_SIDE_ROLES = new Set(['company-admin', 'installer']);

/** How many rows one `list` reads from the database, and returns, at most. */
const READ_CAP = 2000;
const DEFAULT_LIMIT = 300;
const MAX_LIMIT = 1000;

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const clip = (v, max) => str(v).replace(/\s+/g, ' ').slice(0, max);
const reply = (status, body) => ({ status, body });

async function callerFrom({ auth, firestore, authorization, logger }) {
    const bearer = /^Bearer\s+(.+)$/i.exec(str(authorization));
    if (!bearer) return null;
    let uid = '';
    try {
        const decoded = await auth.verifyIdToken(bearer[1]);
        uid = str(decoded && decoded.uid);
    } catch (error) {
        if (logger) logger.warn('staff-activity: token verification failed', error && error.message);
        return null;
    }
    if (!uid) return null;
    const snap = await firestore.collection('admins').doc(uid).get();
    if (!snap.exists) return null;
    const d = snap.data() || {};
    const role = str(d.role).toLowerCase();
    const kind = COMPANY_SIDE_ROLES.has(role) ? 'company' : GOVERNED_ROLE_LABELS[role] ? 'staff' : 'admin';
    return { uid, kind, role, roleLabel: GOVERNED_ROLE_LABELS[role] || (kind === 'admin' ? 'Feston Admin' : ''), name: str(d.name) || str(d.email) || uid, email: str(d.email) };
}

/**
 * @param auth, firestore  firebase-admin handles
 * @param authorization    the request's Authorization header (`Bearer <ID token>`)
 * @param body             `{ op, ... }`
 * @param now              () => milliseconds, for tests
 * @returns `{ status, body }` for the HTTP response
 */
async function staffActivity({ auth, firestore, authorization, body, now = () => Date.now(), logger }) {
    const caller = await callerFrom({ auth, firestore, authorization, logger });
    if (!caller) return reply(401, { status: 'unauthenticated', message: 'Sign in again to continue.' });

    const b = body && typeof body === 'object' ? body : {};
    const op = str(b.op).toLowerCase();
    const col = firestore.collection(COLLECTION);

    if (op === 'record') {
        if (caller.kind === 'company') return reply(403, { status: 'forbidden' });
        const action = clip(b.action, 120);
        const result = clip(b.result, 300);
        if (!action && !result) return reply(400, { status: 'bad-request', message: 'Nothing to record.' });
        const atMs = now();
        const entry = {
            uid: caller.uid,
            name: caller.name,
            email: caller.email,
            role: caller.role,
            roleLabel: caller.roleLabel,
            path: clip(b.path, 200),
            page: clip(b.page, 120),
            section: clip(b.section, 80),
            action,
            detail: clip(b.detail, 300),
            result,
            // True when the page itself said the change went through.
            confirmed: b.confirmed === true,
            atMs,
            at: new Date(atMs),
        };
        await col.add(entry);
        return reply(200, { status: 'recorded' });
    }

    if (op === 'list') {
        if (caller.kind !== 'admin') return reply(403, { status: 'forbidden', message: 'Only a Feston admin can read staff activity.' });
        const uid = str(b.uid);
        const fromMs = Number.isFinite(Number(b.fromMs)) && Number(b.fromMs) > 0 ? Number(b.fromMs) : 0;
        const toMs = Number.isFinite(Number(b.toMs)) && Number(b.toMs) > 0 ? Number(b.toMs) : 0;
        const order = str(b.order).toLowerCase() === 'asc' ? 'asc' : 'desc';
        const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(Number(b.limit)) || DEFAULT_LIMIT));

        let q = col;
        if (fromMs) q = q.where('atMs', '>=', fromMs);
        if (toMs) q = q.where('atMs', '<', toMs);
        const snap = await q.orderBy('atMs', order).limit(READ_CAP).get();
        const all = snap.docs.map((d) => ({ id: d.id, ...(d.data() || {}) })).filter((e) => !uid || e.uid === uid);
        const entries = all.slice(0, limit).map((e) => ({
            id: e.id,
            uid: str(e.uid),
            name: str(e.name),
            email: str(e.email),
            roleLabel: str(e.roleLabel),
            path: str(e.path),
            page: str(e.page),
            section: str(e.section),
            action: str(e.action),
            detail: str(e.detail),
            result: str(e.result),
            confirmed: e.confirmed === true,
            atMs: Number(e.atMs) || 0,
        }));
        // `more`: the filter matched more than was sent, or the read hit its cap.
        return reply(200, { status: 'ok', entries, more: all.length > limit || snap.docs.length >= READ_CAP });
    }

    return reply(400, { status: 'bad-request', message: 'Unknown op.' });
}

module.exports = { staffActivity, COLLECTION };
