'use strict';

/**
 * Local runner against the REAL feston-prod database — test points and the
 * Solar Super Hero certificate before anything is deployed.
 *
 *   npm run live                 OTP off: confirm with the two boxes only
 *   npm run live -- --otp        OTP on: a real SMS code from MSG91 to the
 *                                customer's number (2026-12-11). For a number
 *                                that must not get an SMS, add it under the
 *                                widget's Demo Credentials in MSG91.
 *   npm run live -- --port 8090
 *
 * What it does
 *   - Serves the real confirm handler (index.js) on
 *     http://127.0.0.1:8080/app/register/confirm. Open a customer link from the
 *     app with its host replaced by http://127.0.0.1:8080 and confirm it here:
 *     the registration is written to feston-prod, the engineer's points are
 *     credited, and the fraud checks run — exactly what the deployed function
 *     will do.
 *   - Watches registered_products for registrations created while it runs and
 *     issues the Hero certificate for each one, in place of the
 *     issueHeroCertificate trigger (a Firestore trigger only fires in the
 *     cloud). The certificate is rendered with the local Chrome, uploaded to
 *     the feston-prod bucket, and shows in the app and the portal.
 *
 * What it needs
 *   GOOGLE_APPLICATION_CREDENTIALS pointing at a feston-prod service-account key
 *   (Firebase console → Project settings → Service accounts → Generate new
 *   private key). Keep the key OUTSIDE this repo and delete it when testing is
 *   done: it can read and write everything.
 *
 * Safety
 *   - Nothing is deployed and nothing is read from functions/.env.
 *   - Hero email is OFF unless started with --mail (and SMTP_* in the env), so a
 *     test never queues a mail to a real customer by accident.
 *   - Only registrations created AFTER the runner starts get a certificate.
 */

const http = require('node:http');
const fs = require('node:fs');
const Module = require('node:module');

const args = process.argv.slice(2);
const flag = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i !== -1 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const has = (name) => args.includes(`--${name}`);

const PORT = Number(flag('port', 8080));
const CONFIRM_PATH = '/app/register/confirm';
const keyPath = process.env.GOOGLE_APPLICATION_CREDENTIALS || '';

// The project is whichever one the key belongs to: feston-prod, or the
// feston-test copy (2026-10-16), so one runner serves both.
let PROJECT_ID = 'feston-prod';
try {
    PROJECT_ID = JSON.parse(fs.readFileSync(keyPath, 'utf8')).project_id || PROJECT_ID;
} catch {
    /* reported below */
}
const BUCKET = `${PROJECT_ID}.firebasestorage.app`;
const IS_PROD = PROJECT_ID === 'feston-prod';

// The confirm page signs the customer in for the OTP with this project's web
// app, so the ID token it sends back is one this runner's project accepts.
if (PROJECT_ID === 'feston-test') {
    process.env.CONFIRM_FIREBASE_API_KEY = 'AIzaSyC8WpUZwf05TLVrirSwO_wtpHCrVjBIo9w';
    process.env.CONFIRM_FIREBASE_AUTH_DOMAIN = 'feston-test.firebaseapp.com';
    process.env.CONFIRM_FIREBASE_PROJECT_ID = 'feston-test';
    process.env.CONFIRM_FIREBASE_APP_ID = '1:910738295581:web:45ec6d3ac93d795516eff4';
}
if (!keyPath || !fs.existsSync(keyPath)) {
    console.error('');
    console.error('  GOOGLE_APPLICATION_CREDENTIALS is not set, or the file does not exist.');
    console.error('  Download a feston-prod service-account key (Firebase console → Project settings →');
    console.error('  Service accounts → Generate new private key), save it OUTSIDE the repo, then:');
    console.error('');
    console.error('    $env:GOOGLE_APPLICATION_CREDENTIALS = "C:\\feston-keys\\feston-prod.json"');
    console.error('    npm run live');
    console.error('');
    process.exit(1);
}

