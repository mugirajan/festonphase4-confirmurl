'use strict';

// Team & Access (2026-12-14): who may call it, and what each op does. Firebase
// Auth and Firestore are small in-memory fakes.

const test = require('node:test');
const assert = require('node:assert/strict');

const { teamAccess, normaliseSections, effectiveSections, mayEditSection } = require('../lib/team-access');

const quiet = { error() {}, warn() {}, info() {} };

function fakes(seed = {}) {
    const docs = new Map(Object.entries(seed.admins || {}));
    const users = new Map(Object.entries(seed.users || {}));
    let next = 1;
    const firestore = {
        collection: () => ({
            doc: (id) => ({
                get: async () => ({ exists: docs.has(id), data: () => docs.get(id) }),
                set: async (data, opts) => docs.set(id, opts && opts.merge ? { ...(docs.get(id) || {}), ...data } : data),
                delete: async () => docs.delete(id),
            }),
            get: async () => ({ docs: [...docs.entries()].map(([id, data]) => ({ id, data: () => data })) }),
        }),
    };
    const auth = {
        verifyIdToken: async (t) => {
            if (!t.startsWith('token-')) throw new Error('bad token');
            return { uid: t.slice(6) };
        },
        createUser: async ({ email, password, displayName }) => {
            if ([...users.values()].some((u) => u.email === email)) throw Object.assign(new Error('exists'), { code: 'auth/email-already-exists' });
            const uid = `new${next++}`;
            users.set(uid, { uid, email, password, displayName, disabled: false, metadata: {} });
            return users.get(uid);
        },
        updateUser: async (uid, change) => {
            if (!users.has(uid)) throw Object.assign(new Error('missing'), { code: 'auth/user-not-found' });
            Object.assign(users.get(uid), change);
        },
        deleteUser: async (uid) => users.delete(uid),
        revokeRefreshTokens: async (uid) => {
            auth.revoked.push(uid);
        },
        getUsers: async (ids) => ({ users: ids.map((i) => users.get(i.uid)).filter(Boolean) }),
        revoked: [],
    };
    return { docs, users, firestore, auth };
}

const SEED = {
    admins: {
        boss: { name: 'Boss', email: 'boss@feston.test', role: '' },
        auditor: { name: 'Audit Person', email: 'audit@feston.test', role: 'otp-auditor' },
        crm: { name: 'Crm Person', email: 'crm@feston.test', role: 'CRM' },
        staff1: { name: 'Staff One', email: 's1@feston.test', role: 'staff', sections: ['videos'] },
        tenant: { name: 'Tenant', email: 't@co.test', role: 'company-admin', companyId: 'c1' },
    },
    users: {
        auditor: { uid: 'auditor', email: 'audit@feston.test', disabled: false, metadata: { lastSignInTime: 'Mon, 01 Dec 2026 10:00:00 GMT' } },
        staff1: { uid: 'staff1', email: 's1@feston.test', disabled: false, metadata: {} },
    },
};

const call = (f, as, body, extra = {}) =>
    teamAccess({ auth: f.auth, firestore: f.firestore, authorization: as ? `Bearer token-${as}` : '', body, logger: quiet, ...extra });

test('sections are filtered to the catalogue, in catalogue order', () => {
    assert.deepEqual(normaliseSections(['consent-otp', 'nope', 'products', 'products']), ['products', 'consent-otp']);
    assert.deepEqual(normaliseSections(null), []);
});

test('a login without its own list falls back to its role default', () => {
    assert.deepEqual(effectiveSections({ role: 'rewards-manager' }), ['points-claims', 'redemptions', 'points-config']);
    assert.deepEqual(effectiveSections({ role: 'rewards-manager', sections: [] }), []);
    assert.deepEqual(effectiveSections({ role: 'CRM' }), []);
    assert.deepEqual(effectiveSections({ role: 'staff' }), []);
});

test('mayEditSection: admin everything, company side nothing, staff by list', () => {
    assert.equal(mayEditSection({ role: '' }, 'videos'), true);
    assert.equal(mayEditSection({ role: 'company-admin' }, 'videos'), false);
    assert.equal(mayEditSection({ role: 'staff', sections: ['videos'] }, 'videos'), true);
    assert.equal(mayEditSection({ role: 'staff', sections: ['videos'] }, 'products'), false);
    assert.equal(mayEditSection({ role: 'consent-agent' }, 'consent-otp'), true);
});

test('only a Feston admin may call it', async () => {
    const f = fakes(SEED);
    assert.equal((await call(f, '', { op: 'list' })).status, 401);
    assert.equal((await call(f, 'staff1', { op: 'list' })).status, 403);
    assert.equal((await call(f, 'auditor', { op: 'list' })).status, 403);
    assert.equal((await call(f, 'tenant', { op: 'list' })).status, 403);
    // Signed in but with no staff record: blank role must not read as admin.
    assert.equal((await call(f, 'nobody', { op: 'list' })).status, 403);
    assert.equal((await call(f, 'boss', { op: 'list' })).status, 200);
});

test('list shows governed staff only, with effective sections', async () => {
    const f = fakes(SEED);
    const r = await call(f, 'boss', { op: 'list' });
    const byUid = Object.fromEntries(r.body.staff.map((s) => [s.uid, s]));
    assert.deepEqual(Object.keys(byUid).sort(), ['auditor', 'crm', 'staff1']);
    assert.deepEqual(byUid.auditor.sections, ['consent-otp']);
    assert.deepEqual(byUid.crm.sections, []);
    assert.equal(byUid.crm.hasLogin, false);
    assert.equal(byUid.auditor.lastSignIn, 'Mon, 01 Dec 2026 10:00:00 GMT');
    assert.equal(byUid.staff1.roleLabel, 'Staff');
});

