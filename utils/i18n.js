'use strict';
// =============================================================================
// RAM Saver — Custom i18n Utility
// Supports: en, pt_BR, es + auto-detection
// =============================================================================
(function () {
  const SUPPORTED = ['en', 'pt_BR', 'es'];

  function mapLocaleCode(raw) {
    const ui = (raw || 'en').toLowerCase();
    if (ui.startsWith('pt')) return 'pt_BR';
    if (ui.startsWith('es')) return 'es';
    return 'en';
  }

  const I18n = {
    _messages: {},
    _cache: Object.create(null),
    _useNative: false,
    _lang: 'en',

    async init(preferredLanguage) {
      let lang = 'en';
      try {
        let userLanguage = preferredLanguage;
        if (userLanguage === undefined) {
          ({ userLanguage = 'auto' } = await chrome.storage.sync.get('userLanguage'));
        }
        if (userLanguage === 'auto') {
          lang = mapLocaleCode(navigator.language);
        } else {
          lang = SUPPORTED.includes(userLanguage) ? userLanguage : 'en';
        }
      } catch {
        lang = 'en';
      }

      this._lang = lang;
      if (typeof document !== 'undefined' && document.documentElement) {
        document.documentElement.lang = lang === 'pt_BR' ? 'pt-BR' : lang;
      }

      // Fast path: when target language matches Chrome's already-loaded native UI locale,
      // read directly from C++ chrome.i18n.getMessage() (zero fetch, zero JSON parse).
      try {
        if (
          typeof chrome !== 'undefined' &&
          chrome.i18n &&
          typeof chrome.i18n.getUILanguage === 'function' &&
          typeof chrome.i18n.getMessage === 'function' &&
          mapLocaleCode(chrome.i18n.getUILanguage()) === lang &&
          Boolean(chrome.i18n.getMessage('appName'))
        ) {
          this._useNative = true;
          this._messages = {};
          return;
        }
      } catch {
        // Fall through to JSON bundle load
      }

      this._useNative = false;
      if (this._cache[lang]) {
        this._messages = this._cache[lang];
        return;
      }

      try {
        const url = chrome.runtime.getURL(`_locales/${lang}/messages.json`);
        const resp = await fetch(url);
        this._messages = await resp.json();
        this._cache[lang] = this._messages;
      } catch {
        try {
          if (this._cache.en) {
            this._messages = this._cache.en;
            return;
          }
          const url = chrome.runtime.getURL('_locales/en/messages.json');
          const resp = await fetch(url);
          this._messages = await resp.json();
          this._cache.en = this._messages;
        } catch {
          this._messages = {};
        }
      }
    },

    t(key, vars) {
      let str = this._useNative
        ? (chrome.i18n.getMessage(key) || key)
        : (this._messages[key]?.message || chrome.i18n.getMessage(key) || key);
      if (vars && typeof str === 'string') {
        for (const [k, v] of Object.entries(vars)) {
          str = str.replaceAll(`{${k}}`, String(v));
        }
      }
      return str;
    },

    apply() {
      const elements = document.querySelectorAll(
        '[data-i18n], [data-i18n-placeholder], [data-i18n-title], [data-i18n-aria-label]'
      );
      for (let i = 0; i < elements.length; i++) {
        const el = elements[i];
        const textKey = el.getAttribute('data-i18n');
        if (textKey) {
          const v = this.t(textKey);
          if (v) el.textContent = v;
        }
        const phKey = el.getAttribute('data-i18n-placeholder');
        if (phKey) {
          const v = this.t(phKey);
          if (v) el.placeholder = v;
        }
        const titleKey = el.getAttribute('data-i18n-title');
        if (titleKey) {
          const v = this.t(titleKey);
          if (v) el.title = v;
        }
        const ariaKey = el.getAttribute('data-i18n-aria-label');
        if (ariaKey) {
          const v = this.t(ariaKey);
          if (v) el.setAttribute('aria-label', v);
        }
      }
    }
  };

  window.I18n = I18n;
})();
