// =============================================================================
// tests/unit/security.test.js
// Security regression tests: CSP, anti-fingerprinting, static code checks,
// favicon SSRF sanitization, and storage schema sanitization.
// =============================================================================

const fs = require('fs');
const path = require('path');
const manifest = require('../../manifest.json');
const {
  DEFAULT_SETTINGS,
  MAX_URL_LENGTH,
  MAX_DATA_FAVICON_LENGTH,
  isValidUrl,
  isPrivateOrLocalHost,
  sanitizeFaviconUrl,
  sanitizeSettings,
} = require('../../utils/shared');

const ROOT_DIR = path.resolve(__dirname, '../..');

const RUNTIME_JS_FILES = [
  'background/service-worker.js',
  'popup/popup.js',
  'options/options.js',
  'utils/shared.js',
  'utils/i18n.js',
];

const RUNTIME_HTML_FILES = [
  'popup/popup.html',
  'options/options.html',
];

describe('Manifest V3 security posture', () => {
  test('declares a strict content_security_policy for extension_pages', () => {
    const csp = manifest.content_security_policy?.extension_pages;
    expect(typeof csp).toBe('string');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("'unsafe-inline'");
  });

  test('enables use_dynamic_url on all web_accessible_resources to prevent fingerprinting', () => {
    expect(Array.isArray(manifest.web_accessible_resources)).toBe(true);
    for (const entry of manifest.web_accessible_resources) {
      expect(entry.use_dynamic_url).toBe(true);
    }
  });

  test('follows least-privilege host permissions (no mandatory <all_urls> on install)', () => {
    const mandatoryHosts = manifest.host_permissions || [];
    expect(mandatoryHosts).not.toContain('<all_urls>');
    expect(manifest.optional_host_permissions).toContain('<all_urls>');
  });
});

describe('Static DOM & code injection regression checks', () => {
  test.each(RUNTIME_JS_FILES)(
    '%s does not use dangerous DOM sinks or dynamic code evaluation',
    (relPath) => {
      const src = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toMatch(/\.outerHTML\s*=/);
      expect(src).not.toMatch(/insertAdjacentHTML\s*\(/);
      expect(src).not.toMatch(/document\.write\s*\(/);
      expect(src).not.toMatch(/\beval\s*\(/);
      expect(src).not.toMatch(/new\s+Function\s*\(/);
    }
  );

  test.each(RUNTIME_HTML_FILES)(
    '%s has no inline style attributes or inline event handlers',
    (relPath) => {
      const html = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8');
      expect(html).not.toMatch(/\sstyle\s*=/i);
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    }
  );

  test('service-worker excludes password and file inputs from form detection', () => {
    const sw = fs.readFileSync(path.join(ROOT_DIR, 'background/service-worker.js'), 'utf8');
    expect(sw).toContain(':not([type="password"])');
    expect(sw).toContain(':not([type="file"])');
  });
});

describe('isPrivateOrLocalHost() & sanitizeFaviconUrl()', () => {
  const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnop/';

  test.each([
    'localhost',
    'sub.localhost',
    'printer.local',
    'api.internal',
    '127.0.0.1',
    '127.10.20.30',
    '0.0.0.0',
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '224.0.0.1',
    '2130706433',
    '0x7f000001',
    '::1',
    '[::1]',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
  ])('identifies private/local host "%s" as unsafe', (host) => {
    expect(isPrivateOrLocalHost(host)).toBe(true);
  });

  test.each([
    'github.com',
    'assets.example.org',
    '1.1.1.1',
    '8.8.8.8',
    '172.32.0.1',
    '192.169.1.1',
  ])('allows public host "%s"', (host) => {
    expect(isPrivateOrLocalHost(host)).toBe(false);
  });

  test('allows own-extension icons, public HTTPS icons, and small raster data URIs', () => {
    expect(sanitizeFaviconUrl(`${EXT_ORIGIN}icons/suspended16.png`, EXT_ORIGIN))
      .toBe(`${EXT_ORIGIN}icons/suspended16.png`);
    expect(sanitizeFaviconUrl('https://github.com/favicon.ico', EXT_ORIGIN))
      .toBe('https://github.com/favicon.ico');

    const smallPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    expect(sanitizeFaviconUrl(smallPng, EXT_ORIGIN)).toBe(smallPng);
  });

  test.each([
    'javascript:alert(1)',
    'file:///etc/passwd',
    'http://example.com/favicon.ico',
    'https://127.0.0.1:8080/favicon.ico',
    'https://localhost/favicon.ico',
    'https://192.168.1.1/favicon.ico',
    'https://[::1]/favicon.ico',
    'https://user:pass@example.com/favicon.ico',
    'chrome-extension://other-extension-id/icon.png',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pjwvc2NyaXB0Pjwvc3ZnPg==',
    `data:image/png;base64,${'A'.repeat(MAX_DATA_FAVICON_LENGTH + 10)}`,
    `https://example.com/${'a'.repeat(MAX_URL_LENGTH + 10)}`,
    '',
    null,
  ])('rejects unsafe favicon URL "%s"', (badUrl) => {
    expect(sanitizeFaviconUrl(badUrl, EXT_ORIGIN)).toBe('');
  });
});

describe('isValidUrl() & sanitizeSettings() hardening', () => {
  test('isValidUrl() rejects URLs with embedded credentials or exceeding max length', () => {
    expect(isValidUrl('https://user:secret@example.com/app')).toBe(false);
    expect(isValidUrl(`https://example.com/${'x'.repeat(MAX_URL_LENGTH)}`)).toBe(false);
  });

  test('sanitizeSettings() drops unknown keys, clamps numeric bounds, and validates arrays', () => {
    const dirty = JSON.parse(
      '{"__proto__":{"polluted":true},"evilKey":123,"enabled":"yes","thresholdMinutes":99999,"activeTabLimitCount":-5,"memoryThresholdPercent":10,"userLanguage":"fr","uiMode":"invalid","whitelist":["github.com",123,""],"whitelistUrls":["https://example.com/app",null]}'
    );
    const clean = sanitizeSettings(dirty);

    expect(clean.evilKey).toBeUndefined();
    expect(({}).polluted).toBeUndefined();
    expect(clean.enabled).toBe(DEFAULT_SETTINGS.enabled);
    expect(clean.thresholdMinutes).toBe(1440);
    expect(clean.activeTabLimitCount).toBe(1);
    expect(clean.memoryThresholdPercent).toBe(50);
    expect(clean.userLanguage).toBe(DEFAULT_SETTINGS.userLanguage);
    expect(clean.uiMode).toBe(DEFAULT_SETTINGS.uiMode);
    expect(sanitizeSettings({ uiMode: 'sidepanel' }).uiMode).toBe('sidepanel');
    expect(clean.whitelist).toEqual(['github.com']);
    expect(clean.whitelistUrls).toEqual(['https://example.com/app']);
  });
});
