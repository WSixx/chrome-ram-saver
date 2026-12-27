# Security Policy

## Supported Versions

Security updates are provided for the latest minor release on the `main` branch.

| Version | Supported |
| :--- | :--- |
| Latest (`1.x`) | :white_check_mark: |
| Older releases | :x: |

## Security Architecture

RAM Saver is designed with strict defense-in-depth and minimal attack surface:

- **Zero runtime dependencies**: Extension files (`background/`, `popup/`, `options/`, `utils/`) are 100% Vanilla JavaScript, HTML, and CSS with no third-party runtime libraries or build artifacts.
- **Explicit Content Security Policy (MV3)**: Extension pages enforce `default-src 'self'`, `script-src 'self'`, `style-src 'self'`, `img-src 'self' data:` (zero outbound image fetches via Chrome's local `_favicon` API), `connect-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, and `frame-ancestors 'none'`.
- **Anti-fingerprinting**: Web-accessible suspended icons use `"use_dynamic_url": true` to prevent third-party sites from probing the static extension ID.
- **IPC & Storage Hardening**: `chrome.runtime.onMessage` authenticates extension origin and rejects messages originating from web tabs (`sender.tab`), validates parameter types/bounds, enforces `chrome.storage.sync` per-item byte quotas (`fitsSyncQuota()`), and strictly sanitizes synced settings and imported JSON backups via `sanitizeSettings()` and `parseSettingsBackup()`.
- **Untrusted Page Isolation**: Script injection before tab discard is bounded by a strict execution timeout, checks `navigator.userActivation.hasBeenActive` before inspecting forms, excludes password/file/readonly/disabled/inert inputs, never extracts form values, and sanitizes tab favicons against local-network probing (SSRF) and referrer leaks.

## Reporting a Vulnerability

If you discover a security vulnerability in RAM Saver, please **do not** open a public GitHub issue.

Instead, report it privately using **GitHub Security Advisories**:

1. Visit https://github.com/WSixx/chrome-ram-saver/security/advisories/new
2. Provide a clear description of the issue, affected version, and reproduction steps.
3. We aim to acknowledge reports within **72 hours** and release a coordinated fix promptly.
