'use strict';

/**
 * The confirmation page.
 *
 * Rendered server-side as a single self-contained document. When OTP is on it
 * additionally loads MSG91's OTP widget script (verify.msg91.com) to send and
 * check the SMS code; that is the one external dependency, and only on the
 * OTP path. The customer opening this link is on a phone, often on mobile
 * data, straight after an installer handed them the screen.
 *
 * Styling follows the Feston public register page: gold hairline, Feston blue
 * for actions, everything else quiet.
 */

const { escapeHtml, humaniseSeconds } = require('./format');
const { toDisplaySections } = require('./snapshot');
const { secondsRemaining, toMillis } = require('./expiry');
const { FAVICON_DATA_URI } = require('./favicon');

const BRAND_BLUE = '#0d54a9';
const BRAND_BLUE_DARK = '#094391';
const BRAND_GOLD = '#c5a467';

const COMPANY_NAME = 'Feston S.E.V. Pvt. Ltd.';
const COMPANY_ADDRESS =
    'Survey No. 308/1A/5, Chettipedu Village Thandalam Post, Sriperumpudur Taluk,<br />Thandalam, Kancheepuram, Tamil Nadu, 602105';
const COMPANY_SITE = 'https://www.festonsev.com';

const { FESTON_WORDMARK_DATA_URI } = require('./brand');
const { FONT_FACE_CSS } = require('./fonts');

