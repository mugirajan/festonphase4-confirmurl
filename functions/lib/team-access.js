'use strict';

/**
 * Team & Access for the Feston admin portal (2026-12-14).
 *
 * The portal's "Team & Access" page is where a Feston admin gives staff a
 * login and decides which sections of the portal each of them may CHANGE.
 * Every staff login can open every page; a page outside the ticked sections is
 * view only for them. A Feston admin changes everything.
 *
 * This file is the part that needs admin credentials: making and removing the
 * Firebase Auth account, switching it off and on, setting a password, and
 * writing `admins/{uid}.sections`. The caller must be a Feston admin — checked
 * here from the ID token, whatever the page shows.
 *
 *   op "list"    — every staff login this page governs
 *   op "create"  — { name, email, password, sections }
 *   op "update"  — { uid, sections }
 *   op "status"  — { uid, status: 'active' | 'disabled' }
 *   op "reset"   — { uid, password }
 *   op "remove"  — { uid }
 *   op "sections"        — the sections a Feston admin added on the page
 *   op "section-add"     — { label, slug }: a new tick-box for one page of the portal
 *   op "section-remove"  — { id }
 *
 * Who is governed: every `admins` document that is neither a Feston admin
 * (blank / `admin` / unrecognised role) nor a company-side login
 * (`company-admin`, `installer`). Those two groups are never listed and can
 * never be changed from here.
 *
 * SECTIONS mirrors `TEAM_SECTIONS` in the portal
 * (feston-care/src/app/components/auths/team-sections.ts). Keep the ids in step.
 */

const SECTION_IDS = [
    'products',
    'serial-number',
    'quick-registration',
    'batch-register',
    'generate-certificate',
    'generate-test-certificate',
    'certificate-registry',
    'customers',
    'extended-warranty',
    'videos',
    'installer-company',
    'points-claims',
    'redemptions',
    'points-config',
    // Consent Callbacks and OTP Audit are one tick on the page.
    'consent-otp',
];

/**
 * Sections a Feston admin adds on the page (2026-12-14): a menu name and the
 * page it stands for. The id carries the page, `page:components/tickets`, so a
 * staff login's own `sections` list is enough for the portal to know which
 * page it unlocks. The names live in `app_config/team_sections`.
 *
 * These unlock the SCREEN only: the Firestore rules know nothing about them.
 */
const CUSTOM_PREFIX = 'page:';
const CUSTOM_ID_RE = /^page:[a-z0-9][a-z0-9/_-]{0,118}$/;
const CUSTOM_DOC = ['app_config', 'team_sections'];
const MAX_CUSTOM = 60;
/** Pages that stay with Feston admins whatever is ticked. */
const NEVER_PATHS = ['components/admin', 'components/team-access', 'components/staff-activity'];

