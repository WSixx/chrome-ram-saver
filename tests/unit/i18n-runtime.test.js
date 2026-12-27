// =============================================================================
// tests/unit/i18n-runtime.test.js
// Unit tests for utils/i18n.js runtime locale detection, interpolation, and apply()
// =============================================================================

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const I18N_SOURCE = fs.readFileSync(
  path.resolve(__dirname, '../../utils/i18n.js'),
  'utf8'
);

function loadI18n({
  navigatorLanguage = 'en-US',
  syncLanguage = 'auto',
  messagesByLang = {
    en: { greeting: { message: 'Hello {name}!' }, placeholderKey: { message: 'Search…' }, titleKey: { message: 'Tooltip' } },
    pt_BR: { greeting: { message: 'Olá {name}!' } },
    es: { greeting: { message: '¡Hola {name}!' } },
  },
  elements = [],
} = {}) {
  const documentElement = { lang: 'en' };
  const sandbox = {
    window: {},
    navigator: { language: navigatorLanguage },
    document: {
      documentElement,
      querySelectorAll: jest.fn(() => elements),
    },
    chrome: {
      storage: {
        sync: {
          get: jest.fn(async () => ({ userLanguage: syncLanguage })),
        },
      },
      runtime: {
        getURL: jest.fn((p) => `chrome-extension://test/${p}`),
      },
      i18n: {
        getMessage: jest.fn(() => ''),
      },
    },
    fetch: jest.fn(async (url) => {
      const match = url.match(/_locales\/([^/]+)\/messages\.json/);
      const lang = match ? match[1] : 'en';
      if (!messagesByLang[lang]) throw new Error('missing locale');
      return { json: async () => messagesByLang[lang] };
    }),
    Object,
    String,
  };
  sandbox.window = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(I18N_SOURCE, sandbox);

  return { I18n: sandbox.I18n, documentElement };
}

describe('utils/i18n.js runtime', () => {
  test('auto-detects pt_BR, es, and falls back to en', async () => {
    const pt = loadI18n({ navigatorLanguage: 'pt-BR' });
    await pt.I18n.init('auto');
    expect(pt.I18n._lang).toBe('pt_BR');
    expect(pt.documentElement.lang).toBe('pt-BR');
    expect(pt.I18n.t('greeting', { name: 'Lucas' })).toBe('Olá Lucas!');

    const es = loadI18n({ navigatorLanguage: 'es-MX' });
    await es.I18n.init('auto');
    expect(es.I18n._lang).toBe('es');
    expect(es.I18n.t('greeting', { name: 'Lucas' })).toBe('¡Hola Lucas!');

    const fr = loadI18n({ navigatorLanguage: 'fr-FR' });
    await fr.I18n.init('auto');
    expect(fr.I18n._lang).toBe('en');
    expect(fr.I18n.t('greeting', { name: 'Lucas' })).toBe('Hello Lucas!');
  });

  test('falls back to key name when message is missing', async () => {
    const env = loadI18n();
    await env.I18n.init('en');
    expect(env.I18n.t('unknownKey')).toBe('unknownKey');
  });

  test('apply() populates textContent, placeholder, title, and aria-label attributes', async () => {
    const setAttrs = {};
    const el = {
      attrs: {
        'data-i18n': 'greeting',
        'data-i18n-placeholder': 'placeholderKey',
        'data-i18n-title': 'titleKey',
        'data-i18n-aria-label': 'titleKey',
      },
      getAttribute(name) {
        return this.attrs[name] || null;
      },
      setAttribute(name, value) {
        setAttrs[name] = value;
      },
      textContent: '',
      placeholder: '',
      title: '',
    };

    const env = loadI18n({ elements: [el] });
    await env.I18n.init('en');
    env.I18n.apply();

    expect(el.textContent).toBe('Hello {name}!');
    expect(el.placeholder).toBe('Search…');
    expect(el.title).toBe('Tooltip');
    expect(setAttrs['aria-label']).toBe('Tooltip');
  });

  test('uses native chrome.i18n fast-path with zero fetch() when UI locale matches', async () => {
    const nativeDict = { appName: 'RAM Saver', greeting: 'Olá {name}!' };
    const fetchMock = jest.fn(async () => ({ json: async () => ({}) }));
    const sandbox = {
      window: {},
      navigator: { language: 'pt-BR' },
      document: { documentElement: { lang: 'en' }, querySelectorAll: () => [] },
      chrome: {
        storage: { sync: { get: jest.fn(async () => ({ userLanguage: 'auto' })) } },
        runtime: { getURL: jest.fn((p) => `chrome-extension://test/${p}`) },
        i18n: {
          getUILanguage: jest.fn(() => 'pt-BR'),
          getMessage: jest.fn((k) => nativeDict[k] || ''),
        },
      },
      fetch: fetchMock,
      Object,
      String,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(I18N_SOURCE, sandbox);

    await sandbox.I18n.init('auto');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sandbox.I18n.t('greeting', { name: 'Lucas' })).toBe('Olá Lucas!');
  });
});