// Config is read when index.js loads, so all of this comes first. Set here,
// never in functions/.env, which `firebase deploy` would ship to production.
process.env.GCLOUD_PROJECT = PROJECT_ID;
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: PROJECT_ID, storageBucket: BUCKET });
// Always 127.0.0.1 (2026-10-20): chat apps turn http://127.0.0.1:8080/… into a
// tappable link but leave http://localhost:8080/… as plain text, and the page
// posts back to this same address, so app links and runner must agree.
const HOST = '127.0.0.1';
process.env.CONFIRM_PUBLIC_BASE_URL = `http://${HOST}:${PORT}${CONFIRM_PATH}`;
process.env.CONFIRM_OTP_ENABLED = has('otp') ? 'true' : 'false';
// MSG91 (2026-12-11): the portal's SMS codes, and this page's with --otp, are
// confirmed with the account's AuthKey. It is read from a file kept OUTSIDE the
// repo — MSG91_AUTHKEY=... on a line of its own — and never from functions/.env.
const MSG91_KEYS_FILE = process.env.MSG91_KEYS_FILE || require('node:path').join(require('node:os').homedir(), 'Downloads', 'feston-sms.txt');
try {
    for (const line of fs.readFileSync(MSG91_KEYS_FILE, 'utf8').split(/\r?\n/)) {
        const m = /^\s*(MSG91_AUTHKEY|MSG91_WIDGET_ID|MSG91_TOKEN)\s*=\s*(\S+)\s*$/.exec(line);
        if (!m) continue;
        // The file calls the widget token MSG91_TOKEN; the config, MSG91_TOKEN_AUTH.
        const name = m[1] === 'MSG91_TOKEN' ? 'MSG91_TOKEN_AUTH' : m[1];
        if (!process.env[name]) process.env[name] = m[2];
    }
} catch {
    /* reported below */
}
console.log(
    process.env.MSG91_AUTHKEY
        ? '  SMS codes: MSG91 AuthKey loaded.'
        : `  SMS codes: NO MSG91 AuthKey (${MSG91_KEYS_FILE} not found or has no MSG91_AUTHKEY line) - phone codes cannot be confirmed.`,
);
// Email is OFF unless --mail is given (2026-10-23): with SMTP_* set in the
// environment, --mail sends the certificate / warranty emails for registrations
// made while the runner is up — use a Feston or your own address as the customer.
const MAIL = has('mail');
process.env.HERO_EMAIL_ENABLED = MAIL ? 'true' : 'false';

// firebase-functions and cors only wrap the handler; everything else is real.
const originalLoad = Module._load;
Module._load = function patchedLoad(request, ...rest) {
    if (request === 'firebase-functions') {
        return {
            https: { onRequest: (handler) => handler },
            logger: { error: console.error, warn: console.warn, info: console.log },
        };
    }
    if (request === 'cors') return () => (req, res, next) => next();
    return originalLoad.call(this, request, ...rest);
};
const api = require('../index');
Module._load = originalLoad;

const admin = require('firebase-admin');
const heroFlow = require('../lib/hero-flow');
const { REGISTRATIONS_COLLECTION } = require('../lib/config');

// --- request / response adapters (same shape as scripts/dev-server.js) -------

function readBody(req) {
    return new Promise((resolve) => {
        let raw = '';
        req.on('data', (chunk) => (raw += chunk));
        req.on('end', () => {
            try {
                resolve(raw ? JSON.parse(raw) : {});
            } catch {
                resolve({});
            }
        });
    });
}

function adaptRes(nodeRes) {
    return {
        statusCode: 200,
        _headers: {},
        set(name, value) {
            this._headers[name] = value;
            return this;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            nodeRes.writeHead(this.statusCode, { ...this._headers, 'Content-Type': 'application/json' });
            nodeRes.end(JSON.stringify(payload, null, 2));
            return this;
        },
        send(payload) {
            nodeRes.writeHead(this.statusCode, this._headers);
            nodeRes.end(payload);
            return this;
        },
    };
}

const adaptReq = (nodeReq, path, query, body) => ({
    method: nodeReq.method,
    path,
    query,
    body,
    headers: nodeReq.headers,
    get: (name) => nodeReq.headers[String(name).toLowerCase()],
});

// --- server ------------------------------------------------------------------

