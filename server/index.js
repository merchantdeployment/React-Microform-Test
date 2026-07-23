'use strict';

/**
 * Lightweight demo API for CyberSource Microform Integration v2.
 * Auth: JWT + P12 (not HTTP Signature — that is being phased out).
 * Drop .p12 under certs/ and set MID + CYBS_KEY_PASS in .env — no PEM extract.
 * See .env.example and README “P12 setup”.
 */

const fs = require('fs');
const path = require('path');
const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');

const ROOT = path.resolve(__dirname, '..');
// Sibling Cyber/.env first (keyed sandbox), then local .env overrides.
dotenv.config({ path: path.join(ROOT, '../Cyber/.env') });
dotenv.config({ path: path.join(ROOT, '.env'), override: true });

const { cybsJwtP12Request } = require('./jwtP12');

function pickEnv(...keys) {
  for (const k of keys) {
    const v = process.env[k];
    if (v != null && String(v).trim()) return String(v).trim();
  }
  return '';
}

// --- Config (MICROFORM_PORT avoids clashing with sibling Cyber PORT) ---
const PORT = Number(process.env.MICROFORM_PORT || 3080);
const HOST = (
  pickEnv('CYBS_KEYED_RUN_ENVIRONMENT', 'CYBS_RUN_ENVIRONMENT') ||
  'apitest.cybersource.com'
)
  .replace(/^https?:\/\//i, '')
  .replace(/\/$/, '');
const MERCHANT_ID = pickEnv('CYBS_KEYED_MERCHANT_ID', 'CYBS_MERCHANT_ID');
const KEY_FILE_NAME = pickEnv('CYBS_KEYED_KEY_FILE_NAME', 'CYBS_KEY_FILE_NAME');
const KEY_PASS = pickEnv('CYBS_KEYED_KEY_PASS', 'CYBS_KEY_PASS');
const KEY_ALIAS =
  pickEnv('CYBS_KEYED_KEY_ALIAS', 'CYBS_KEY_ALIAS') || MERCHANT_ID;
// legacy = older P12 JWT (sandbox-friendly); v2 = Feb 2026+ JWT claims
const JWT_STRATEGY = (
  pickEnv('CYBS_KEYED_JWT_STRATEGY', 'CYBS_JWT_STRATEGY') || 'legacy'
).toLowerCase();

function resolveKeysDirectory() {
  const dir =
    pickEnv('CYBS_KEYED_KEYS_DIRECTORY', 'CYBS_KEYS_DIRECTORY') || 'certs';
  if (path.isAbsolute(dir)) return dir;
  const candidates = [
    path.resolve(ROOT, dir),
    path.resolve(ROOT, '../Cyber', dir),
  ];
  // Prefer a directory that actually contains the configured .p12
  if (KEY_FILE_NAME) {
    for (const base of candidates) {
      if (fs.existsSync(path.join(base, `${KEY_FILE_NAME}.p12`))) return base;
    }
  }
  for (const base of candidates) {
    if (fs.existsSync(base)) return base;
  }
  return candidates[0];
}

const KEYS_DIRECTORY = resolveKeysDirectory();
const P12_PATH = KEY_FILE_NAME
  ? path.join(KEYS_DIRECTORY, `${KEY_FILE_NAME}.p12`)
  : '';

const DEFAULT_ORIGINS = [
  `http://localhost:${PORT}`,
  `http://127.0.0.1:${PORT}`,
];

function credentialsOk() {
  return Boolean(
    MERCHANT_ID && KEY_FILE_NAME && KEY_PASS && KEY_ALIAS && fs.existsSync(P12_PATH)
  );
}

function p12Creds() {
  return {
    host: HOST,
    merchantID: MERCHANT_ID,
    keysDirectory: KEYS_DIRECTORY,
    keyFileName: KEY_FILE_NAME,
    keyPass: KEY_PASS,
    keyAlias: KEY_ALIAS,
    jwtStrategy: JWT_STRATEGY,
  };
}

// Demo allowlist: localhost / LAN / any https tunnel (tighten for production).
function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  const o = origin.trim().replace(/\/$/, '');
  if (DEFAULT_ORIGINS.includes(o)) return true;
  if (
    /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/i.test(
      o
    )
  ) {
    return true;
  }
  if (/^https:\/\/[a-z0-9.-]+$/i.test(o)) {
    return true;
  }
  return false;
}

function decodeJwtPayload(jwt) {
  const parts = String(jwt || '').split('.');
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(
      parts[1].replace(/-/g, '+').replace(/_/g, '/'),
      'base64'
    ).toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function extractClientLibrary(captureContextJwt) {
  const payload = decodeJwtPayload(captureContextJwt);
  if (!payload) return { clientLibrary: null, clientLibraryIntegrity: null };

  // Newer capture contexts nest under ctx / data
  const contexts = Array.isArray(payload.ctx) ? payload.ctx : [];
  for (const c of contexts) {
    const data = c && c.data;
    if (data && data.clientLibrary) {
      return {
        clientLibrary: data.clientLibrary,
        clientLibraryIntegrity: data.clientLibraryIntegrity || null,
      };
    }
  }
  if (payload.clientLibrary) {
    return {
      clientLibrary: payload.clientLibrary,
      clientLibraryIntegrity: payload.clientLibraryIntegrity || null,
    };
  }
  return { clientLibrary: null, clientLibraryIntegrity: null };
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(ROOT, 'public')));

// --- Routes ---
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    merchantId: MERCHANT_ID || null,
    host: HOST,
    auth: 'jwt-p12',
    jwtStrategy: JWT_STRATEGY,
    credentialsConfigured: credentialsOk(),
    p12Path: P12_PATH || null,
    port: PORT,
  });
});

