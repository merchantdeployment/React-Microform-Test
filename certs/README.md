# CyberSource REST P12 certificates

Place your Business Center `.p12` here (this folder’s contents are gitignored except this README).

You do **not** need to extract PEM keys with openssl. Name the file to match
`CYBS_KEY_FILE_NAME` in `.env`, and put the BC password in `CYBS_KEY_PASS`.

Example: `CYBS_KEY_FILE_NAME=your_merchant_id` → `certs/your_merchant_id.p12`
