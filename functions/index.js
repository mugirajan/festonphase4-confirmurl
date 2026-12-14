'use strict';

/**
 * Feston — registration confirmation links.
 *
 * The mobile app no longer registers a product itself. When the form is
 * submitted — by an installer on a customer's behalf, or by the customer
 * directly — the app writes a `pending_registrations` document and hands the
 * customer a link to this page. The customer reviews the details in their own
 * browser and taps confirm; *this service* then creates the registration.
 *
 * One HTTPS function:
 *
 *   confirm   GET  ?t=<token>   → the customer-facing HTML page
 *             POST ?t=<token>   → creates the registration, flips the serial
 *
 * The token is the `pending_registrations` document id (the magic-link shape),
 * so it is both the lookup key and the credential. Every rule that matters is
 * enforced here rather than in the page: the expiry is checked against the
 * stored deadline on read and re-checked inside the confirming transaction, and
 * confirming twice returns the first registration rather than making a second.
 *
 * With OTP on, the customer also verifies their phone on the page: MSG91's OTP
 * widget sends and checks the code (2026-12-11), and `handleConfirm` asks MSG91
 * which number that was before it writes. With OTP off the token alone
 * authorises the write.
 */

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const cors = require('cors')({ origin: true });

admin.initializeApp();

const { LOGO_URL, linkFor, OTP_ENABLED, MSG91_WIDGET_ID, MSG91_TOKEN_AUTH, MSG91_AUTHKEY } = require('./lib/config');
const msg91 = require('./lib/msg91');

/** Which mobile number an MSG91 widget access token was issued for. */
const verifyOtpAccessToken = (accessToken) =>
    msg91.verifyAccessToken(accessToken, { authkey: MSG91_AUTHKEY, logger: functions.logger });
const { isValidToken } = require('./lib/tokens');
const { isExpired } = require('./lib/expiry');
const { buildDetailsFromRegistration, hasAnyDetail, installPhotosFrom } = require('./lib/snapshot');
const { renderPendingPage, renderConfirmedPage, renderUnavailablePage } = require('./lib/page');
const store = require('./lib/store');

const asString = (value) => (typeof value === 'string' ? value.trim() : '');

function sendHtml(res, statusCode, html) {
    // Never cached: the same URL renders a live page, a completed page or an
    // expired page depending on when it is opened, and a proxy holding on to
    // the first of those would show a customer stale personal data.
    res.set('Cache-Control', 'no-store, private');
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.status(statusCode).send(html);
}

function sendJson(res, statusCode, body) {
    res.set('Cache-Control', 'no-store, private');
    return res.status(statusCode).json(body);
}

/**
 * The token, from `?t=`.
 *
 * `?token=` is accepted as an alias so a hand-typed test URL works. Nothing is
 * read from the path: behind the Hosting rewrite the path is always
 * `/app/register/confirm`, and treating a path segment as a token would make
 * the same link behave differently depending on how it was routed.
 */
function tokenFrom(req) {
    return asString(req.query && (req.query.t || req.query.token));
}

const { lookupCustomerForInstaller } = require('./lib/installer-lookup');
const { recordVerbalConsent } = require('./lib/verbal-consent');
const { awardPhotoClaim, listPhotoRules } = require('./lib/claim-award');
const pointsSplit = require('./lib/points-split');

/** `?action=` → handler, for the multi-engineer points split and notifications. */
const SPLIT_ACTIONS = {
    'split-pending': pointsSplit.listPendingSplits,
    'split-history': pointsSplit.listSplitHistory,
    // The app's Install photos screen: points earned and still open for an install.
    'install-points': require('./lib/claim-award').installPoints,
    // A social post's link: on the right platform, and not used before (2026-11-19).
    'check-post-link': require('./lib/post-links').checkPostLink,
    // Is the customer's email verified? Asked before an engineer may submit (2026-11-23).
    'customer-email-status': require('./lib/customer-email').customerEmailStatus,
    // Feston support's consent call: the customer's own confirmation form.
    'consent-form': require('./lib/consent-form').consentForm,
    // The company admin's Certificates page: their customers' Super Hero numbers.
    'company-heroes': require('./lib/company-certificates').listCompanyHeroCertificates,
    // The company admin's Distributors page: add one (2026-10-28), written with
    // admin credentials because the rules only let Feston staff create the row.
    'add-distributor': require('./lib/distributors').addDistributor,
    // The app's GPS step: the written address at the pin, from Google Geocoding.
    'reverse-geocode': require('./lib/reverse-geocode').reverseGeocode,
    // "Forgot your password?": the reset link, emailed by us from Feston Care.
    // No ID token — the caller has no password. The handler checks nothing else.
    'password-reset': require('./lib/password-reset').passwordReset,
    'split-award': pointsSplit.awardSplit,
    notifications: pointsSplit.listNotifications,
    'notifications-read': pointsSplit.markNotificationsRead,
    // The portal, after deciding a points claim: tell the engineer (bell).
    'claim-notify': require('./lib/claim-notify').notifyClaimDecision,
};
const heroServe = require('./lib/hero-serve');
const { renderHeroPage } = require('./lib/hero-page');

