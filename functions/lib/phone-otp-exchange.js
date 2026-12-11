'use strict';

/**
 * `?action=phone-otp-exchange` — turn an MSG91-verified phone into what the
 * portal's pages used to get from Firebase Phone Auth (2026-12-11).
 *
 * The browser verifies the SMS code with MSG91's widget and posts the access
 * token here. This asks MSG91 which number it belongs to (lib/msg91.js) and
 * then does one of three things:
 *
 *   mode 'check'   Nothing more. Answers with the verified number. For the OTP
 *                  audit console, which only needs to know the code was right.
 *   mode 'signin'  Finds (or creates) the Firebase Auth user for that number
 *                  and returns a custom token to sign in with. Same user, same
 *                  uid, as a Firebase phone sign-in would have given — so the
 *                  public /register page keeps stamping the same `userId`.
 *   mode 'link'    Attaches the number to the CALLER's own account (their ID
 *                  token is required). For company / installer registration,
 *                  whose rules read `phone_number` off the applicant's token.
 *
 * `phone`, when sent, is the number the page asked the code for; a token
 * issued for any other number is refused.
 */

const { toE164 } = require('./msg91');

const str = (v) => (typeof v === 'string' ? v.trim() : '');

const REJECTED = {
    'not-configured': { status: 503, message: 'Phone verification is not set up on this server.' },
    unreachable: { status: 503, message: 'The verification service could not be reached. Please try again.' },
    'missing-token': { status: 400, message: 'Phone verification is required.' },
    rejected: { status: 401, message: 'That code could not be confirmed. Please request a new code.' },
};

const notFound = (err) => String((err && err.code) || '').includes('user-not-found');

/**
 * @param {object} p
 * @param {import('firebase-admin').auth.Auth} p.auth
 * @param {(token: string) => Promise<{ok: boolean, phone?: string, reason?: string}>} p.verifyAccessToken
 * @param {string} [p.authorization]  `Bearer <ID token>`, mode 'link' only
 * @param {object} p.body             { accessToken, mode, phone? }
 */
async function phoneOtpExchange({ auth, verifyAccessToken, authorization, body, logger }) {
    const log = logger || console;
    const input = body && typeof body === 'object' ? body : {};
    const mode = str(input.mode) || 'check';
    if (!['check', 'signin', 'link'].includes(mode)) {
        return { status: 400, body: { status: 'error', message: 'Unknown mode.' } };
    }

    const verified = await verifyAccessToken(str(input.accessToken));
    if (!verified.ok) {
        const r = REJECTED[verified.reason] || REJECTED.rejected;
        return { status: r.status, body: { status: 'otp-invalid', message: r.message } };
    }
    const phone = verified.phone;

    const expected = str(input.phone) ? toE164(input.phone) : '';
    if (str(input.phone) && expected !== phone) {
        return {
            status: 401,
            body: { status: 'otp-invalid', message: 'That code was verified for a different number.' },
        };
    }

    if (mode === 'check') return { status: 200, body: { status: 'verified', phone } };

    if (mode === 'signin') {
        let uid;
        try {
            uid = (await auth.getUserByPhoneNumber(phone)).uid;
        } catch (err) {
            if (!notFound(err)) throw err;
            uid = (await auth.createUser({ phoneNumber: phone })).uid;
        }
        const customToken = await auth.createCustomToken(uid);
        return { status: 200, body: { status: 'verified', phone, customToken } };
    }

    // mode === 'link'
    const bearer = /^Bearer\s+(.+)$/i.exec(str(authorization));
    if (!bearer) return { status: 401, body: { status: 'error', message: 'Sign in again and retry.' } };
    let uid;
    try {
        uid = str((await auth.verifyIdToken(bearer[1])).uid);
    } catch (err) {
        log.warn('phone-otp-exchange: bad ID token', err && err.message);
        return { status: 401, body: { status: 'error', message: 'Your session has ended. Go back and continue again.' } };
    }
    try {
        const holder = await auth.getUserByPhoneNumber(phone);
        if (holder.uid !== uid) {
            return {
                status: 409,
                body: {
                    status: 'phone-in-use',
                    message: 'This mobile number already belongs to another Feston account. Go back and use a different number.',
                },
            };
        }
    } catch (err) {
        if (!notFound(err)) throw err;
    }
    await auth.updateUser(uid, { phoneNumber: phone });
    return { status: 200, body: { status: 'verified', phone } };
}

module.exports = { phoneOtpExchange };
