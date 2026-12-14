'use strict';

// Staff activity (2026-12-14): who may add to the record, who may read it, and
// the list filters. Firebase is an in-memory fake.

const test = require('node:test');
const assert = require('node:assert/strict');

const { staffActivity } = require('../lib/staff-activity');

const quiet = { error() {}, warn() {}, info() {} };

function fakes() {
    const admins = new Map(
        Object.entries({
            boss: { name: 'Boss', email: 'boss@feston.test', role: '' },
            mugi: { name: 'Mugilavathi', email: 'mugi@feston.test', role: 'staff', sections: ['installer-company'] },
            crm: { name: 'Crm Person', email: 'crm@feston.test', role: 'CRM' },
            tenant: { name: 'Tenant', email: 't@co.test', role: 'company-admin' },
        }),
    );
    const rows = [];
    const query = (filters = [], order = 'desc', cap = Infinity) => ({
        where: (field, opr, value) => query([...filters, { field, opr, value }], order, cap),
        orderBy: (_f, dir) => query(filters, dir, cap),
        limit: (n) => query(filters, order, n),
        get: async () => {
            let out = rows.filter((r) => filters.every((f) => (f.opr === '>=' ? r[f.field] >= f.value : r[f.field] < f.value)));
            out = [...out].sort((a, b) => (order === 'asc' ? a.atMs - b.atMs : b.atMs - a.atMs)).slice(0, cap);
            return { docs: out.map((r, i) => ({ id: `e${i}`, data: () => r })) };
        },
    });
    const firestore = {
        collection: (name) =>
            name === 'admins'
                ? { doc: (id) => ({ get: async () => ({ exists: admins.has(id), data: () => admins.get(id) }) }) }
                : { add: async (entry) => rows.push(entry), ...query() },
    };
    const auth = {
        verifyIdToken: async (t) => {
            if (!t.startsWith('token-')) throw new Error('bad');
            return { uid: t.slice(6) };
        },
    };
    return { rows, firestore, auth };
}

const call = (f, as, body, nowMs) =>
    staffActivity({ auth: f.auth, firestore: f.firestore, authorization: as ? `Bearer token-${as}` : '', body, logger: quiet, ...(nowMs ? { now: () => nowMs } : {}) });

test('a staff login records; the name comes from its own record, not the request', async () => {
    const f = fakes();
    const r = await call(f, 'mugi', { op: 'record', name: 'Someone Else', uid: 'boss', path: '/components/installer-company', page: 'Installer Company', section: 'Installer Company & Installers', action: 'Add company', detail: 'Nova Solars', result: 'Installer company added.', confirmed: true }, 1000);
    assert.equal(r.body.status, 'recorded');
    assert.equal(f.rows.length, 1);
    assert.equal(f.rows[0].uid, 'mugi');
    assert.equal(f.rows[0].name, 'Mugilavathi');
    assert.equal(f.rows[0].roleLabel, 'Staff');
    assert.equal(f.rows[0].confirmed, true);
    assert.equal(f.rows[0].atMs, 1000);
});

test('an admin is recorded too, a company login refused, a stranger unauthenticated', async () => {
    const f = fakes();
    assert.equal((await call(f, 'boss', { op: 'record', action: 'Save' })).body.status, 'recorded');
    assert.equal(f.rows[0].roleLabel, 'Feston Admin');
    f.rows.length = 0;
    assert.equal((await call(f, 'tenant', { op: 'record', action: 'Save' })).status, 403);
    assert.equal((await call(f, 'nobody', { op: 'record', action: 'Save' })).status, 401);
    assert.equal((await call(f, '', { op: 'record', action: 'Save' })).status, 401);
    assert.equal(f.rows.length, 0);
});

test('an empty entry is refused and long text is cut', async () => {
    const f = fakes();
    assert.equal((await call(f, 'mugi', { op: 'record' })).status, 400);
    await call(f, 'mugi', { op: 'record', action: 'x'.repeat(500), detail: 'a\n\n  b' });
    assert.equal(f.rows[0].action.length, 120);
    assert.equal(f.rows[0].detail, 'a b');
});

test('only a Feston admin reads the record', async () => {
    const f = fakes();
    assert.equal((await call(f, 'mugi', { op: 'list' })).status, 403);
    assert.equal((await call(f, 'crm', { op: 'list' })).status, 403);
    assert.equal((await call(f, 'boss', { op: 'list' })).status, 200);
});

test('list filters by person and time, newest or oldest first', async () => {
    const f = fakes();
    await call(f, 'mugi', { op: 'record', action: 'A' }, 100);
    await call(f, 'crm', { op: 'record', action: 'B' }, 200);
    await call(f, 'mugi', { op: 'record', action: 'C' }, 300);

    let r = await call(f, 'boss', { op: 'list' });
    assert.deepEqual(r.body.entries.map((e) => e.action), ['C', 'B', 'A']);

    r = await call(f, 'boss', { op: 'list', order: 'asc', uid: 'mugi' });
    assert.deepEqual(r.body.entries.map((e) => e.action), ['A', 'C']);

    r = await call(f, 'boss', { op: 'list', fromMs: 150, toMs: 300 });
    assert.deepEqual(r.body.entries.map((e) => e.action), ['B']);

    r = await call(f, 'boss', { op: 'list', limit: 2 });
    assert.equal(r.body.entries.length, 2);
    assert.equal(r.body.more, true);
});
