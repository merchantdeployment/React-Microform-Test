'use strict';

/**
 * CyberSource REST with P12 certificate JWT auth (not HTTP Signature).
 *
 * Callers pass the .p12 path pieces + password from .env. This module unlocks
 * the P12 in-process (node-forge) — no openssl / PEM extract step for developers.
 *
 * Strategies:
 * - legacy — SDK / older JWT shape (digest + HTTP-date iat). Works on many sandbox MIDs.
 * - v2 — Feb 2026+ JWT claims (kid, jti, request-method, v-c-jwt-version: 2).
 *
 * Default is legacy for sandbox compatibility; set CYBS_JWT_STRATEGY=v2 when ready.
 * HTTP Signature (shared secret) is being phased out in favor of P12 JWT.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const forge = require('node-forge');

function deriveJwtKidFromCertSerial(serial) {
  const sn = String(serial).trim();
  if (/^[0-9a-fA-F]+$/.test(sn) && sn.length % 2 === 0 && sn.length >= 20) {
    try {
      const asAscii = Buffer.from(sn, 'hex').toString('utf8');
      if (/^\d+$/.test(asAscii) && asAscii.length < sn.length) return asAscii;
    } catch {
      /* fall through */
    }
  }
  if (/^\d+$/.test(sn)) return sn;
  if (/^[0-9a-fA-F]+$/.test(sn) && sn.length % 2 === 0) {
    try {
      const asAscii = Buffer.from(sn, 'hex').toString('utf8');
      if (/^\d+$/.test(asAscii)) return asAscii;
    } catch {
      /* fall through */
    }
    return BigInt(`0x${sn}`).toString(10);
  }
  return sn;
}

function base64url(bufOrStr) {
  const b = Buffer.isBuffer(bufOrStr)
    ? bufOrStr
    : Buffer.from(bufOrStr, 'utf8');
  return b
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

// Unlock P12 with CYBS_KEY_PASS; returns PEM + x5c for JWT signing.
function loadSigningFromP12({ keysDirectory, keyFileName, keyPass, keyAlias }) {
  const p12Path = path.join(keysDirectory, `${keyFileName}.p12`);
  if (!fs.existsSync(p12Path)) {
    throw new Error(`P12 not found: ${p12Path}`);
  }
  const p12Der = fs.readFileSync(p12Path, 'binary');
  const p12 = forge.pkcs12.pkcs12FromAsn1(
    forge.asn1.fromDer(p12Der),
    keyPass
  );

  const aliasLower = String(keyAlias).toLowerCase();
  const certBags =
    p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ||
    [];
  let cert = null;
  for (const bag of certBags) {
    const fn =
      bag.attributes &&
      bag.attributes.friendlyName &&
      bag.attributes.friendlyName[0];
    if (fn && String(fn).toLowerCase().includes(`cn=${aliasLower}`)) {
      cert = bag.cert;
      break;
    }
  }
  if (!cert) {
    throw new Error(
      `No certificate in P12 with friendlyName containing cn=${keyAlias}`
    );
  }

  let keyBags = p12.getBags({ bagType: forge.pki.oids.keyBag });
  let bag = keyBags[forge.pki.oids.keyBag] && keyBags[forge.pki.oids.keyBag][0];
  if (!bag) {
    keyBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag });
    bag =
      keyBags[forge.pki.oids.pkcs8ShroudedKeyBag] &&
      keyBags[forge.pki.oids.pkcs8ShroudedKeyBag][0];
  }
  if (!bag || !bag.key) {
    throw new Error('No private key in P12');
  }

  const privateKeyPem = forge.pki.privateKeyToPem(bag.key);
  const certPem = forge.pki.certificateToPem(cert);
  const certDer = forge.pki.pemToDer(certPem);
  const x5c = forge.util.encode64(certDer.data);
  const kid = deriveJwtKidFromCertSerial(cert.serialNumber);

  return { privateKeyPem, x5c, kid, p12Path };
}