/** "/Components/Tickets/" or "tickets" → "components/tickets"; '' when unusable. */
function pagePath(slug) {
    let p = String(slug || '')
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\/[^/]+/, '')
        .split(/[?#]/)[0]
        .replace(/^\/+|\/+$/g, '');
    if (!p) return '';
    // The portal's pages live under components/; a bare name means one of them.
    if (!p.includes('/')) p = `components/${p}`;
    return CUSTOM_ID_RE.test(CUSTOM_PREFIX + p) ? p : '';
}

/** The role a login made on Team & Access is given. */
const STAFF_ROLE = 'staff';

/** What the four older "one job" logins may change until someone edits their access. */
const DEFAULT_SECTIONS = {
    'otp-auditor': ['consent-otp'],
    'consent-agent': ['consent-otp'],
    'rewards-manager': ['points-claims', 'redemptions', 'points-config'],
    'installer-manager': ['installer-company'],
};

const ROLE_LABELS = {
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

/** Roles this page governs. Anything not here and not company-side is a Feston admin. */
const GOVERNED_ROLES = new Set(Object.keys(ROLE_LABELS));
const COMPANY_SIDE_ROLES = new Set(['company-admin', 'installer']);

const MIN_PASSWORD = 10;

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const roleOf = (data) => str(data && data.role).toLowerCase();
const reply = (status, body) => ({ status, body });
const bad = (message) => reply(400, { status: 'bad-request', message });

const isFestonAdminRole = (role) => !GOVERNED_ROLES.has(role) && !COMPANY_SIDE_ROLES.has(role);

/** Keeps only real section ids, in catalogue order, without duplicates. */
function normaliseSections(values) {
    const wanted = new Set(Array.isArray(values) ? values.map((v) => String(v)) : []);
    const custom = [...wanted].filter((id) => CUSTOM_ID_RE.test(id)).sort();
    return [...SECTION_IDS.filter((id) => wanted.has(id)), ...custom];
}

/** The sections a login may change right now: its own list, else its role's default. */
function effectiveSections(data) {
    if (Array.isArray(data && data.sections)) return normaliseSections(data.sections);
    return normaliseSections(DEFAULT_SECTIONS[roleOf(data)] || []);
}

/** Whether a staff document may change things in `sectionId`. For other actions of this service. */
function mayEditSection(data, sectionId) {
    const role = roleOf(data);
    if (COMPANY_SIDE_ROLES.has(role)) return false;
    if (isFestonAdminRole(role)) return true;
    return effectiveSections(data).includes(sectionId);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function credentialMail({ name, email, password, signInUrl, reason }) {
    const what = reason === 'reset' ? 'Your password for the Feston admin panel was changed.' : 'A login has been created for you on the Feston admin panel.';
    const lines = [`Hello ${name},`, '', what, '', ...(signInUrl ? [`Sign in: ${signInUrl}`] : []), `Email: ${email}`, `Password: ${password}`, '', 'Please change this password after signing in.'];
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1f2937;line-height:1.6">${lines
        .map((l) => (l ? `<div>${esc(l)}</div>` : '<div>&nbsp;</div>'))
        .join('')}</div>`;
    return { text: lines.join('\n'), html };
}

/**
 * @param auth           firebase-admin Auth
 * @param firestore      firebase-admin Firestore
 * @param authorization  the request's Authorization header (`Bearer <ID token>`)
 * @param body           `{ op, ... }` — see the list at the top of this file
 * @param mail           optional `{ transport, from }`; credentials are emailed when present
 * @param origin         the portal's address, for the sign-in line of that email
 * @param serverTimestamp  () => a Firestore server timestamp
 * @returns `{ status, body }` for the HTTP response
 */
async function teamAccess({ auth, firestore, authorization, body, mail, origin, serverTimestamp, logger }) {
    const log = logger || console;
    const stamp = typeof serverTimestamp === 'function' ? serverTimestamp : () => new Date();
    const admins = firestore.collection('admins');

    // ── who is asking ───────────────────────────────────────────────────────
    const bearer = /^Bearer\s+(.+)$/i.exec(str(authorization));
    if (!bearer) return reply(401, { status: 'unauthenticated', message: 'Sign in again to continue.' });
    let callerUid = '';
    try {
        const decoded = await auth.verifyIdToken(bearer[1]);
        callerUid = str(decoded && decoded.uid);
    } catch (error) {
        log.warn('team-access: token verification failed', error && error.message);
    }
    if (!callerUid) return reply(401, { status: 'unauthenticated', message: 'Sign in again to continue.' });
    const callerSnap = await admins.doc(callerUid).get();
    // No staff record at all is NOT an admin: blank-means-admin only holds for
    // an account that has an admins document.
    if (!callerSnap.exists || !isFestonAdminRole(roleOf(callerSnap.data()))) {
        return reply(403, { status: 'forbidden', message: 'Only a Feston admin can manage Team & Access.' });
    }
    const callerName = str(callerSnap.data().name) || str(callerSnap.data().email) || callerUid;

    const b = body && typeof body === 'object' ? body : {};
    const op = str(b.op).toLowerCase();

    const sendCredentials = async ({ name, email, password, reason }) => {
        if (!mail || !mail.transport) return { emailed: false, mailConfigured: false };
        const signInUrl = /^https?:\/\/[^\s]+$/i.test(str(origin)) ? str(origin) : '';
        const { text, html } = credentialMail({ name, email, password, signInUrl, reason });
        try {
            await mail.transport.sendMail({
                from: mail.from,
                to: email,
                subject: reason === 'reset' ? 'Your Feston admin panel password was changed' : 'Your Feston admin panel login',
                text,
                html,
            });
            return { emailed: true, mailConfigured: true };
        } catch (error) {
            log.warn('team-access: credential email failed', error && error.message);
            return { emailed: false, mailConfigured: true, emailError: 'The email could not be sent.' };
        }
    };

    /** The governed staff document for `uid`, or a refusal. */
    const target = async (uidRaw) => {
        const uid = str(uidRaw);
        if (!uid) return { error: bad('uid is required.') };
        if (uid === callerUid) return { error: bad('You cannot change your own login here.') };
        const snap = await admins.doc(uid).get();
        if (!snap.exists) return { error: reply(404, { status: 'not-found', message: 'That login no longer exists.' }) };
        const data = snap.data() || {};
        if (!GOVERNED_ROLES.has(roleOf(data))) {
            return { error: reply(403, { status: 'forbidden', message: 'That login is not managed on Team & Access.' }) };
        }
        return { uid, data, ref: admins.doc(uid) };
    };

    // ── sections a Feston admin added ───────────────────────────────────────
    const customRef = firestore.collection(CUSTOM_DOC[0]).doc(CUSTOM_DOC[1]);
    const readCustom = async () => {
        const snap = await customRef.get();
        const list = snap.exists && Array.isArray((snap.data() || {}).custom) ? snap.data().custom : [];
        return list.filter((c) => c && CUSTOM_ID_RE.test(str(c.id)) && str(c.label)).map((c) => ({ id: str(c.id), label: str(c.label), path: str(c.id).slice(CUSTOM_PREFIX.length) }));
    };

    if (op === 'sections') return reply(200, { status: 'ok', customSections: await readCustom() });

    if (op === 'section-add') {
        const label = str(b.label).replace(/\s+/g, ' ').slice(0, 60);
        if (!label) return bad('Give the menu a name.');
        const path = pagePath(b.slug);
        if (!path) return bad('Give the page slug as it shows in the address bar, for example components/tickets. Letters, numbers, - and / only.');
        if (NEVER_PATHS.some((n) => path === n || path.startsWith(n + '/'))) return bad('That page cannot be given out. Three menus stay with Feston admins only: Admin, Team & Access and Staff Activity.');
        const custom = await readCustom();
        const id = CUSTOM_PREFIX + path;
        if (custom.some((c) => c.id === id)) return reply(409, { status: 'exists', message: 'A section for that page already exists.' });
        if (custom.some((c) => c.label.toLowerCase() === label.toLowerCase()) ) return reply(409, { status: 'exists', message: 'A section with that name already exists.' });
        if (custom.length >= MAX_CUSTOM) return bad('There are too many added sections. Remove one first.');
        const next = [...custom, { id, label, path }];
        await customRef.set({ custom: next, updatedBy: callerUid, updatedByName: callerName, updatedAt: stamp() }, { merge: true });
        return reply(200, { status: 'added', section: { id, label, path }, customSections: next });
    }

    if (op === 'section-remove') {
        const id = str(b.id);
        const custom = await readCustom();
        if (!custom.some((c) => c.id === id)) return reply(404, { status: 'not-found', message: 'That section no longer exists.' });
        const next = custom.filter((c) => c.id !== id);
        await customRef.set({ custom: next, updatedBy: callerUid, updatedByName: callerName, updatedAt: stamp() }, { merge: true });
        // Take the tick away from everyone who had it, so it cannot come back with a re-add.
        const all = await admins.get();
        for (const d of all.docs) {
            const data = d.data() || {};
            if (Array.isArray(data.sections) && data.sections.includes(id)) {
                await admins.doc(d.id).set({ sections: data.sections.filter((x) => x !== id), updatedBy: callerUid, updatedByName: callerName, updatedAt: stamp() }, { merge: true });
            }
        }
        return reply(200, { status: 'removed', customSections: next });
    }

    // ── list ────────────────────────────────────────────────────────────────
    if (op === 'list') {
        const snap = await admins.get();
        const rows = snap.docs.map((d) => ({ uid: d.id, data: d.data() || {} })).filter((r) => GOVERNED_ROLES.has(roleOf(r.data)));
        const users = new Map();
        for (let i = 0; i < rows.length; i += 100) {
            try {
                const res = await auth.getUsers(rows.slice(i, i + 100).map((r) => ({ uid: r.uid })));
                for (const u of res.users) users.set(u.uid, u);
            } catch (error) {
                log.warn('team-access: could not read sign-in details', error && error.message);
            }
        }
        const staff = rows
            .map(({ uid, data }) => {
                const u = users.get(uid);
                const role = roleOf(data);
                return {
                    uid,
                    name: str(data.name),
                    email: str(data.email) || (u && u.email) || '',
                    role,
                    roleLabel: ROLE_LABELS[role] || role,
                    sections: effectiveSections(data),
                    status: (u && u.disabled) || data.active === false ? 'disabled' : 'active',
                    lastSignIn: (u && u.metadata && u.metadata.lastSignInTime) || '',
                    // When the sign-in account was made: the staff table's "Newest" sort.
                    createdAt: (u && u.metadata && u.metadata.creationTime) || '',
                    hasLogin: !!u,
                };
            })
            .sort((a, b2) => a.name.localeCompare(b2.name));
        return reply(200, { status: 'ok', staff });
    }

    // ── create ──────────────────────────────────────────────────────────────
    if (op === 'create') {
        const name = str(b.name);
        const email = str(b.email).toLowerCase();
        const password = typeof b.password === 'string' ? b.password : '';
        if (!name || !email) return bad('Name and email are both required.');
        if (!EMAIL_RE.test(email)) return bad('Enter a valid email address.');
        if (password.length < MIN_PASSWORD) return bad(`The password must be at least ${MIN_PASSWORD} characters.`);
        const sections = normaliseSections(b.sections);

        let user;
        try {
            user = await auth.createUser({ email, password, displayName: name });
        } catch (error) {
            const code = str(error && error.code);
            if (code === 'auth/email-already-exists') return reply(409, { status: 'email-in-use', message: 'That email already has a login. Use a different email.' });
            if (code === 'auth/invalid-email') return bad('Enter a valid email address.');
            if (code === 'auth/invalid-password') return bad('That password is not accepted. Use a longer one.');
            log.error('team-access: createUser failed', error);
            return reply(500, { status: 'error', message: 'The login could not be created. Please try again.' });
        }
        const record = {
            aid: user.uid,
            email,
            name,
            phoneNo: '',
            role: STAFF_ROLE,
            regions: '',
            companyId: '',
            companyName: '',
            sections,
            active: true,
            createdBy: callerUid,
            createdByName: callerName,
            createdAt: stamp(),
            updatedBy: callerUid,
            updatedByName: callerName,
            updatedAt: stamp(),
        };
        try {
            await admins.doc(user.uid).set(record);
        } catch (error) {
            // An Auth account nothing points at would hold the email hostage.
            await auth.deleteUser(user.uid).catch(() => {});
            log.error('team-access: staff record write failed', error);
            return reply(500, { status: 'error', message: 'The login could not be saved. Please try again.' });
        }
        const sent = await sendCredentials({ name, email, password, reason: 'created' });
        return reply(200, { status: 'created', admin: { uid: user.uid, name, email, sections }, ...sent });
    }

    // ── update access ───────────────────────────────────────────────────────
    if (op === 'update') {
        const t = await target(b.uid);
        if (t.error) return t.error;
        if (!Array.isArray(b.sections)) return bad('sections must be a list.');
        const sections = normaliseSections(b.sections);
        await t.ref.set({ sections, updatedBy: callerUid, updatedByName: callerName, updatedAt: stamp() }, { merge: true });
        return reply(200, { status: 'updated', sections });
    }

    // ── switch off / on ─────────────────────────────────────────────────────
    if (op === 'status') {
        const t = await target(b.uid);
        if (t.error) return t.error;
        const next = str(b.status).toLowerCase();
        if (next !== 'active' && next !== 'disabled') return bad('status must be active or disabled.');
        const disabled = next === 'disabled';
        try {
            await auth.updateUser(t.uid, { disabled });
            // Ends the sessions that are open now; a disabled account cannot start a new one.
            if (disabled) await auth.revokeRefreshTokens(t.uid);
        } catch (error) {
            if (str(error && error.code) !== 'auth/user-not-found') {
                log.error('team-access: status change failed', error);
                return reply(500, { status: 'error', message: 'The login could not be changed. Please try again.' });
            }
        }
        await t.ref.set({ active: !disabled, updatedBy: callerUid, updatedByName: callerName, updatedAt: stamp() }, { merge: true });
        return reply(200, { status: 'updated', loginStatus: next });
    }

    // ── set a new password ──────────────────────────────────────────────────
    if (op === 'reset') {
        const t = await target(b.uid);
        if (t.error) return t.error;
        const password = typeof b.password === 'string' ? b.password : '';
        if (password.length < MIN_PASSWORD) return bad(`The password must be at least ${MIN_PASSWORD} characters.`);
        try {
            await auth.updateUser(t.uid, { password });
            await auth.revokeRefreshTokens(t.uid);
        } catch (error) {
            if (str(error && error.code) === 'auth/user-not-found') return reply(404, { status: 'not-found', message: 'That login no longer exists.' });
            log.error('team-access: password reset failed', error);
            return reply(500, { status: 'error', message: 'The password could not be changed. Please try again.' });
        }
        await t.ref.set({ updatedBy: callerUid, updatedByName: callerName, updatedAt: stamp() }, { merge: true });
        const sent = await sendCredentials({ name: str(t.data.name) || 'there', email: str(t.data.email), password, reason: 'reset' });
        return reply(200, { status: 'reset', ...sent });
    }

    // ── remove ──────────────────────────────────────────────────────────────
    if (op === 'remove') {
        const t = await target(b.uid);
        if (t.error) return t.error;
        await t.ref.delete();
        try {
            await auth.deleteUser(t.uid);
        } catch (error) {
            if (str(error && error.code) !== 'auth/user-not-found') log.warn('team-access: Auth account not deleted', error && error.message);
        }
        return reply(200, { status: 'removed' });
    }

    return bad('Unknown op.');
}

module.exports = { teamAccess, normaliseSections, effectiveSections, mayEditSection, pagePath, SECTION_IDS, STAFF_ROLE, MIN_PASSWORD };