test('create makes a staff login; no section is allowed (view only)', async () => {
    const f = fakes(SEED);
    const sent = [];
    const mail = { from: 'no-reply@feston.test', transport: { sendMail: async (m) => sent.push(m) } };
    const r = await call(f, 'boss', { op: 'create', name: 'New Person', email: 'New@Feston.test', password: 'longenough1', sections: [] }, { mail, origin: 'https://admin.example' });
    assert.equal(r.status, 200);
    assert.equal(r.body.emailed, true);
    const doc = f.docs.get(r.body.admin.uid);
    assert.equal(doc.role, 'staff');
    assert.deepEqual(doc.sections, []);
    assert.equal(doc.email, 'new@feston.test');
    assert.equal(doc.createdBy, 'boss');
    assert.match(sent[0].text, /Sign in: https:\/\/admin\.example/);
    assert.match(sent[0].text, /Password: longenough1/);
});

test('create refuses a short password and a used email', async () => {
    const f = fakes(SEED);
    assert.equal((await call(f, 'boss', { op: 'create', name: 'A', email: 'a@b.co', password: 'short' })).status, 400);
    assert.equal((await call(f, 'boss', { op: 'create', name: 'A', email: 's1@feston.test', password: 'longenough1' })).status, 409);
    assert.equal((await call(f, 'boss', { op: 'create', name: 'A', email: 'not-an-email', password: 'longenough1' })).status, 400);
});

test('update writes the ticked sections; an empty list means view only', async () => {
    const f = fakes(SEED);
    let r = await call(f, 'boss', { op: 'update', uid: 'auditor', sections: ['consent-otp', 'redemptions', 'junk'] });
    assert.deepEqual(r.body.sections, ['redemptions', 'consent-otp']);
    assert.deepEqual(f.docs.get('auditor').sections, ['redemptions', 'consent-otp']);
    r = await call(f, 'boss', { op: 'update', uid: 'auditor', sections: [] });
    assert.deepEqual(effectiveSections(f.docs.get('auditor')), []);
});

test('admins, company logins and yourself cannot be changed here', async () => {
    const f = fakes(SEED);
    assert.equal((await call(f, 'boss', { op: 'update', uid: 'tenant', sections: [] })).status, 403);
    assert.equal((await call(f, 'boss', { op: 'remove', uid: 'boss' })).status, 400);
    assert.equal((await call(f, 'boss', { op: 'remove', uid: 'ghost' })).status, 404);
    assert.ok(f.docs.has('tenant'));
});

test('status disables the login and ends its sessions; enabling brings it back', async () => {
    const f = fakes(SEED);
    await call(f, 'boss', { op: 'status', uid: 'staff1', status: 'disabled' });
    assert.equal(f.users.get('staff1').disabled, true);
    assert.equal(f.docs.get('staff1').active, false);
    assert.deepEqual(f.auth.revoked, ['staff1']);
    await call(f, 'boss', { op: 'status', uid: 'staff1', status: 'active' });
    assert.equal(f.users.get('staff1').disabled, false);
    assert.equal(f.docs.get('staff1').active, true);
});

test('reset sets the password; remove deletes the record and the login', async () => {
    const f = fakes(SEED);
    assert.equal((await call(f, 'boss', { op: 'reset', uid: 'staff1', password: 'short' })).status, 400);
    const r = await call(f, 'boss', { op: 'reset', uid: 'staff1', password: 'anotherlong1' });
    assert.equal(r.body.status, 'reset');
    assert.equal(r.body.mailConfigured, false);
    assert.equal(f.users.get('staff1').password, 'anotherlong1');
    await call(f, 'boss', { op: 'remove', uid: 'staff1' });
    assert.equal(f.docs.has('staff1'), false);
    assert.equal(f.users.has('staff1'), false);
});

test('an admin adds a section for a page, ticks it for staff, and removes it', async () => {
    const f = fakes(JSON.parse(JSON.stringify(SEED)));
    assert.equal((await call(f, 'crm', { op: 'section-add', label: 'Tickets', slug: 'tickets' })).status, 403);
    assert.equal((await call(f, 'boss', { op: 'section-add', label: '', slug: 'tickets' })).status, 400);
    assert.equal((await call(f, 'boss', { op: 'section-add', label: 'Bad', slug: 'a b<c>' })).status, 400);
    assert.equal((await call(f, 'boss', { op: 'section-add', label: 'Admins', slug: '/components/admin' })).status, 400);

    const added = await call(f, 'boss', { op: 'section-add', label: 'Tickets', slug: '/Components/Tickets/' });
    assert.equal(added.status, 200);
    assert.deepEqual(added.body.section, { id: 'page:components/tickets', label: 'Tickets', path: 'components/tickets' });
    assert.equal((await call(f, 'boss', { op: 'section-add', label: 'Other', slug: 'tickets' })).status, 409);
    assert.equal((await call(f, 'boss', { op: 'sections' })).body.customSections.length, 1);

    const upd = await call(f, 'boss', { op: 'update', uid: 'staff1', sections: ['page:components/tickets', 'videos', 'page:BAD ONE'] });
    assert.deepEqual(upd.body.sections, ['videos', 'page:components/tickets']);

    assert.equal((await call(f, 'boss', { op: 'section-remove', id: 'page:components/tickets' })).status, 200);
    assert.deepEqual(f.docs.get('staff1').sections, ['videos']);
    assert.equal((await call(f, 'boss', { op: 'sections' })).body.customSections.length, 0);
    // The list of people is not disturbed by the settings document.
    assert.equal((await call(f, 'boss', { op: 'list' })).body.staff.some((m) => m.uid === 'team_sections'), false);
});