function signJwtRs256(headerObj, payloadObj, privateKeyPem) {
  const h = base64url(JSON.stringify(headerObj));
  const p = base64url(JSON.stringify(payloadObj));
  const signingInput = `${h}.${p}`;
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(signingInput);
  const sig = sign.sign(privateKeyPem, 'base64');
  const sigUrl = Buffer.from(sig, 'base64')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `${signingInput}.${sigUrl}`;
}

function buildLegacyToken({
  merchantID,
  privateKeyPem,
  x5c,
  bodyString,
}) {
  const iat = new Date().toUTCString();
  const payload = bodyString
    ? {
        digest: crypto
          .createHash('sha256')
          .update(bodyString, 'utf8')
          .digest('base64'),
        digestAlgorithm: 'SHA-256',
        iat,
      }
    : { iat };

  return signJwtRs256(
    {
      alg: 'RS256',
      'v-c-merchant-id': merchantID,
      x5c: [x5c],
    },
    payload,
    privateKeyPem
  );
}

function buildV2Token({
  merchantID,
  privateKeyPem,
  x5c,
  kid,
  httpMethod,
  resourcePath,
  bodyString,
}) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iat: String(now),
    exp: String(now + 90),
    iss: merchantID,
    jti: crypto.randomUUID(),
    'request-method': httpMethod,
    'request-resource-path': resourcePath,
    'v-c-jwt-version': '2',
    'v-c-merchant-id': merchantID,
  };
  if (bodyString) {
    payload.digest = crypto
      .createHash('sha256')
      .update(bodyString, 'utf8')
      .digest('base64');
    payload.digestAlgorithm = 'SHA-256';
  }

  return signJwtRs256(
    {
      alg: 'RS256',
      typ: 'JWT',
      kid,
      'v-c-merchant-id': merchantID,
      x5c: [x5c],
    },
    payload,
    privateKeyPem
  );
}

/**
 * REST call with Authorization: Bearer <P12 JWT>.
 * @param {'legacy'|'v2'} [opts.jwtStrategy]
 */
async function cybsJwtP12Request({
  host,
  merchantID,
  keysDirectory,
  keyFileName,
  keyPass,
  keyAlias,
  method = 'POST',
  resourcePath,
  bodyObj = null,
  accept = 'application/jwt, application/json;q=0.9, */*;q=0.8',
  jwtStrategy = 'legacy',
}) {
  const httpMethod = String(method).toLowerCase();
  const hasBody =
    bodyObj != null && httpMethod !== 'get' && httpMethod !== 'delete';
  const bodyString = hasBody ? JSON.stringify(bodyObj) : '';

  const { privateKeyPem, x5c, kid } = loadSigningFromP12({
    keysDirectory,
    keyFileName,
    keyPass,
    keyAlias,
  });

  const strategy = String(jwtStrategy || 'legacy').toLowerCase();
  const token =
    strategy === 'v2'
      ? buildV2Token({
          merchantID,
          privateKeyPem,
          x5c,
          kid,
          httpMethod,
          resourcePath,
          bodyString: hasBody ? bodyString : '',
        })
      : buildLegacyToken({
          merchantID,
          privateKeyPem,
          x5c,
          bodyString: hasBody ? bodyString : '',
        });

  const url = `https://${host}${resourcePath}`;

  const res = await fetch(url, {
    method: httpMethod.toUpperCase(),
    headers: {
      'Content-Type': 'application/json;charset=utf-8',
      Accept: accept,
      Authorization: `Bearer ${token}`,
    },
    ...(hasBody ? { body: bodyString } : {}),
  });

  const rawText = await res.text();
  let data = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = { _raw: rawText };
  }

  return {
    status: res.status,
    ok: res.status >= 200 && res.status < 300,
    data,
    rawText,
    url,
    jwtStrategy: strategy,
  };
}

module.exports = { cybsJwtP12Request, loadSigningFromP12 };