/**
 * GET ?action=hero&n=<number> — the certificate's web page.
 * GET ?action=hero-file&n=<number>&f=<variant>[&dl=1] — one of its files.
 *
 * Public by certificate number; see lib/hero-serve.js for what that exposes
 * and why. Returns true when the request was one of these and has been
 * answered, so the confirm routing below is untouched.
 */
async function handleHero(req, res, action) {
    if (req.method !== 'GET' || (action !== 'hero' && action !== 'hero-file')) return false;

    const number = heroServe.normaliseNumber(req.query && (req.query.n || req.query.c));
    const certificate = number ? await heroServe.findByNumber(admin.firestore(), number) : null;

    if (action === 'hero') {
        if (!certificate) {
            sendHtml(res, 404, renderUnavailablePage({ reason: 'no-certificate', logoUrl: LOGO_URL }));
            return true;
        }
        sendHtml(res, 200, renderHeroPage({ certificate, logoUrl: LOGO_URL }));
        return true;
    }

    const file = certificate && certificate.status === 'ready'
        ? heroServe.fileFor(certificate, asString(req.query && req.query.f))
        : null;
    if (!file) {
        sendJson(res, 404, { status: 'not-found' });
        return true;
    }

    // The object path never changes between re-renders; the version does.
    // An ETag on the version lets a browser revisit the page for free.
    const etag = `"v${Number(certificate.version || 0)}"`;
    res.set('Cache-Control', 'private, max-age=0, must-revalidate');
    res.set('ETag', etag);
    if (req.get('if-none-match') === etag) {
        res.status(304).end();
        return true;
    }

    const bytes = await heroServe.readFile(file.path);
    const disposition = asString(req.query && req.query.dl) ? 'attachment' : 'inline';
    res.set('Content-Type', file.contentType);
    res.set('Content-Disposition', `${disposition}; filename="${file.filename}"`);
    res.status(200).send(bytes);
    return true;
}