const server = http.createServer(async (nodeReq, nodeRes) => {
    const url = new URL(nodeReq.url, `http://localhost:${PORT}`);
    const query = Object.fromEntries(url.searchParams.entries());

    if (nodeReq.method === 'OPTIONS') {
        nodeRes.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        });
        return nodeRes.end();
    }

    if (url.pathname === CONFIRM_PATH) {
        const body = nodeReq.method === 'POST' ? await readBody(nodeReq) : {};
        nodeRes.setHeader('Access-Control-Allow-Origin', '*');
        try {
            return await api.confirm(adaptReq(nodeReq, CONFIRM_PATH, query, body), adaptRes(nodeRes));
        } catch (error) {
            console.error('  confirm handler failed:', error);
            nodeRes.writeHead(500, { 'Content-Type': 'text/plain' });
            return nodeRes.end('Error — see the terminal.');
        }
    }

    nodeRes.writeHead(404, { 'Content-Type': 'text/plain' });
    nodeRes.end(`Not found. Open a customer link with its host replaced by http://${HOST}:${PORT}`);
});

// --- Hero certificate, in place of the cloud trigger -------------------------

const startedAt = admin.firestore.Timestamp.now();
const seen = new Set();

function watchRegistrations() {
    admin
        .firestore()
        .collection(REGISTRATIONS_COLLECTION)
        .where('createdAt', '>', startedAt)
        .onSnapshot(
            (snap) => {
                for (const change of snap.docChanges()) {
                    if (change.type !== 'added' || seen.has(change.doc.id)) continue;
                    seen.add(change.doc.id);
                    // Firestore orders a STRING after every Timestamp, so older
                    // rows whose createdAt was saved as text also match the
                    // query. Only a real Timestamp from after start counts —
                    // never issue a certificate for an old, real customer.
                    const created = change.doc.get('createdAt');
                    if (!(created instanceof admin.firestore.Timestamp) || created.toMillis() <= startedAt.toMillis()) continue;
                    void issueHero(change.doc.id, change.doc.data());
                }
            },
            (error) => console.error('  watching registrations failed:', error.message),
        );
}

async function issueHero(registrationId, data) {
    const uid = heroFlow.uidFromRegistration(data);
    const label = `${registrationId} (${data.Serialnumber || data.serialnumber || 'no serial'})`;
    if (!uid) {
        console.log(`  hero: ${label} has no customer account (userId), so no certificate — same as in the cloud.`);
        return;
    }
    console.log(`  hero: registration ${label} — issuing for customer ${uid}…`);
    try {
        // The registration too, so its warranty certificate is issued with the
        // hero one — as the cloud trigger does (index.js).
        const result = await heroFlow.issueForUser(uid, { logger: console, registrationId, registration: data });
        console.log('  hero: done', JSON.stringify(result));
    } catch (error) {
        console.error('  hero: failed', error);
    }
}

server.listen(PORT, () => {
    console.log('');
    console.log(`  Feston confirm — LOCAL runner against ${PROJECT_ID}`);
    console.log('  ────────────────────────────────────────────────');
    console.log(`  Confirm page : http://${HOST}:${PORT}${CONFIRM_PATH}?t=<token>`);
    console.log(`  OTP          : ${!has('otp') ? 'OFF (two boxes and Confirm)' : 'ON, real SMS code from MSG91'}`);
    console.log(
        IS_PROD
            ? '  Database     : feston-prod (REAL) — points, registrations, certificates are real rows'
            : `  Database     : ${PROJECT_ID} (TEST copy) — live data is not touched`,
    );
    console.log(`  Hero email   : ${MAIL ? (process.env.SMTP_HOST ? 'ON via ' + process.env.SMTP_USER : 'requested (--mail) but no SMTP_* set — nothing will send') : 'off (start with --mail to send)'}`);
    console.log('');
    if (IS_PROD) {
        console.log('  Take a customer link from the app, replace');
        console.log('    https://feston-prod.web.app');
        console.log(`  with http://${HOST}:${PORT} and open it in this computer's browser.`);
    } else {
        console.log('  The test build of the app already links here; on a USB phone run');
        console.log(`    adb reverse tcp:${PORT} tcp:${PORT}`);
    }
    console.log('  Ctrl+C to stop.');
    console.log('');
    watchRegistrations();
});