function styles() {
    return `
    ${FONT_FACE_CSS}
    *, *::before, *::after { box-sizing: border-box; }
    /* Type and colour mirror the mobile app's tokens so the link the customer
       opens looks like the app that handed it over: Exo 2 for headings, Inter
       for body (feston/src/theme/typography.ts), brand blue #055CA7 and the
       cool #F4F7FB canvas that white cards lift off (theme/colors.ts).
       Both faces are embedded above (lib/fonts.js) rather than fetched, so the
       page keeps its typography with no network beyond the one that delivered
       it. The system stack stays in each stack for anything the Latin subset
       does not cover — a Tamil name renders in the platform font, as it would
       have anyway. */
    :root {
      --font-head: "Exo 2", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-body: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --canvas: #F4F7FB;
      --ink: #101828;
      --ink-muted: #5B6B7F;
      --hairline: #E4EAF2;
    }
    body {
      margin: 0;
      background: var(--canvas);
      color: var(--ink);
      font-family: var(--font-body);
      -webkit-font-smoothing: antialiased;
    }
    .goldband { height: 4px; background: ${BRAND_GOLD}; }
    main { max-width: 640px; margin: 0 auto; padding: 28px 16px 40px; }
    .brand { text-align: center; margin-bottom: 20px; }
    img.wordmark { height: 44px; width: auto; display: inline-block; }
    h1 {
      font-family: var(--font-head); font-size: 24px; font-weight: 600;
      line-height: 32px; text-align: center; margin: 0; letter-spacing: -.2px;
    }
    .rule { width: 60px; height: 2px; background: ${BRAND_GOLD}; margin: 10px auto 0; }
    .lede {
      text-align: center; color: var(--ink-muted);
      font-size: 15px; line-height: 24px; margin: 12px auto 0; max-width: 30rem;
    }
    .card {
      background: #fff; border-radius: 14px; padding: 22px 20px;
      box-shadow: 0 1px 2px rgba(16,24,40,.06); border: 1px solid var(--hairline);
      margin-top: 20px;
    }
    .section + .section { margin-top: 26px; }
    /* Install photos (2026-10-23): a grid of thumbnails, each opening full size. */
    .photos-note { margin: -6px 0 12px; font-size: 13px; color: var(--ink-muted); }
    .photos { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 12px; }
    .photos a { display: block; text-decoration: none; color: var(--ink-muted); font-size: 12px; }
    .photos img {
      display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover;
      border-radius: 8px; border: 1px solid var(--hairline); margin-bottom: 6px; background: #f3f4f6;
    }
    /* Section headings were 13px semibold on a hairline — the same weight as the
       values beneath them, so the page read as one undifferentiated list. Exo 2
       at 16 with a short brand rule gives the eye somewhere to land. */
    .section-title {
      font-family: var(--font-head);
      font-size: 16px; font-weight: 600; color: var(--ink);
      margin: 0 0 14px; padding-bottom: 10px;
      border-bottom: 1px solid var(--hairline); position: relative;
    }
    .section-title::after {
      content: ""; position: absolute; left: 0; bottom: -1px;
      width: 28px; height: 2px; background: ${BRAND_BLUE};
    }
    dl { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 16px; margin: 0; }
    dl > div.wide { grid-column: 1 / -1; }
    dt {
      font-size: 11px; letter-spacing: .5px; text-transform: uppercase;
      color: var(--ink-muted); margin-bottom: 3px; font-weight: 500;
    }
    dd { margin: 0; font-size: 15px; line-height: 22px; color: var(--ink); word-break: break-word; }
    /* The facts a customer actually checks — serial, model, warranty date — are
       the reason the page exists, so they carry weight the postal code does not. */
    dd.mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      letter-spacing: .5px; font-weight: 600; color: ${BRAND_BLUE};
    }
    @media (max-width: 460px) { dl { grid-template-columns: 1fr; } }

    /* A sub-heading inside a section — "Battery 2" when more than one was
       installed. Subordinate to .section-title (a step smaller, no rule), but
       still Exo 2: each battery under it is a registered product in its own
       right, not a footnote to the one above. */
    .subhead {
      font-family: var(--font-head); font-size: 14px; font-weight: 600;
      color: var(--ink); margin: 0 0 10px;
    }
    dl + .subhead { margin-top: 18px; }

    .notice {
      margin-top: 18px; border-radius: 10px; padding: 12px 14px;
      font-size: 13px; line-height: 1.5;
    }
    .notice-amber { background: #fffbeb; border: 1px solid #fde68a; color: #92400e; }
    .notice-red { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; }

    .actions { margin-top: 22px; }
    /* 500, not 600: the app has no Inter SemiBold — its own primary buttons are
       labelLarge, which is Inter Medium (feston/src/theme/typography.ts). Asking
       for a weight the family does not ship would have the browser synthesise
       one, which is heavier and blurrier than the button in the app this link
       came from. */
    button.primary {
      width: 100%; border: 0; border-radius: 10px; cursor: pointer;
      background: ${BRAND_BLUE}; color: #fff; font-size: 15px; font-weight: 500;
      padding: 15px 16px; font-family: inherit;
    }
    button.primary:hover:not(:disabled) { background: ${BRAND_BLUE_DARK}; }
    button.primary:disabled { opacity: .55; cursor: not-allowed; }
    .disclaimer { margin: 12px 2px 0; font-size: 12px; line-height: 1.5; color: #6b7280; text-align: center; }
    .error { margin-top: 10px; font-size: 13px; color: #b91c1c; text-align: center; }

    .status-icon {
      width: 52px; height: 52px; border-radius: 50%; margin: 0 auto 14px;
      display: flex; align-items: center; justify-content: center; font-size: 26px;
    }
    .status-ok { background: rgba(13,84,169,.10); color: ${BRAND_BLUE}; }
    .status-warn { background: #fef3c7; color: #b45309; }
    .centred { text-align: center; }
    .centred h2 {
      font-family: var(--font-head); font-size: 20px; font-weight: 600;
      line-height: 28px; margin: 0 0 8px;
    }
    .centred p { margin: 0 auto; color: var(--ink-muted); font-size: 15px; line-height: 24px; max-width: 26rem; }

    footer { border-top: 1px solid #e5e7eb; background: #fff; padding: 20px 16px 26px; margin-top: 30px; }
    footer .inner { max-width: 640px; margin: 0 auto; text-align: center; }
    footer .co { font-family: var(--font-head); font-size: 15px; font-weight: 600; color: ${BRAND_BLUE}; margin: 0; }
    /* Was 11.5px #6b7280 — below the size and contrast where a postal address is
       comfortably readable, on the one block a customer may need to act on. */
    footer .addr, footer .terms { font-size: 12.5px; color: var(--ink-muted); line-height: 1.7; margin: 8px 0 0; }
    footer a { color: ${BRAND_BLUE}; font-weight: 500; }

    .acks { display: grid; gap: 12px; margin: 4px 0 18px; }
    .ack { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; line-height: 1.5; color: #374151; cursor: pointer; }
    .ack input { margin: 2px 0 0; width: 18px; height: 18px; flex: 0 0 auto; accent-color: ${BRAND_BLUE}; }
    .ack a { color: ${BRAND_BLUE}; font-weight: 500; }
    .ack-optional { padding-top: 12px; border-top: 1px dashed #e5e7eb; color: #4b5563; }
    .ack-optional em { font-style: normal; font-weight: 600; color: #6b7280; }
    .otp-input {
      width: 100%; text-align: center; letter-spacing: 8px; font-size: 22px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      padding: 12px; border: 1px solid #cbd5e1; border-radius: 10px; margin-bottom: 12px;
    }
    .otp-links { display: flex; justify-content: space-between; margin-top: 12px; }
    .otp-captcha { margin: 4px 0 14px; min-height: 0; overflow-x: auto; }
    button.linkbtn { background: none; border: 0; color: ${BRAND_BLUE}; font-size: 13px; font-weight: 500; cursor: pointer; padding: 6px; font-family: inherit; }
    [hidden] { display: none !important; }
  `;
}