exports.confirm = functions.https.onRequest((req, res) => {
    return cors(req, res, async () => {
        const wantsJson = req.method === 'POST';
        const action = asString(req.query && req.query.action);

        // The Solar Super Hero certificate page and its downloads. No token:
        // keyed by the number printed on the certificate.
        if (action === 'hero' || action === 'hero-file') {
            try {
                if (await handleHero(req, res, action)) return undefined;
            } catch (error) {
                functions.logger.error('hero page failed', error);
                return action === 'hero'
                    ? sendHtml(res, 500, renderUnavailablePage({ reason: 'error', logoUrl: LOGO_URL }))
                    : sendJson(res, 500, { status: 'error' });
            }
        }

        // Installer customer lookup — no `?t=`, authenticated by the
        // installer's ID token. Hosted here for want of a deployable function
        // of its own; see lib/installer-lookup.js for why and what it guards.
        if (req.method === 'POST' && asString(req.query && req.query.action) === 'lookup-customer') {
            try {
                const body = (req.body && typeof req.body === 'object') ? req.body : {};
                const result = await lookupCustomerForInstaller({
                    firestore: admin.firestore(),
                    verifyIdToken: (t) => admin.auth().verifyIdToken(t),
                    authorization: req.get('authorization'),
                    phone: asString(body.phone),
                    logger: functions.logger,
                });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error('lookup-customer failed', error);
                return sendJson(res, 500, { status: 'error', message: 'Lookup failed' });
            }
        }

        // Email code for the portal's company self-registration (2026-11-18).
        // The applicant's own ID token is required; see lib/company-email-otp.js.
        if (req.method === 'POST' && action === 'company-email-otp') {
            try {
                // eslint-disable-next-line global-require
                const { companyEmailOtp } = require('./lib/company-email-otp');
                const result = await companyEmailOtp({ authorization: req.get('authorization'), body: req.body });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error('company-email-otp failed', error);
                return sendJson(res, 500, { status: 'error', message: 'Could not process the code. Please try again.' });
            }
        }

        // SMS code, verified by MSG91's widget in the browser (2026-12-11):
        // swap its access token for a verified number, a sign-in, or a number
        // linked to the caller's account. See lib/phone-otp-exchange.js.
        if (req.method === 'POST' && action === 'phone-otp-exchange') {
            try {
                // eslint-disable-next-line global-require
                const { phoneOtpExchange } = require('./lib/phone-otp-exchange');
                const result = await phoneOtpExchange({
                    auth: admin.auth(),
                    verifyAccessToken: verifyOtpAccessToken,
                    authorization: req.get('authorization'),
                    body: req.body,
                    logger: functions.logger,
                });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error('phone-otp-exchange failed', error);
                return sendJson(res, 500, { status: 'error', message: 'Could not confirm the code. Please try again.' });
            }
        }

        // Team & Access (2026-12-14): a Feston admin gives staff a login and
        // ticks the sections each may change. Feston admin ID token required;
        // see lib/team-access.js.
        if (req.method === 'POST' && action === 'team-access') {
            try {
                // eslint-disable-next-line global-require
                const { teamAccess } = require('./lib/team-access');
                // eslint-disable-next-line global-require
                const { getTransport, smtpConfig } = require('./lib/mailer');
                const transport = getTransport();
                const result = await teamAccess({
                    auth: admin.auth(),
                    firestore: admin.firestore(),
                    authorization: req.get('authorization'),
                    body: req.body,
                    mail: transport ? { transport, from: smtpConfig().from } : null,
                    origin: asString(req.get('origin')),
                    serverTimestamp: () => admin.firestore.FieldValue.serverTimestamp(),
                    logger: functions.logger,
                });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error('team-access failed', error);
                return sendJson(res, 500, { status: 'error', message: 'Could not complete that. Please try again.' });
            }
        }

        // Staff activity (2026-12-14): what each Team & Access login changed in
        // the portal. Staff add to it, Feston admins read it; see
        // lib/staff-activity.js.
        if (req.method === 'POST' && action === 'staff-activity') {
            try {
                // eslint-disable-next-line global-require
                const { staffActivity } = require('./lib/staff-activity');
                const result = await staffActivity({
                    auth: admin.auth(),
                    firestore: admin.firestore(),
                    authorization: req.get('authorization'),
                    body: req.body,
                    logger: functions.logger,
                });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error('staff-activity failed', error);
                return sendJson(res, 500, { status: 'error', message: 'Could not complete that. Please try again.' });
            }
        }

        // Verbal-consent fallback (slide 13): Feston support records a phone
        // call and completes the registration. Staff ID token required; see
        // lib/verbal-consent.js for what it checks and why expiry is waived.
        if (req.method === 'POST' && action === 'verbal-consent') {
            try {
                const result = await recordVerbalConsent({
                    firestore: admin.firestore(),
                    verifyIdToken: (t) => admin.auth().verifyIdToken(t),
                    authorization: req.get('authorization'),
                    body: req.body,
                    complete: (t, opts) => store.completeRegistration(t, opts),
                    userAgent: asString(req.get('user-agent')),
                    logger: functions.logger,
                });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error('verbal-consent failed', error);
                return sendJson(res, 500, { status: 'error', message: 'Could not record the consent' });
            }
        }

        // Points for an install photo, paid on upload (2026-10-21). Installer
        // ID token required; see lib/claim-award.js for what stands in for the
        // review that used to happen in the portal.
        if (req.method === 'POST' && action === 'award-claim') {
            try {
                const result = await awardPhotoClaim({
                    firestore: admin.firestore(),
                    verifyIdToken: (t) => admin.auth().verifyIdToken(t),
                    authorization: req.get('authorization'),
                    body: req.body,
                    readObject: async (p) => (await admin.storage().bucket().file(p).download())[0],
                    now: () => admin.firestore.FieldValue.serverTimestamp(),
                    logger: functions.logger,
                });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error('award-claim failed', error);
                return sendJson(res, 500, { status: 'error', message: 'Could not credit the points. The photo is saved.' });
            }
        }
        // An ISSUED warranty certificate or test report (2026-10-27): the same
        // file the customer was emailed, for the customer (the app), their
        // installer's company admin, or Feston staff. ID token required; see
        // lib/certificate-files.js for who may read what. Bytes, not JSON.
        if (req.method === 'POST' && (action === 'certificate-file' || action === 'company-certificate-file')) {
            try {
                const body = (req.body && typeof req.body === 'object') ? req.body : {};
                const result = await require('./lib/certificate-files').certificateFile({
                    firestore: admin.firestore(),
                    verifyIdToken: (t) => admin.auth().verifyIdToken(t),
                    authorization: req.get('authorization'),
                    registrationId: asString(body.registrationId),
                    serialnumber: asString(body.serialnumber),
                    kind: asString(body.kind),
                    variant: asString(body.variant),
                    readObject: async (p) => (await admin.storage().bucket().file(p).download())[0],
                    logger: functions.logger,
                });
                if (!result.file) return sendJson(res, result.status, result.body);
                const disposition = body.download ? 'attachment' : 'inline';
                res.set('Cache-Control', 'private, max-age=0, must-revalidate');
                res.set('Content-Type', result.file.contentType);
                res.set('Content-Disposition', `${disposition}; filename="${result.file.filename}"`);
                return res.status(200).send(result.file.bytes);
            } catch (error) {
                functions.logger.error('certificate-file failed', error);
                return sendJson(res, 500, { status: 'error', message: 'Could not read the certificate.' });
            }
        }

        // Company submissions for Feston staff (2026-10-27): list, approve,
        // reject, reopen through the service while the Firestore rule for the
        // collection is not published. ID token required; staff only.
        if (req.method === 'POST' && action === 'company-submissions') {
            try {
                const body = (req.body && typeof req.body === 'object') ? req.body : {};
                const result = await require('./lib/company-submission-admin').companySubmissionAction({
                    firestore: admin.firestore(),
                    verifyIdToken: (t) => admin.auth().verifyIdToken(t),
                    authorization: req.get('authorization'),
                    op: asString(body.op),
                    submissionId: asString(body.submissionId),
                    patch: (body.patch && typeof body.patch === 'object') ? body.patch : {},
                    now: () => admin.firestore.Timestamp.now(),
                    logger: functions.logger,
                });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error('company-submissions failed', error);
                return sendJson(res, 500, { status: 'error', message: 'Could not read company submissions.' });
            }
        }

        // Multi-engineer installs (2026-10-22): the company admin divides the
        // held install points, and each engineer reads their notifications.
        // ID token required on all four; see lib/points-split.js.
        if (req.method === 'POST' && SPLIT_ACTIONS[action]) {
            try {
                const result = await SPLIT_ACTIONS[action]({
                    firestore: admin.firestore(),
                    verifyIdToken: (t) => admin.auth().verifyIdToken(t),
                    authorization: req.get('authorization'),
                    body: req.body,
                    now: () => admin.firestore.FieldValue.serverTimestamp(),
                    increment: (n) => admin.firestore.FieldValue.increment(n),
                    loadPending: (t) => store.loadPending(t),
                    logger: functions.logger,
                });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error(`${action} failed`, error);
                return sendJson(res, 500, { status: 'error', message: 'Something went wrong. Please try again.' });
            }
        }

        if (req.method === 'POST' && action === 'claim-rules') {
            try {
                const result = await listPhotoRules({
                    firestore: admin.firestore(),
                    verifyIdToken: (t) => admin.auth().verifyIdToken(t),
                    authorization: req.get('authorization'),
                    logger: functions.logger,
                });
                return sendJson(res, result.status, result.body);
            } catch (error) {
                functions.logger.error('claim-rules failed', error);
                return sendJson(res, 500, { status: 'error' });
            }
        }

        const token = tokenFrom(req);

        // Shape-check before the token is used as a document id, so scanning
        // traffic costs a 404 rather than a Firestore read.
        if (!isValidToken(token)) {
            return wantsJson
                ? sendJson(res, 404, { status: 'not-found' })
                : sendHtml(res, 404, renderUnavailablePage({ reason: 'not-found', logoUrl: LOGO_URL }));
        }

        try {
            if (req.method === 'POST') return await handleConfirm(req, res, token);
            if (req.method === 'GET') return await handlePage(res, token);
            return sendJson(res, 405, { error: 'Method Not Allowed' });
        } catch (error) {
            functions.logger.error('confirm failed', error);
            return wantsJson
                ? sendJson(res, 500, { status: 'error', message: 'Request failed' })
                : sendHtml(res, 500, renderUnavailablePage({ reason: 'error', logoUrl: LOGO_URL }));
        }
    });
});

