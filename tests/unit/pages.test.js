// =============================================================================
// tests/unit/pages.test.js
// Integrity, security, zero-outbound, and trilingual i18n checks for the
// GitHub Pages showcase in docs/ and DESIGN.md.
// =============================================================================

const fs = require('fs');
const path = require('path');
const siteI18n = require('../../docs/i18n-site.js');

const ROOT_DIR = path.resolve(__dirname, '../..');
const DOCS_DIR = path.join(ROOT_DIR, 'docs');

const HTML_FILES = ['index.html', 'privacy.html'];
const JS_FILES = ['i18n-site.js', 'app.js'];

function readDoc(relPath) {
  return fs.readFileSync(path.join(DOCS_DIR, relPath), 'utf8');
}

function extractSiteI18nKeys(html) {
  const matches = [
    ...html.matchAll(/data-site-i18n(?:-(?:alt|aria-label|title|content))?="([^"]+)"/g),
  ];
  return matches.map((m) => m[1]);
}

function extractLocalRefs(html) {
  const refs = [];
  for (const m of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
    const val = m[1];
    if (
      !val ||
      val.startsWith('#') ||
      val.startsWith('./') ||
      val.startsWith('http://') ||
      val.startsWith('https://') ||
      val.startsWith('mailto:') ||
      val.startsWith('data:')
    ) {
      continue;
    }
    refs.push(val.split('#')[0].split('?')[0]);
  }
  return refs;
}

describe('GitHub Pages required files', () => {
  test.each([
    'DESIGN.md',
    'docs/.nojekyll',
    'docs/index.html',
    'docs/privacy.html',
    'docs/styles.css',
    'docs/i18n-site.js',
    'docs/app.js',
    '.github/workflows/pages.yml',
  ])('%s exists on disk', (relPath) => {
    expect(fs.existsSync(path.join(ROOT_DIR, relPath))).toBe(true);
  });

  test('pages.yml supports both automatic main deploy and manual workflow_dispatch', () => {
    const workflow = fs.readFileSync(
      path.join(ROOT_DIR, '.github/workflows/pages.yml'),
      'utf8'
    );
    expect(workflow).toContain('workflow_dispatch:');
    expect(workflow).toContain("'docs/**'");
    expect(workflow).toContain('actions/deploy-pages@');
  });
});

describe('GitHub Pages trilingual i18n parity', () => {
  const { SUPPORTED, LOCALES, matchLanguage, t } = siteI18n;
  const enKeys = Object.keys(LOCALES.en).sort();

  test('supports en, pt_BR, and es', () => {
    expect(SUPPORTED).toEqual(['en', 'pt_BR', 'es']);
  });

  test.each(['en', 'pt_BR', 'es'])('locale %s has non-empty strings for every key', (lang) => {
    const table = LOCALES[lang];
    expect(Object.keys(table).sort()).toEqual(enKeys);
    for (const [key, val] of Object.entries(table)) {
      expect(typeof val).toBe('string');
      expect(val.trim().length).toBeGreaterThan(0);
      expect(t(lang, key)).toBeTruthy();
    }
  });

  test('every data-site-i18n* attribute in HTML exists in all locales', () => {
    const usedKeys = [
      ...new Set(HTML_FILES.flatMap((file) => extractSiteI18nKeys(readDoc(file)))),
    ];
    expect(usedKeys.length).toBeGreaterThan(0);
    for (const key of usedKeys) {
      for (const lang of SUPPORTED) {
        expect(typeof LOCALES[lang][key]).toBe('string');
        expect(LOCALES[lang][key].trim().length).toBeGreaterThan(0);
      }
    }
  });

  test('matchLanguage maps common BCP-47 tags cleanly', () => {
    expect(matchLanguage('pt-BR')).toBe('pt_BR');
    expect(matchLanguage('pt')).toBe('pt_BR');
    expect(matchLanguage('es-ES')).toBe('es');
    expect(matchLanguage('en-US')).toBe('en');
    expect(matchLanguage('fr-FR')).toBeNull();
  });
});

describe('GitHub Pages security, zero-outbound, and asset integrity', () => {
  test.each(HTML_FILES)('%s declares a strict CSP with zero external resources', (file) => {
    const html = readDoc(file);
    expect(html).toContain('http-equiv="Content-Security-Policy"');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'self'");
    expect(html).toContain("style-src 'self'");
    expect(html).toContain("img-src 'self'");
    expect(html).toContain("connect-src 'none'");
    expect(html).toContain("base-uri 'none'");
    expect(html).toContain("form-action 'none'");

    // No inline event handlers, inline style attributes, or inline scripts
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);

    // No external CDNs, fonts, or stylesheets
    expect(html).not.toMatch(/(?:src|href)="https?:\/\/fonts\./i);
    expect(html).not.toMatch(/<script[^>]+src="https?:\/\//i);
    expect(html).not.toMatch(/<link[^>]+href="https?:\/\//i);
    expect(html).not.toMatch(/<img[^>]+src="https?:\/\//i);
  });

  test.each(HTML_FILES)('%s local src/href paths resolve to existing files in docs/', (file) => {
    const html = readDoc(file);
    const refs = extractLocalRefs(html);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(fs.existsSync(path.join(DOCS_DIR, ref))).toBe(true);
    }
  });

  test.each(JS_FILES)('%s avoids unsafe DOM sinks, eval, and outbound network APIs', (file) => {
    const src = readDoc(file);
    expect(src).not.toMatch(/\.innerHTML\s*=/);
    expect(src).not.toMatch(/\.outerHTML\s*=/);
    expect(src).not.toMatch(/insertAdjacentHTML\s*\(/);
    expect(src).not.toMatch(/document\.write\s*\(/);
    expect(src).not.toMatch(/\beval\s*\(/);
    expect(src).not.toMatch(/new\s+Function\s*\(/);
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).not.toMatch(/XMLHttpRequest/);
    expect(src).not.toMatch(/sendBeacon/);
  });

  test('styles.css does not load external resources via @import or url()', () => {
    const css = readDoc('styles.css');
    expect(css).not.toMatch(/@import\b/i);
    expect(css).not.toMatch(/url\(\s*['"]?https?:/i);
  });
});
