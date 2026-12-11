'use strict';

/**
 * MSG91 OTP widget — the server half (2026-12-11).
 *
 * The SMS code is sent and checked in the customer's browser by MSG91's OTP
 * widget (widget id + widget token, both public). A correct code gives the
 * browser a short-lived ACCESS TOKEN. That token proves nothing on its own:
 * this module asks MSG91, with the account's secret AuthKey, which mobile
 * number it was issued for. Only that answer is trusted.
 *
 * This replaced Firebase Phone Auth, whose SMS never reached real Indian
 * numbers (no DLT registration). MSG91's default OTP template needs none.
 */

const VERIFY_URL = 'https://control.msg91.com/api/v5/widget/verifyAccessToken';

const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** '+919876543210' from whatever MSG91 or a form gives; '' when unusable. */
function toE164(value) {
    const digits = String(value == null ? '' : value).replace(/\D/g, '');
    if (digits.length === 10) return `+91${digits}`;
    if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
    return '';
}

/** The verified number out of MSG91's success body. `message` carries it. */
function phoneFromBody(body) {
    if (!body || typeof body !== 'object') return '';
    const candidates = [body.message, body.mobile, body.identifier, body.data && body.data.mobile, body.data && body.data.identifier];
    for (const c of candidates) {
        // An email identifier, or a sentence, is not a phone number.
        if (typeof c === 'number' || (typeof c === 'string' && /^\+?[\d\s-]{10,17}$/.test(c.trim()))) {
            const phone = toE164(c);
            if (phone) return phone;
        }
    }
    return '';
}

/**
 * Ask MSG91 which number an access token was issued for.
 *
 * @returns {Promise<{ok: true, phone: string} | {ok: false, reason: string}>}
 *   reason: 'not-configured' | 'missing-token' | 'unreachable' | 'rejected'
 */
async function verifyAccessToken(accessToken, { authkey, fetchImpl, logger } = {}) {
    const key = str(authkey);
    const token = str(accessToken);
    const log = logger || console;
    if (!key) {
        log.error('msg91: MSG91_AUTHKEY is not set; no phone can be verified');
        return { ok: false, reason: 'not-configured' };
    }
    if (!token) return { ok: false, reason: 'missing-token' };

    let body;
    try {
        const res = await (fetchImpl || fetch)(VERIFY_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ authkey: key, 'access-token': token }),
        });
        body = await res.json();
    } catch (err) {
        log.error('msg91: verifyAccessToken unreachable', err && err.message);
        return { ok: false, reason: 'unreachable' };
    }

    if (!body || body.type !== 'success') {
        // Never log the token or the key; MSG91's own message is enough.
        log.warn('msg91: access token rejected', { message: body && body.message, code: body && body.code });
        return { ok: false, reason: 'rejected' };
    }
    const phone = phoneFromBody(body);
    if (!phone) {
        log.error('msg91: success without a usable mobile number', { keys: Object.keys(body) });
        return { ok: false, reason: 'rejected' };
    }
    return { ok: true, phone };
}

module.exports = { verifyAccessToken, toE164, phoneFromBody, VERIFY_URL };