/** GET ?t=<token> — the page the customer opens. */
async function handlePage(res, token) {
    const pending = await store.loadPending(token);

    if (!pending) {
        return sendHtml(res, 404, renderUnavailablePage({ reason: 'not-found', logoUrl: LOGO_URL }));
    }

    const details = buildDetailsFromRegistration(pending);

    if (pending.status === 'completed') {
        return sendHtml(res, 200, renderConfirmedPage({ details, logoUrl: LOGO_URL }));
    }

    if (pending.status && pending.status !== 'pending') {
        return sendHtml(res, 410, renderUnavailablePage({ reason: 'cancelled', logoUrl: LOGO_URL }));
    }

    if (isExpired(pending.expiresAt)) {
        // No details on an expired link — a lapsed token must not stay a way to
        // read someone's name, phone and installation address.
        return sendHtml(res, 410, renderUnavailablePage({ reason: 'expired', logoUrl: LOGO_URL }));
    }

    // An empty record would put a confirm button under a blank page — nobody
    // should be asked to acknowledge nothing.
    if (!hasAnyDetail(details)) {
        functions.logger.error('pending registration has no displayable details', { token });
        return sendHtml(res, 500, renderUnavailablePage({ reason: 'error', logoUrl: LOGO_URL }));
    }

    // Phone for OTP: prefer the E.164 the app stored; fall back to the bare
    // 10-digit with a +91 default. The page sends the OTP to this number.
    const rawContact = asString(pending.customerContact);
    const digits = asString(pending.customerPhone).replace(/\D/g, '');
    const phoneE164 = rawContact || (digits ? '+91' + digits.slice(-10) : '');

    return sendHtml(
        res,
        200,
        renderPendingPage({
            details,
            // The engineer's photos of the install (2026-10-23), so the
            // customer confirms what they can see, not only what they read.
            photos: installPhotosFrom(pending),
            expiresAt: pending.expiresAt,
            actionUrl: linkFor(token),
            token,
            logoUrl: LOGO_URL,
            otpEnabled: OTP_ENABLED,
            phoneE164,
            otpWidget: { widgetId: MSG91_WIDGET_ID, tokenAuth: MSG91_TOKEN_AUTH },
            // The customer already said yes in the app (their own registration
            // only): the box arrives ticked. Still theirs to untick, and what is
            // POSTed on confirm is what gets recorded.
            marketingPreset: pending.marketingOptInRequested === true,
        }),
    );
}

