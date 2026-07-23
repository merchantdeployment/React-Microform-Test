# React Microform Test

Small showcase for **CyberSource Microform Integration v2** on:

- **Web** — hosted checkout page
- **React Native (Expo Go)** — same page inside a `WebView`

Built for learning and partner evaluation against CyberSource sandbox (`apitest.cybersource.com`).

**Use your own CyberSource merchant ID (organization ID)** and REST **P12 certificate**. Do not commit or share someone else’s MID, `.p12`, or passwords.

### Auth note (important)

This demo signs REST calls with **JWT + P12**, not HTTP Signature (shared secret). CyberSource is phasing out HTTP Signature in favor of JWT / P12 (needed for Message-Level Encryption on newer APIs). Create or download a P12 from Business Center → Key Management.

The server defaults to the **legacy** P12 JWT shape (widely accepted on sandbox). Set `CYBS_JWT_STRATEGY=v2` when your MID supports the newer JWT claims.

### P12 setup (no openssl / PEM extract)

You do **not** extract keys from the certificate. Drop the `.p12` on disk and put the Business Center password in `.env` — the server opens the P12 automatically.

1. In Business Center → Key Management, create/download a REST **P12** and save the password BC shows you.
2. Copy the file into this repo’s `certs/` folder, named to match `CYBS_KEY_FILE_NAME` (example: `certs/your_merchant_id.p12`).
3. `cp .env.example .env` and set:
   - `CYBS_MERCHANT_ID` — your org / merchant ID  
   - `CYBS_KEY_FILE_NAME` — basename only (no `.p12`)  
   - `CYBS_KEY_PASS` — the P12 password from Business Center  
   - `CYBS_KEY_ALIAS` — certificate CN inside the P12 (usually the same as the merchant ID)

Do not put the binary `.p12` inside the env file. Never commit `.env` or `*.p12`.

CyberSource’s mobile guidance for Microform is: host PAN/CVV on a web page, load that page in a native web view. This repo follows that model so web and mobile share one Microform implementation.

## Layout

```
React-Microform-Test/
  public/microform.html   # Microform UI (web + WebView)
  server/                 # Capture context + pay (JWT + P12)
  mobile/                 # Expo app shell
  certs/                  # Your .p12 goes here (gitignored)
```

## Prerequisites

- Node 18+
- Your CyberSource sandbox **merchant ID** and a REST **P12** (+ password) from Business Center → Key Management
- Optional mobile: **Expo Go for SDK 54** on a phone (see below)

If this folder sits next to `../Cyber` and that project already has `CYBS_KEYED_*` P12 settings in `.env` (and a `certs/` folder), the server can load those automatically.

Otherwise follow **P12 setup** above:

```bash
cp .env.example .env
mkdir -p certs
# copy Business Center .p12 → certs/<CYBS_KEY_FILE_NAME>.p12
# fill CYBS_MERCHANT_ID, CYBS_KEY_FILE_NAME, CYBS_KEY_PASS, CYBS_KEY_ALIAS
```

## Run the server

```bash
cd server
npm install
npm start
```

Open [http://localhost:3080/microform.html](http://localhost:3080/microform.html).

API:

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/health` | Config check (`auth: jwt-p12`) |
| POST | `/api/capture-context` | `POST /microform/v2/sessions` |
| POST | `/api/pay` | Charge with transient token JWT |

## Run Expo (mobile)

The `mobile/` app targets **Expo SDK 54**. Expo Go only runs projects that match its SDK major version — a newer or older Expo Go will show “Project is incompatible…”. Install Expo Go **54.x** from the App Store / Play Store (check the app’s version; “latest” is not always 54 yet).

Web checkout above works without Expo Go.

```bash
cd mobile
npm install
npx expo start
```

Scan the QR code with Expo Go.

**Physical device / Android emulator:** CyberSource only allows `http://localhost` for non-TLS origins. Point the app at an **https** tunnel to this server (for example `ngrok http 3080`) and use that base URL in the Expo UI.

**iOS Simulator:** `http://localhost:3080` works.

## Flow

1. Server creates a capture context (`/microform/v2/sessions`) with `targetOrigins` matching the page origin (JWT + P12 auth).
2. Page loads the Flex library URL from the capture context JWT (`clientLibrary`).
3. User enters card data in CyberSource iframes (never in React Native).
4. `createToken` returns a transient token JWT.
5. Optional: server sends `POST /pts/v2/payments` with `tokenInformation.transientTokenJwt`.
6. On mobile, the page posts results to the app via `ReactNativeWebView.postMessage`.

## Test cards

Use CyberSource sandbox PANs (for example Visa `4111111111111111`, any future expiry, any CVV).

## Notes for evaluators

- Web and mobile use the **same** Microform page; mobile only adds a native chrome and message bridge.
- Raw PAN/CVV are not available to the Expo app or the Node process.
- Capture contexts expire quickly; each page load requests a new one.
- This is a demo, not a production integration (no 3DS, limited error handling, open LAN origins for local testing).

## Related docs

- [Microform Integration v2](https://developer.cybersource.com/docs/cybs/en-us/digital-accept-flex/developer/all/rest/digital-accept-flex/microform-integ-v2.html)
- [Construct messages using JWT](https://developer.cybersource.com/docs/cybs/en-us/platform/developer/all/rest/rest-getting-started/restgs-jwt-message-intro/restgs-jwt-const-intro.md) (P12; HTTP Signature migration)
- Client setup: card fields on a page; mobile loads that page in a web view