/**
 * The masthead. Renders the real Feston wordmark — the same embedded asset the
 * mobile app draws (lib/brand.js), so the page the customer is handed carries
 * the same mark as the app that handed it over.
 *
 * `CONFIRM_LOGO_URL` still wins if it is set, so marketing can point at a hosted
 * asset without a code change. The embedded mark is the default rather than the
 * fallback, because the previous default — the letters "FESTON" set in the
 * system font — read as an unfinished page rather than as a brand.
 *
 * The tagline is part of the wordmark artwork, so it is not repeated as text.
 */
function renderBrand(logoUrl) {
    const src = logoUrl || FESTON_WORDMARK_DATA_URI;
    return `
    <div class="brand">
      <img class="wordmark" src="${escapeHtml(src)}" alt="Feston — always on" />
    </div>`;
}

/**
 * Splits a section's rows into blocks: an optional sub-heading followed by the
 * label/value pairs that belong under it.
 *
 * A `{heading}` row — "Battery 1", "Battery 2" — carries no value of its own; it
 * names the rows after it. It gets a block rather than a cell in the shared grid
 * for two reasons. `<dl>` admits only `<dt>`/`<dd>` groups, so a bare heading has
 * nowhere valid to sit inside one; and a `<dl>` per block lays each battery out
 * on a grid of its own, so a battery missing a field cannot push the next one's
 * values into the opposite column.
 */
function toBlocks(rows) {
    const blocks = [];

    for (const row of rows) {
        if (row.heading || !blocks.length) blocks.push({ heading: row.heading || '', rows: [] });
        if (!row.heading) blocks[blocks.length - 1].rows.push(row);
    }

    // A heading with nothing under it would announce a battery whose every
    // field was empty and therefore dropped.
    return blocks.filter((block) => block.rows.length);
}

function renderBlock(block) {
    const heading = block.heading ? `<h3 class="subhead">${escapeHtml(block.heading)}</h3>\n        ` : '';
    return `${heading}<dl>
          ${block.rows
              .map(
                  (row) => `<div${row.wide ? ' class="wide"' : ''}>
            <dt>${escapeHtml(row.label)}</dt>
            <dd${row.mono ? ' class="mono"' : ''}>${escapeHtml(row.value)}</dd>
          </div>`,
              )
              .join('\n          ')}
        </dl>`;
}