/**
 * Create a Microform v2 capture context.
 * Body: { targetOrigin?: string }
 */
app.post('/api/capture-context', async (req, res) => {
  if (!credentialsOk()) {
    return res.status(500).json({
      ok: false,
      error:
        'Missing P12 / JWT credentials. Copy .env.example to .env, set your MID + P12, and place the .p12 under certs/.',
    });
  }

  const requested =
    (req.body && req.body.targetOrigin) ||
    req.get('origin') ||
    DEFAULT_ORIGINS[0];
  let targetOrigin = String(requested).replace(/\/$/, '');
  // CyberSource allows http only for host "localhost" (not 127.0.0.1).
  if (/^http:\/\/127\.0\.0\.1(?::\d+)?$/i.test(targetOrigin)) {
    targetOrigin = targetOrigin.replace(/127\.0\.0\.1/i, 'localhost');
  }

  if (!isAllowedOrigin(targetOrigin) && !/^http:\/\/localhost(?::\d+)?$/i.test(targetOrigin)) {
    return res.status(400).json({
      ok: false,
      error: `targetOrigin not allowed for this demo: ${targetOrigin}`,
    });
  }

  // Non-localhost http origins are rejected by CyberSource; require https (e.g. ngrok).
  if (
    /^http:\/\//i.test(targetOrigin) &&
    !/^http:\/\/localhost(?::\d+)?$/i.test(targetOrigin)
  ) {
    return res.status(400).json({
      ok: false,
      error:
        'CyberSource rejects http targetOrigins except http://localhost. ' +
        'For Expo on a device or Android emulator, expose the demo server with https (ngrok) and use that origin.',
      targetOrigin,
    });
  }

  const bodyObj = {
    clientVersion: 'v2',
    targetOrigins: [targetOrigin],
    allowedCardNetworks: ['VISA', 'MASTERCARD', 'AMEX', 'DISCOVER'],
    allowedPaymentTypes: ['CARD'],
  };

  try {
    const out = await cybsJwtP12Request({
      ...p12Creds(),
      method: 'POST',
      resourcePath: '/microform/v2/sessions',
      bodyObj,
    });

    // Successful responses are often a raw JWT string
    let captureContext = null;
    if (typeof out.rawText === 'string' && out.rawText.split('.').length === 3) {
      captureContext = out.rawText.trim();
    } else if (out.data && typeof out.data === 'string') {
      captureContext = out.data;
    } else if (out.data && out.data.captureContext) {
      captureContext = out.data.captureContext;
    }

    if (!out.ok || !captureContext) {
      return res.status(out.status || 502).json({
        ok: false,
        status: out.status,
        error: out.data || out.rawText,
        request: bodyObj,
      });
    }

    const libs = extractClientLibrary(captureContext);
    return res.json({
      ok: true,
      captureContext,
      targetOrigin,
      clientLibrary: libs.clientLibrary,
      clientLibraryIntegrity: libs.clientLibraryIntegrity,
      merchantId: MERCHANT_ID,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: String(err.message || err),
    });
  }
});

/**
 * Charge using a Microform transient token JWT.
 * Body: { transientToken, totalAmount?, currency?, billTo? }
 */
app.post('/api/pay', async (req, res) => {
  if (!credentialsOk()) {
    return res.status(500).json({
      ok: false,
      error: 'Missing P12 / JWT credentials.',
    });
  }

  const b = req.body || {};
  const transientToken = b.transientToken || b.transientTokenJwt;
  if (!transientToken) {
    return res.status(400).json({ ok: false, error: 'transientToken is required' });
  }

  const totalAmount = String(b.totalAmount || '1.00');
  const currency = String(b.currency || 'USD').toUpperCase();
  const billTo = b.billTo || {
    firstName: 'Demo',
    lastName: 'Shopper',
    address1: '1 Market St',
    locality: 'San Francisco',
    administrativeArea: 'CA',
    postalCode: '94105',
    country: 'US',
    email: 'demo.shopper@example.com',
    phoneNumber: '4155550100',
  };

  const bodyObj = {
    clientReferenceInformation: {
      code: `mf-demo-${Date.now()}`,
    },
    processingInformation: {
      capture: true,
      commerceIndicator: 'internet',
    },
    orderInformation: {
      amountDetails: { totalAmount, currency },
      billTo,
    },
    tokenInformation: {
      transientTokenJwt: transientToken,
    },
  };

  try {
    const out = await cybsJwtP12Request({
      ...p12Creds(),
      method: 'POST',
      resourcePath: '/pts/v2/payments',
      bodyObj,
      accept: 'application/hal+json;charset=utf-8',
    });

    return res.status(out.ok ? 200 : out.status || 502).json({
      ok: out.ok,
      status: out.status,
      request: {
        ...bodyObj,
        tokenInformation: { transientTokenJwt: '[redacted]' },
      },
      response: out.data,
      rawText: out.ok ? undefined : String(out.rawText || '').slice(0, 4000),
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: String(err.message || err),
    });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log('Microform demo server');
  console.log(`  http://localhost:${PORT}/`);
  console.log(`  http://localhost:${PORT}/microform.html`);
  console.log(`  MID ${MERCHANT_ID || '(unset)'} @ ${HOST}`);
  console.log(
    credentialsOk()
      ? `  Auth: JWT + P12 (${JWT_STRATEGY}) — ${P12_PATH}`
      : '  Auth: MISSING P12 — set .env and place your .p12 under certs/'
  );
});
