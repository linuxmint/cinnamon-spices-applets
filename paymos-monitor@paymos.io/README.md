# Paymos Monitor (`paymos-monitor@paymos.io`)

Official Linux Mint Cinnamon panel applet by **Paymos Labs** (`@paymos-dev`) for monitoring **Paymos Merchant API v1** server clock skew (`GET /v1/time`) and optional read-only payout balances (`GET /v1/balances`) directly from the Cinnamon desktop panel.

## Features

- **Unsigned API Health & Clock Skew Mode (default):** Polls `GET https://api.paymos.io/v1/time` without any API keys or authentication headers, displaying API reachability, server UTC timestamp, and local clock skew (warning above `30s` and alerting above `240s` before Paymos's `300s` HMAC signature window).
- **Optional Read-Only Payout Balances:** When enabled with a Payout API key (`rk_live_*` or `rk_test_*`) and matching signing secret (`sk_live_*` or `sk_test_*`), signs `GET https://api.paymos.io/v1/balances` with canonical `Authorization: HMAC-SHA256 {api_key}:{base64}` and `X-Request-Timestamp` headers and displays available balances for your Paymos assets:
  - **4 stablecoins:** `USDT`, `USDC`, `USD1`, `DAI` (2 decimal places)
  - **1 gold-backed asset:** `XAUT` (6 decimal places, tracked separately from stablecoins)
- **Strict Client-Side Key Validation:** Payment keys (`pk_live_*` / `pk_test_*`) cannot read `/v1/balances` and are rejected locally with clear guidance matching Paymos API v1 (`HTTP 403 payout_key_required`). Environment mismatches (`live` vs `test`) are refused before sending a request.
- **Non-Blocking Async Architecture:** Uses `libsoup` 3.0 (`send_and_read_async`) with automatic `libsoup` 2.4 (`queue_message`) fallback. Zero synchronous HTTP calls, zero shell commands, and zero external runtime dependencies.
- **Desktop Keyring Support (`libsecret`):** Optionally moves `api-secret` out of Cinnamon's JSON settings file into the GNOME Keyring / Secret Service via async `imports.gi.Secret`, clearing the plaintext entry from settings.

## Credential & Storage Security Notes

- **Zero-credential default:** Leave `api-key` and `api-secret` blank to run strictly in unsigned `GET /v1/time` health-only mode.
- **Settings file permissions:** Cinnamon stores applet configuration in a per-user JSON settings file under your user configuration directory. If `libsecret` is not available on your system and you enter credentials in settings, verify that your Cinnamon settings JSON file has `0600` permissions (`chmod 600`).
- **Recommended storage:** Click **Store Secret in Keyring (libsecret)** in Applet Preferences to move `api-secret` into GNOME Keyring / Secret Service and automatically clear it from Cinnamon's settings JSON file.
- **Fail-closed network & log hygiene:** Requests are locked exclusively to `https://api.paymos.io` with HTTP redirects refused (`Soup.MessageFlags.NO_REDIRECT`) and a `1 MiB` response cap. Credentials and raw error bodies are redacted before logging and are never copied to the clipboard.

## About Paymos

- **Custodial double-entry ledger:** Unified merchant balances tracked per asset in the Paymos ledger with no reserves or forced conversion.
- **Supported assets & networks:** 4 stablecoins (`USDT`, `USDC`, `USD1`, `DAI`) and gold-backed `XAUT` across 13 mainnet deposit networks (`TRC20`, `ERC20`, `BEP20`, `POLYGON`, `ARBITRUM`, `OPTIMISM`, `BASE`, `TON`, `AVAX`, `SOL`, `NEAR`, `SUI`, `PLASMA`) and 11 withdrawal networks (`NEAR` and `SUI` are deposit-only), plus 45 ISO 4217 fiat invoicing currencies.
- **Fees:** `1.0%` standard incoming processing fee (reduced down to `0.3%` on request for high-volume merchants) and `0%` Paymos withdrawal commission (disclosed subsidised network fee only).
- **Onboarding:** Self-serve onboarding with no KYC or KYB gating Sandbox or Production at sign-up.

## Links

- **Paymos Platform:** https://paymos.io/
- **Developer Overview:** https://paymos.io/docs/overview
- **Supported Currencies & Networks:** https://paymos.io/docs/supported-currencies
- **Webhook Verification Guide:** https://paymos.io/docs/webhooks/verify
- **Error Codes Reference:** https://paymos.io/docs/errors/codes
- **Pricing:** https://paymos.io/pricing
- **Source & Issue Tracker:** https://github.com/Paymos-labs/cinnamon-paymos
- **Support:** `support@paymos.io` · **Security:** `security@paymos.io`

## License

MIT — Copyright (c) 2026 Paymos Labs.