/** The engineer's photos of the install, as a thumbnail grid; nothing when there are none. */
function renderPhotos(photos) {
    const list = Array.isArray(photos) ? photos.filter((p) => p && /^https:\/\//i.test(String(p.url || ''))) : [];
    if (!list.length) return '';
    return `
      <div class="section">
        <h2 class="section-title">Installation photos</h2>
        <p class="photos-note">Taken by the engineer at your site. Tap one to see it full size.</p>
        <div class="photos">
          ${list
              .map(
                  (p) => `<a href="${escapeHtml(p.url)}" target="_blank" rel="noopener">
            <img src="${escapeHtml(p.url)}" alt="${escapeHtml(p.label)}" loading="lazy" />
            <span>${escapeHtml(p.label)}</span>
          </a>`,
              )
              .join('\n          ')}
        </div>
      </div>`;
}

function renderSections(details) {
    return toDisplaySections(details)
        .map(
            (section) => `
      <div class="section">
        <h2 class="section-title">${escapeHtml(section.title)}</h2>
        ${toBlocks(section.rows).map(renderBlock).join('\n        ')}
      </div>`,
        )
        .join('\n');
}

function shell({ title, logoUrl, body, script = '' }) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${escapeHtml(title)}</title>
<link rel="icon" type="image/png" href="${FAVICON_DATA_URI}" />
<style>${styles()}</style>
</head>
<body>
<div class="goldband"></div>
<main>
${renderBrand(logoUrl)}
${body}
</main>
<footer>
  <div class="inner">
    <p class="co">${escapeHtml(COMPANY_NAME)}</p>
    <p class="addr">${COMPANY_ADDRESS}</p>
    <p class="terms">*For full terms and conditions, visit
      <a href="${COMPANY_SITE}" target="_blank" rel="noopener">www.festonsev.com</a></p>
  </div>
</footer>
${script}
</body>
</html>`;
}

/** Masks a phone for display: keeps the last 4 digits, dots the rest. */
function maskPhone(e164) {
    const s = String(e164 || '').replace(/[^\d+]/g, '');
    if (s.replace(/\D/g, '').length < 4) return s || 'your phone';
    return s.slice(0, s.length - 4).replace(/\d/g, '•') + s.slice(-4);
}

/**
 * The live page: details, the two acknowledgements, and confirmation.
 *
 * Both acknowledgements (terms, data-for-training) must be ticked before the
 * primary button enables. With OTP on, the button sends a one-time code via
 * MSG91 to the customer's number and the registration is POSTed only after the
 * code is verified (the server re-checks MSG91's access token). With
 * OTP off it posts straight away. The countdown is a courtesy — the real expiry
 * is re-checked on the server when the request lands.
 */
function renderPendingPage({ details, photos = [], expiresAt, actionUrl, token, logoUrl, otpEnabled, phoneE164, otpWidget, marketingPreset = false }) {
    const remaining = secondsRemaining(expiresAt);
    // The code needs a number to go to and MSG91's widget to send it with.
    const otp = !!otpEnabled && !!phoneE164 && !!(otpWidget && otpWidget.widgetId && otpWidget.tokenAuth);
    const masked = maskPhone(phoneE164);
    const primaryLabel = otp ? 'Verify phone &amp; register' : 'Confirm and complete registration';
    const disclaimer = otp
        ? 'We will send a one-time code to <strong>' + escapeHtml(masked) + '</strong> to confirm it is you.'
        : 'By confirming, you acknowledge that the details above are correct and belong to you. Your product will be registered to your Feston account.';

    const body = `
<h1>Confirm your registration</h1>
<div class="rule"></div>
<p class="lede">Your installer has filled these in for you. Check they are right, tick the
two required boxes, and confirm — your warranty starts the moment you do.</p>

<div class="notice notice-amber" id="expiry-notice">
  This link expires in <strong id="countdown">${escapeHtml(humaniseSeconds(remaining))}</strong>.
</div>

<div class="card" id="details-card">
${renderSections(details)}
${renderPhotos(photos)}
</div>

<div class="actions" id="action-area">
  <div class="acks">
    <label class="ack">
      <input type="checkbox" id="ack-terms" />
      <span>I have read and agree to the <a href="${COMPANY_SITE}" target="_blank" rel="noopener">Terms &amp; Conditions</a> and warranty terms.</span>
    </label>
    <label class="ack">
      <input type="checkbox" id="ack-data" />
      <span>I agree that Feston may use my registration and product data to improve and train its products and services.</span>
    </label>
    <label class="ack ack-optional">
      <input type="checkbox" id="ack-marketing"${marketingPreset ? ' checked' : ''} />
      <span>Send me offers, product updates and service reminders from Feston on WhatsApp, SMS and email. <em>Optional</em> — your warranty is the same either way, and you can ask us to stop at any time.</span>
    </label>
  </div>
  ${otp ? '<div class="otp-captcha" id="otp-captcha"></div>' : ''}
  <button class="primary" id="confirm-btn" type="button" disabled>${primaryLabel}</button>
  <p class="disclaimer">${disclaimer}</p>
  <p class="error" id="error-text" hidden></p>
</div>

<div class="actions" id="otp-area" hidden>
  <h1>Verify your phone</h1>
  <div class="rule"></div>
  <p class="lede">Enter the 6-digit code sent to <strong>${escapeHtml(masked)}</strong> to complete your registration.</p>
  <input class="otp-input" id="otp-code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="------" />
  <button class="primary" id="otp-verify-btn" type="button">Verify &amp; register</button>
  <div class="otp-links">
    <button class="linkbtn" id="otp-resend-btn" type="button">Resend code</button>
    <button class="linkbtn" id="otp-back-btn" type="button">Back</button>
  </div>
  <p class="error" id="otp-error" hidden></p>
</div>

<div id="done-area" hidden>
  <div class="card centred">
    <div class="status-icon status-ok">&#10003;</div>
    <h2>You're registered</h2>
    <p>Your Feston warranty is active from today. You'll find it, and your
    warranty certificate, under <strong>My Products</strong> in the Feston app.</p>
  </div>
</div>

<div id="lapsed-area" hidden>
  <div class="card centred">
    <div class="status-icon status-warn">&#9201;</div>
    <h2>This link has expired</h2>
    <p>For your security, confirmation links stay active for a limited time.
    Please ask for a new link from the Feston app.</p>
  </div>
</div>
`;

    const injected =
        `var expiresAtMs = ${Number(toMillis(expiresAt)) || 0};` +
        `var actionUrl = ${JSON.stringify(actionUrl)};` +
        `var token = ${JSON.stringify(token)};` +
        `var OTP_ON = ${otp ? 'true' : 'false'};` +
        // MSG91 wants the number as digits with the country code and no plus.
        `var PHONE = ${JSON.stringify(String(phoneE164 || '').replace(/\D/g, ''))};` +
        `var WIDGET = ${JSON.stringify(otp ? { widgetId: otpWidget.widgetId, tokenAuth: otpWidget.tokenAuth } : null)};` +
        `var PRIMARY = ${JSON.stringify(otp ? 'Verify phone & register' : 'Confirm and complete registration')};`;

    // MSG91's widget script is loaded by the runtime itself, and only when OTP
    // is on, so the page stays a single request otherwise.
    const imports = '';

    const script =
        `<script type="module">\n` +
        imports +
        injected +
        PAGE_RUNTIME +
        `\n</script>`;

    return shell({ title: 'Confirm your registration — Feston', logoUrl, body, script });
}

/**
 * Client runtime for the pending page. Plain concatenated JS (no template
 * literals) so it can be embedded without escaping. Reads the `var`s injected
 * above it. With OTP_ON it loads MSG91's OTP widget script (2026-12-11), which
 * shows an "I am human" box above the button and sends / checks the SMS code;
 * the access token a correct code returns is what gets posted to the server.
 */
const PAGE_RUNTIME = `
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var ackTerms = $('ack-terms'), ackData = $('ack-data'), ackMarketing = $('ack-marketing');
  var btn = $('confirm-btn'), errorText = $('error-text'), countdown = $('countdown');
  var actionArea = $('action-area'), detailsCard = $('details-card'), expiryNotice = $('expiry-notice');
  var doneArea = $('done-area'), lapsedArea = $('lapsed-area');
  var otpArea = $('otp-area'), otpError = $('otp-error'), otpVerifyBtn = $('otp-verify-btn');
  var otpResendBtn = $('otp-resend-btn'), otpBackBtn = $('otp-back-btn'), otpCode = $('otp-code');

  function human(t) {
    var s = Math.max(0, Math.floor(t));
    if (s < 60) return s + (s === 1 ? ' second' : ' seconds');
    var m = Math.floor(s / 60);
    if (m < 60) return m + (m === 1 ? ' minute' : ' minutes');
    var h = Math.floor(m / 60), rem = m % 60;
    var hrs = h + (h === 1 ? ' hour' : ' hours');
    return rem ? hrs + ' ' + rem + (rem === 1 ? ' minute' : ' minutes') : hrs;
  }
  function hideAll() { detailsCard.hidden = true; actionArea.hidden = true; expiryNotice.hidden = true; otpArea.hidden = true; }
  function showLapsed() { hideAll(); lapsedArea.hidden = false; }
  function showDone() { hideAll(); doneArea.hidden = false; }
  function tick() {
    if (!expiresAtMs) return;
    var left = Math.floor((expiresAtMs - Date.now()) / 1000);
    if (left <= 0) { showLapsed(); return; }
    countdown.textContent = human(left);
    setTimeout(tick, 1000);
  }
  tick();

  function bothChecked() { return !!(ackTerms.checked && ackData.checked); }
  function refreshBtn() { btn.disabled = !bothChecked(); }
  ackTerms.addEventListener('change', refreshBtn);
  ackData.addEventListener('change', refreshBtn);
  refreshBtn();

  function fail(el, msg) { el.textContent = msg; el.hidden = false; }
  function register(otpAccessToken) {
    // Marketing consent is OPTIONAL and separate (DPDP): read as ticked or not, never required.
    var payload = { token: token, acceptedTerms: true, acceptedDataForTraining: true, acceptedMarketing: !!(ackMarketing && ackMarketing.checked) };
    if (otpAccessToken) payload.otpAccessToken = otpAccessToken;
    // POST to THIS page's own URL (same-origin; the token is already in ?t=).
    // Using the current URL rather than the absolute link base avoids a
    // cross-origin fetch when the served origin differs from that base — e.g.
    // opening the page on localhost while the base is a LAN IP.
    var postUrl = window.location.pathname + window.location.search;
    return fetch(postUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function (res) { return res.json().then(function (b) { return { ok: res.ok, body: b }; }); });
  }
  function done(r) {
    if (r.body && r.body.status === 'completed') { showDone(); return true; }
    if (r.body && r.body.status === 'expired') { showLapsed(); return true; }
    return false;
  }
  function otpMessage(err) {
    var m = String((err && (err.message || err.error || err.msg)) || (typeof err === 'string' ? err : '')).trim();
    var l = m.toLowerCase();
    if (l.indexOf('captcha') >= 0) return 'Please tick the "I am human" box above, then try again.';
    if (l.indexOf('expire') >= 0) return 'That code has expired. Tap Resend code.';
    if (l.indexOf('invalid') >= 0 || l.indexOf('not match') >= 0 || l.indexOf('incorrect') >= 0 || l.indexOf('wrong') >= 0) return 'That code is not correct. Please try again.';
    if (l.indexOf('limit') >= 0 || l.indexOf('block') >= 0 || l.indexOf('too many') >= 0 || l.indexOf('max') >= 0) return 'Too many attempts. Please wait a few minutes and try again.';
    return m || 'Verification failed. Please try again.';
  }

  function confirmNoOtp() {
    btn.disabled = true; btn.textContent = 'Registering...'; errorText.hidden = true;
    register(null).then(function (r) {
      if (done(r)) return;
      throw new Error((r.body && r.body.message) || 'Could not complete the registration right now.');
    }).catch(function (err) { btn.disabled = false; btn.textContent = PRIMARY; fail(errorText, err.message); });
  }

  // --- MSG91 OTP widget ----------------------------------------------------
  // exposeMethods: the widget draws nothing but its captcha box; this page
  // keeps its own screens and calls window.sendOtp / verifyOtp / retryOtp.
  var widgetState = 'idle', reqId = '';
  function text(d) { return (d && typeof d.message === 'string') ? d.message : (typeof d === 'string' ? d : ''); }
  function bad(d) { return !!(d && (d.type === 'error' || d.hasError === true)); }
  function loadWidget() {
    if (widgetState !== 'idle') return;
    widgetState = 'loading';
    window.configuration = {
      widgetId: WIDGET.widgetId, tokenAuth: WIDGET.tokenAuth, exposeMethods: true, captchaRenderId: 'otp-captcha',
      success: function () {}, failure: function () {}
    };
    var s = document.createElement('script');
    s.src = 'https://verify.msg91.com/otp-provider.js';
    s.charset = 'utf-8';
    s.onload = function () {
      try { window.initSendOTP(window.configuration); widgetState = 'ready'; } catch (e) { widgetState = 'failed'; }
    };
    s.onerror = function () { widgetState = 'failed'; };
    document.head.appendChild(s);
  }
  function showCodeScreen() {
    actionArea.hidden = true; detailsCard.hidden = true; expiryNotice.hidden = true; otpArea.hidden = false;
    otpError.hidden = true;
    if (otpCode) { otpCode.value = ''; otpCode.focus(); }
  }
  function sendOtp() {
    errorText.hidden = true;
    if (widgetState !== 'ready' || typeof window.sendOtp !== 'function') {
      fail(errorText, widgetState === 'failed'
        ? 'Phone verification could not load. Check your connection and reload this page.'
        : 'Phone verification is still loading. Please try again in a moment.');
      return;
    }
    if (typeof window.isCaptchaVerified === 'function' && !window.isCaptchaVerified()) {
      fail(errorText, 'Please tick the "I am human" box above, then tap the button again.');
      return;
    }
    btn.disabled = true; btn.textContent = 'Sending code...';
    var settled = false;
    function failed(err) {
      if (settled) return; settled = true;
      btn.disabled = !bothChecked(); btn.textContent = PRIMARY;
      fail(errorText, otpMessage(err));
    }
    var timer = setTimeout(function () { failed({ message: 'The code request did not come back. Please try again.' }); }, 45000);
    try {
      window.sendOtp(PHONE, function (data) {
        clearTimeout(timer);
        if (bad(data)) { failed(data); return; }
        if (settled) return; settled = true;
        reqId = text(data);
        btn.disabled = !bothChecked(); btn.textContent = PRIMARY;
        showCodeScreen();
      }, function (err) { clearTimeout(timer); failed(err); });
    } catch (e) { clearTimeout(timer); failed(e); }
  }
  function resendOtp() {
    if (!reqId || typeof window.retryOtp !== 'function') { otpArea.hidden = true; actionArea.hidden = false; detailsCard.hidden = false; expiryNotice.hidden = false; sendOtp(); return; }
    otpError.hidden = true; otpResendBtn.disabled = true;
    // null: the widget's own default resend channel (SMS).
    window.retryOtp(null, function (data) {
      otpResendBtn.disabled = false;
      if (bad(data)) { fail(otpError, otpMessage(data)); return; }
      fail(otpError, 'A new code has been sent.');
    }, function (err) { otpResendBtn.disabled = false; fail(otpError, otpMessage(err)); }, reqId);
  }
  function verifyOtp() {
    var code = (otpCode.value || '').replace(/\\D/g, '');
    if (code.length < 6) { fail(otpError, 'Enter the 6-digit code.'); return; }
    if (typeof window.verifyOtp !== 'function') { fail(otpError, 'Please tap Resend code.'); return; }
    otpError.hidden = true; otpVerifyBtn.disabled = true; otpVerifyBtn.textContent = 'Verifying...';
    function failed(err) { otpVerifyBtn.disabled = false; otpVerifyBtn.textContent = 'Verify & register'; fail(otpError, otpMessage(err)); }
    try {
      window.verifyOtp(code, function (data) {
        var accessToken = text(data);
        if (bad(data) || !accessToken) { failed(data); return; }
        register(accessToken).then(function (r) {
          if (done(r)) return;
          throw new Error((r.body && r.body.message) || 'Could not complete the registration.');
        }).catch(failed);
      }, failed, reqId || undefined);
    } catch (e) { failed(e); }
  }
  if (OTP_ON) loadWidget();

  btn.addEventListener('click', function () {
    if (!bothChecked()) return;
    if (OTP_ON) { sendOtp(); } else { confirmNoOtp(); }
  });
  if (otpVerifyBtn) otpVerifyBtn.addEventListener('click', verifyOtp);
  if (otpResendBtn) otpResendBtn.addEventListener('click', function () { resendOtp(); });
  if (otpBackBtn) otpBackBtn.addEventListener('click', function () { otpArea.hidden = true; actionArea.hidden = false; detailsCard.hidden = false; expiryNotice.hidden = false; btn.disabled = !bothChecked(); btn.textContent = PRIMARY; });
})();`;

/**
 * Already registered — reached by reopening the link after confirming.
 */
function renderConfirmedPage({ details, logoUrl }) {
    const body = `