/**
 * POST ?t=<token> — the customer tapped confirm.
 *
 * The phone verification sits between the review and the write: with OTP on,
 * the page sends MSG91's access token and nothing is written until MSG91 has
 * said which number it belongs to. Everything downstream of this point already
 * assumes it may be called more than once.
 */
async function handleConfirm(req, res, token) {
    const body = (req.body && typeof req.body === 'object') ? req.body : {};

    // Both acknowledgements are required — the page enforces it too, but never
    // trust the page: a registration is a record of consent that was actually given.
    const acknowledgements = {
        acceptedTerms: body.acceptedTerms === true,
        acceptedDataForTraining: body.acceptedDataForTraining === true,
        // Optional and separate from the two above: marketing consent can never
        // be a condition of the warranty (DPDP Act), so it is recorded, not checked.
        acceptedMarketing: body.acceptedMarketing === true,
    };
    if (!acknowledgements.acceptedTerms || !acknowledgements.acceptedDataForTraining) {
        return sendJson(res, 400, {
            status: 'acknowledgements-required',
            message: 'Please accept both acknowledgements to continue.',
        });
    }

    // OTP: MSG91's widget checked the code in the browser and gave it an access
    // token. Ask MSG91 which number that token is for and take the verified
    // phone FROM that answer (never from the client body). store re-checks it
    // against the pending record's customer.
    let verifiedPhone;
    if (OTP_ENABLED) {
        const accessToken = asString(body.otpAccessToken);
        if (!accessToken) {
            return sendJson(res, 401, { status: 'otp-required', message: 'Phone verification is required.' });
        }
        const checked = await verifyOtpAccessToken(accessToken);
        if (!checked.ok) {
            const down = checked.reason === 'not-configured' || checked.reason === 'unreachable';
            return sendJson(res, down ? 503 : 401, {
                status: 'otp-invalid',
                message: down
                    ? 'Phone verification is unavailable right now. Please try again in a moment.'
                    : 'Phone verification failed. Please request a new code.',
            });
        }
        verifiedPhone = checked.phone;
    }

    const result = await store.completeRegistration(token, {
        userAgent: asString(req.get('user-agent')),
        verifiedPhone,
        requirePhoneMatch: OTP_ENABLED,
        acknowledgements,
    });

    if (result.status === 'not-found') return sendJson(res, 404, { status: 'not-found' });
    if (result.status === 'expired') return sendJson(res, 410, { status: 'expired' });
    if (result.status === 'cancelled') {
        return sendJson(res, 409, { status: 'cancelled', message: 'This link is no longer active.' });
    }
    if (result.status === 'phone-mismatch') {
        return sendJson(res, 401, {
            status: 'otp-invalid',
            message: 'That code was verified for a different number than the one on this registration.',
        });
    }

    if (result.status === 'invalid') {
        // The app wrote a record with no owner. Nothing the customer can do,
        // and nothing that should be papered over with a partial write.
        functions.logger.error('pending registration cannot be completed', {
            token,
            reason: result.reason,
        });
        return sendJson(res, 422, {
            status: 'error',
            message: 'This registration is incomplete. Please contact Feston support.',
        });
    }

    if (result.serialFlipped === false && result.serialDocId) {
        functions.logger.warn('serial document not found; registered flag not set', {
            serialDocId: result.serialDocId,
            registeredProductId: result.registeredProductId,
        });
    }

    return sendJson(res, 200, {
        status: 'completed',
        alreadyCompleted: !!result.alreadyCompleted,
        registeredProductId: result.registeredProductId || '',
    });
}

