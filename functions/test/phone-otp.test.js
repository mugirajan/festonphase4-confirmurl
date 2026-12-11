'use strict';

// MSG91 OTP (2026-12-11): the access-token check, and the exchange the portal
// calls after a code is verified. No network and no Firebase: both are stubbed.

const test = require('node:test');
const assert = require('node:assert/strict');

const { verifyAccessToken, toE164, phoneFromBody, VERIFY_URL } = require('../lib/msg91');
const { phoneOtpExchange } = require('../lib/phone-otp-exchange');
const { renderPendingPage } = require('../lib/page');

const quiet = { error() {}, warn() {}, info() {} };
const replies = (body) => async (url, init) => {
    replies.last = { url, init };
    return { json: async () => body };
};

test('toE164 accepts what MSG91 and the forms produce', () => {
    assert.equal(toE164('919876543210'), '+919876543210');
    assert.equal(toE164('+91 98765 43210'), '+919876543210');
    assert.equal(toE164('9876543210'), '+919876543210');
    assert.equal(toE164(919876543210), '+919876543210');
    assert.equal(toE164('12345'), '');
    assert.equal(toE164(''), '');
});

test('phoneFromBody reads the number from message, and ignores non-numbers', () => {
    assert.equal(phoneFromBody({ type: 'success', message: '919876543210' }), '+919876543210');
    assert.equal(phoneFromBody({ type: 'success', message: 'verified', mobile: '919876543210' }), '+919876543210');
    assert.equal(phoneFromBody({ type: 'success', message: 'someone@example.com' }), '');
    assert.equal(phoneFromBody(null), '');
});

test('verifyAccessToken posts the AuthKey and token, and returns the verified number', async () => {
    const fetchImpl = replies({ type: 'success', message: '919876543210' });
    const out = await verifyAccessToken('tok', { authkey: 'KEY', fetchImpl, logger: quiet });
    assert.deepEqual(out, { ok: true, phone: '+919876543210' });
    assert.equal(replies.last.url, VERIFY_URL);
    assert.deepEqual(JSON.parse(replies.last.init.body), { authkey: 'KEY', 'access-token': 'tok' });
});

test('verifyAccessToken refuses a rejected token, a missing key and a dead network', async () => {
    const rejected = await verifyAccessToken('tok', {
        authkey: 'KEY', logger: quiet, fetchImpl: replies({ type: 'error', message: 'invalid access-token', code: 701 }),
    });
    assert.deepEqual(rejected, { ok: false, reason: 'rejected' });
    assert.deepEqual(await verifyAccessToken('tok', { authkey: '', logger: quiet }), { ok: false, reason: 'not-configured' });
    assert.deepEqual(await verifyAccessToken('', { authkey: 'KEY', logger: quiet }), { ok: false, reason: 'missing-token' });
    const down = await verifyAccessToken('tok', { authkey: 'KEY', logger: quiet, fetchImpl: async () => { throw new Error('offline'); } });
    assert.deepEqual(down, { ok: false, reason: 'unreachable' });
});

/** A stand-in for admin.auth() over a small set of users. */
function fakeAuth(users = []) {
    const list = users.map((u) => ({ ...u }));
    const missing = () => Object.assign(new Error('no user'), { code: 'auth/user-not-found' });
    return {
        list,
        async getUserByPhoneNumber(phone) {
            const u = list.find((x) => x.phoneNumber === phone);
            if (!u) throw missing();
            return u;
        },
        async createUser({ phoneNumber }) {
            const u = { uid: `new-${list.length + 1}`, phoneNumber };
            list.push(u);
            return u;
        },
        async createCustomToken(uid) { return `custom:${uid}`; },
        async verifyIdToken(t) {
            if (!t.startsWith('id:')) throw new Error('bad token');
            return { uid: t.slice(3) };
        },
        async updateUser(uid, patch) {
            const u = list.find((x) => x.uid === uid);
            if (!u) throw missing();
            Object.assign(u, patch);
            return u;
        },
    };
}
const verifiedAs = (phone) => async () => ({ ok: true, phone });
const run = (over) => phoneOtpExchange({ auth: fakeAuth(), verifyAccessToken: verifiedAs('+919876543210'), body: {}, logger: quiet, ...over });