<div class="card centred">
  <div class="status-icon status-ok">&#10003;</div>
  <h2>Already registered</h2>
  <p>This product is registered and its warranty is active — there's nothing more
  to do. You'll find it under <strong>My Products</strong> in the Feston app.</p>
</div>

<div class="card">
${renderSections(details)}
</div>`;
    return shell({ title: 'Registration complete — Feston', logoUrl, body });
}

/**
 * Expired, cancelled, unknown and broken links share a page with no details.
 */
const UNAVAILABLE_COPY = {
    expired: {
        title: 'This link has expired',
        text: 'For your security, confirmation links stay active for a limited time. Please ask for a new link from the Feston app.',
    },
    cancelled: {
        title: 'This link is no longer active',
        text: 'This confirmation link has been cancelled. Please ask for a new link from the Feston app.',
    },
    error: {
        title: 'Something went wrong',
        text: 'We could not load this registration. Please try again in a moment, or contact Feston support if it keeps happening.',
    },
    'not-found': {
        title: 'Link not found',
        text: 'This confirmation link is not valid. Check that you opened the most recent link, or ask for a new one from the Feston app.',
    },
    'no-certificate': {
        title: 'Certificate not found',
        text: 'No Solar Super Hero certificate matches this number. Check the number printed on the certificate and try again.',
    },
};

function renderUnavailablePage({ reason, logoUrl }) {
    const copy = UNAVAILABLE_COPY[reason] || UNAVAILABLE_COPY['not-found'];
    const icon = reason === 'expired' ? '&#9201;' : '&#9888;';
    const body = `
<div class="card centred">
  <div class="status-icon status-warn">${icon}</div>
  <h2>${escapeHtml(copy.title)}</h2>
  <p>${escapeHtml(copy.text)}</p>
</div>`;
    return shell({ title: `${copy.title} — Feston`, logoUrl, body });
}

module.exports = {
    renderPendingPage,
    renderConfirmedPage,
    renderUnavailablePage,
    renderSections,
    shell,
};