/* ====================================================================== *
 * Solar Super Hero certificate
 * ====================================================================== */

/**
 * Issues the customer's certificate when a registration is created.
 *
 * A TRIGGER rather than a step inside `confirm`, deliberately. Rendering means
 * starting Chrome, and a customer who has just tapped "Confirm" should not be
 * watching a spinner while a browser boots in another datacentre. Decoupling
 * also means a render that fails is retried by the platform on its own, without
 * the registration - which is the part that actually matters - being at risk.
 *
 * Second generation for the resources: Chrome needs far more memory than a
 * default function gets, and a cold start that has to launch it needs longer
 * than 60 seconds. `maxInstances` is a deliberate cap: each instance holds a
 * browser, and an unbounded fan-out on a busy day would be an expensive way to
 * render certificates nobody is waiting on.
 */
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { HERO_ENABLED, WARRANTY_ENABLED, REGISTRATIONS_COLLECTION } = require('./lib/config');
const heroFlow = require('./lib/hero-flow');

exports.issueHeroCertificate = onDocumentCreated(
    {
        document: `${REGISTRATIONS_COLLECTION}/{registrationId}`,
        memory: '1GiB',
        timeoutSeconds: 300,
        maxInstances: 5,
        // Retried by the platform: every failure path here is transient
        // (Chrome, Storage, Firestore contention) and `plan` is idempotent, so
        // a retry re-renders at worst and never issues a second certificate.
        retry: true,
    },
    async (event) => {
        // Also issues this registration's warranty certificate, in the same
        // email (2026-10-22) — see lib/hero-flow.js.
        if (!HERO_ENABLED && !WARRANTY_ENABLED) return;

        const data = event.data && event.data.data();
        const uid = heroFlow.uidFromRegistration(data);
        if (!uid) {
            functions.logger.warn('hero certificate: registration has no userId', {
                registrationId: event.params.registrationId,
            });
            return;
        }

        const result = await heroFlow.issueForUser(uid, {
            logger: functions.logger,
            registrationId: event.params.registrationId,
            registration: data,
        });
        functions.logger.info('hero certificate', {
            uid,
            registrationId: event.params.registrationId,
            ...result,
        });
    },
);