test('check: answers with the verified number and touches no account', async () => {
    const auth = fakeAuth();
    const out = await run({ auth, body: { mode: 'check', accessToken: 't', phone: '9876543210' } });
    assert.equal(out.status, 200);
    assert.deepEqual(out.body, { status: 'verified', phone: '+919876543210' });
    assert.equal(auth.list.length, 0);
});

test('a token verified for a different number than the page asked for is refused', async () => {
    const out = await run({ body: { mode: 'check', accessToken: 't', phone: '9000000000' } });
    assert.equal(out.status, 401);
    assert.equal(out.body.status, 'otp-invalid');
});

test('a token MSG91 rejects is refused, and an unconfigured server says so', async () => {
    const bad = await run({ verifyAccessToken: async () => ({ ok: false, reason: 'rejected' }), body: { mode: 'signin', accessToken: 't' } });
    assert.equal(bad.status, 401);
    const off = await run({ verifyAccessToken: async () => ({ ok: false, reason: 'not-configured' }), body: { mode: 'signin', accessToken: 't' } });
    assert.equal(off.status, 503);
});

test('signin: the same user that number already has, or a new one', async () => {
    const auth = fakeAuth([{ uid: 'u1', phoneNumber: '+919876543210' }]);
    const known = await run({ auth, body: { mode: 'signin', accessToken: 't' } });
    assert.equal(known.body.customToken, 'custom:u1');
    assert.equal(auth.list.length, 1);

    const fresh = fakeAuth();
    const made = await run({ auth: fresh, body: { mode: 'signin', accessToken: 't' } });
    assert.equal(made.body.customToken, 'custom:new-1');
    assert.equal(fresh.list[0].phoneNumber, '+919876543210');
});

test('link: needs the caller, attaches the number, and refuses one another account holds', async () => {
    const anonymous = await run({ body: { mode: 'link', accessToken: 't' } });
    assert.equal(anonymous.status, 401);

    const auth = fakeAuth([{ uid: 'me' }]);
    const linked = await run({ auth, authorization: 'Bearer id:me', body: { mode: 'link', accessToken: 't' } });
    assert.equal(linked.status, 200);
    assert.equal(auth.list[0].phoneNumber, '+919876543210');

    // Verifying the same number again on the same account is not a conflict.
    assert.equal((await run({ auth, authorization: 'Bearer id:me', body: { mode: 'link', accessToken: 't' } })).status, 200);

    const taken = fakeAuth([{ uid: 'me' }, { uid: 'other', phoneNumber: '+919876543210' }]);
    const clash = await run({ auth: taken, authorization: 'Bearer id:me', body: { mode: 'link', accessToken: 't' } });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.status, 'phone-in-use');
    assert.equal(taken.list[0].phoneNumber, undefined);
});

test('an unknown mode is refused before anything is checked', async () => {
    assert.equal((await run({ body: { mode: 'admin', accessToken: 't' } })).status, 400);
});

test('the confirm page loads the MSG91 widget only with OTP on, and never Firebase', () => {
    const base = { details: { customer: { name: 'Test' } }, expiresAt: { toMillis: () => Date.now() + 3600e3 }, actionUrl: 'x', token: 't' };
    const on = renderPendingPage({ ...base, otpEnabled: true, phoneE164: '+919876543210', otpWidget: { widgetId: 'W1', tokenAuth: 'T1' } });
    assert.match(on, /id="otp-captcha"/);
    assert.match(on, /var PHONE = "919876543210"/);
    assert.match(on, /verify\.msg91\.com\/otp-provider\.js/);
    assert.match(on, /"widgetId":"W1"/);
    assert.doesNotMatch(on, /firebase|recaptcha/i);

    const off = renderPendingPage({ ...base, otpEnabled: false });
    assert.match(off, /var OTP_ON = false/);
    assert.doesNotMatch(off, /id="otp-captcha"/);

    // OTP asked for but no widget settings: fall back to the two boxes, not a dead button.
    const unset = renderPendingPage({ ...base, otpEnabled: true, phoneE164: '+919876543210' });
    assert.match(unset, /var OTP_ON = false/);
});
