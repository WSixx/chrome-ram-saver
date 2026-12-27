/* =============================================================================
   RAM Saver showcase: behaviour
   Vanilla JS, no dependencies, no network. Text is always set with
   textContent / setAttribute (never innerHTML).
   ============================================================================= */
(function () {
  'use strict';

  const root = document.documentElement;
  root.classList.add('js');

  const I18N = globalThis.RamSaverSiteI18n;
  const STORAGE_KEY = 'ramSaverSiteLang';
  const HTML_LANG = { en: 'en', pt_BR: 'pt-BR', es: 'es' };
  // Same constant as RAM_PER_TAB_MB in utils/shared.js.
  const RAM_PER_TAB_MB = 60;

  let currentLang = 'en';
  let bench = null;

  // ---------------------------------------------------------------------------
  // Language
  // ---------------------------------------------------------------------------
  function readStoredLanguage() {
    try {
      return I18N.matchLanguage(localStorage.getItem(STORAGE_KEY));
    } catch {
      return null;
    }
  }

  function storeLanguage(lang) {
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch { /* storage may be blocked; the choice just is not remembered */ }
  }

  function resolveInitialLanguage() {
    const fromUrl = I18N.matchLanguage(new URLSearchParams(location.search).get('lang'));
    if (fromUrl) return fromUrl;
    const stored = readStoredLanguage();
    if (stored) return stored;
    const prefs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language];
    for (const tag of prefs) {
      const hit = I18N.matchLanguage(tag);
      if (hit) return hit;
    }
    return 'en';
  }

  function applyLanguage(lang) {
    currentLang = lang;
    root.lang = HTML_LANG[lang] || 'en';

    for (const el of document.querySelectorAll('[data-site-i18n]')) {
      el.textContent = I18N.t(lang, el.getAttribute('data-site-i18n'));
    }
    const attrMap = [
      ['data-site-i18n-alt', 'alt'],
      ['data-site-i18n-aria-label', 'aria-label'],
      ['data-site-i18n-title', 'title'],
      ['data-site-i18n-content', 'content']
    ];
    for (const [dataAttr, attr] of attrMap) {
      for (const el of document.querySelectorAll(`[${dataAttr}]`)) {
        el.setAttribute(attr, I18N.t(lang, el.getAttribute(dataAttr)));
      }
    }
    for (const btn of document.querySelectorAll('.lang button')) {
      btn.setAttribute('aria-current', btn.getAttribute('data-lang') === lang ? 'true' : 'false');
    }
    if (bench) bench.render();
  }

  function initLanguageSwitch() {
    for (const btn of document.querySelectorAll('.lang button')) {
      btn.addEventListener('click', () => {
        const lang = btn.getAttribute('data-lang');
        if (!I18N.SUPPORTED.includes(lang) || lang === currentLang) return;
        storeLanguage(lang);
        applyLanguage(lang);
        try {
          const url = new URL(location.href);
          url.searchParams.set('lang', lang);
          history.replaceState(null, '', url);
        } catch { /* ignore */ }
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Tab-strip bench
  // ---------------------------------------------------------------------------
  function createBench(host) {
    const list = host.querySelector('#bench-tabs');
    const select = host.querySelector('#bench-threshold');
    const runBtn = host.querySelector('#bench-run');
    const dupBtn = host.querySelector('#bench-dups');
    const wakeBtn = host.querySelector('#bench-wake');
    const readout = host.querySelector('#bench-readout');
    const say = host.querySelector('#bench-say');
    const calm = globalThis.matchMedia('(prefers-reduced-motion: reduce)');
    if (!list || !select || !runBtn || !dupBtn || !wakeBtn || !readout || !say) return null;

    const tabs = [
      { letter: 'G', title: 'Pull requests · chrome-ram-saver', host: 'github.com', guard: 'current' },
      { letter: 'M', title: 'Weekly sync · Meet', host: 'meet.google.com', guard: 'call' },
      { letter: 'D', title: 'Q4 report, draft', host: 'docs.google.com', guard: 'form' },
      { letter: 'Y', title: 'Lo-fi beats to work to', host: 'youtube.com', guard: 'audio' },
      { letter: 'L', title: 'Dashboard · localhost:3000', host: 'localhost:3000', guard: 'allow' },
      { letter: 'L', title: 'Sprint 14 · Linear', host: 'linear.app', idle: 52, suspended: true },
      { letter: 'M', title: 'Web APIs | MDN', host: 'developer.mozilla.org', idle: 41 },
      { letter: 'M', title: 'Web APIs | MDN', host: 'developer.mozilla.org#examples', idle: 36, dup: true },
      { letter: 'S', title: 'google-chrome questions', host: 'stackoverflow.com', idle: 18 }
    ];
    const timers = [];

    // Build the rows once. Later updates change attributes and text only.
    list.textContent = '';
    tabs.forEach((tab, i) => {
      const li = document.createElement('li');
      li.className = 'tab';
      li.style.setProperty('--i', String(i));

      const letter = document.createElement('span');
      letter.className = 'tab-icon';
      letter.setAttribute('aria-hidden', 'true');
      letter.textContent = tab.letter;

      const sleep = document.createElement('img');
      sleep.className = 'tab-icon tab-icon-sleep';
      sleep.src = 'assets/suspended32.png';
      sleep.width = 28;
      sleep.height = 28;
      sleep.alt = '';

      const main = document.createElement('span');
      main.className = 'tab-main';
      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = tab.title;
      const meta = document.createElement('span');
      meta.className = 'tab-meta';
      const hostEl = document.createElement('span');
      hostEl.className = 'tab-host';
      hostEl.textContent = tab.host;
      const chip = document.createElement('span');
      chip.className = 'tab-chip';
      meta.append(hostEl, chip);
      main.append(title, meta);

      const act = document.createElement('button');
      act.type = 'button';
      act.className = 'tab-act';
      act.addEventListener('click', () => onAction(tab));

      li.append(letter, sleep, main, act);
      tab.el = { li, letter, sleep, chip, act };
    });
    // Letter and sleep icons share the first grid column, so only one is shown.
    for (const tab of tabs) list.append(tab.el.li);

    function threshold() {
      return Number(select.value) || 30;
    }

    function isProtected(tab) {
      return Boolean(tab.guard);
    }

    function eligible(tab) {
      return !tab.closed && !tab.suspended && !isProtected(tab) && tab.idle >= threshold();
    }

    function suspendedCount() {
      return tabs.filter((tab) => tab.suspended && !tab.closed).length;
    }

    function setSay(key, vars) {
      say.textContent = I18N.t(currentLang, key, vars);
    }

    function paintTab(tab) {
      const { li, letter, sleep, chip, act } = tab.el;
      const name = tab.title;
      li.setAttribute('data-state', tab.suspended ? 'suspended' : 'awake');
      letter.hidden = Boolean(tab.suspended);
      sleep.hidden = !tab.suspended;

      let chipKind = 'idle';
      let chipText;
      if (tab.suspended) {
        chipKind = 'sleep';
        chipText = I18N.t(currentLang, 'chip.suspended');
      } else if (isProtected(tab)) {
        chipKind = 'protected';
        chipText = I18N.t(currentLang, `chip.${tab.guard}`);
      } else if (tab.dup) {
        chipKind = 'dup';
        chipText = I18N.t(currentLang, 'chip.duplicate');
      } else {
        chipText = I18N.t(currentLang, 'chip.idle', { m: tab.idle });
      }
      chip.setAttribute('data-kind', chipKind);
      chip.textContent = chipText;
      if (chipKind === 'idle' || chipKind === 'dup') {
        chip.setAttribute('data-over', tab.idle >= threshold() ? '1' : '0');
      } else {
        chip.removeAttribute('data-over');
      }

      if (tab.suspended) {
        act.textContent = I18N.t(currentLang, 'act.wake');
        act.setAttribute('aria-label', I18N.t(currentLang, 'act.wakeAria', { title: name }));
      } else if (isProtected(tab)) {
        act.textContent = I18N.t(currentLang, 'act.why');
        act.setAttribute('aria-label', I18N.t(currentLang, 'act.keptAria', { title: name }));
      } else {
        act.textContent = I18N.t(currentLang, 'act.suspend');
        act.setAttribute('aria-label', I18N.t(currentLang, 'act.suspendAria', { title: name }));
      }
    }

    function render() {
      for (const tab of tabs) {
        if (tab.closed) continue;
        paintTab(tab);
      }
      const n = suspendedCount();
      readout.textContent = n === 0
        ? I18N.t(currentLang, 'bench.readoutNone')
        : I18N.t(currentLang, 'bench.readout', { n, mb: n * RAM_PER_TAB_MB });
    }

    function flash(tab) {
      tab.el.li.setAttribute('data-flash', '1');
      globalThis.setTimeout(() => tab.el.li.removeAttribute('data-flash'), 420);
    }

    function onAction(tab) {
      if (tab.suspended) {
        tab.suspended = false;
        tab.idle = 1;
        flash(tab);
        render();
        setSay('bench.say.woke', { title: tab.title });
        return;
      }
      if (isProtected(tab)) {
        setSay('bench.say.kept', { title: tab.title, reason: I18N.t(currentLang, `reason.${tab.guard}`) });
        flash(tab);
        return;
      }
      tab.suspended = true;
      flash(tab);
      render();
      setSay('bench.say.suspended', { title: tab.title });
    }

    function clearTimers() {
      while (timers.length) globalThis.clearTimeout(timers.pop());
    }

    runBtn.addEventListener('click', () => {
      clearTimers();
      const targets = tabs.filter(eligible);
      if (targets.length === 0) {
        setSay('bench.say.runNone', { m: threshold() });
        return;
      }
      targets.forEach((tab, i) => {
        const go = () => {
          tab.suspended = true;
          flash(tab);
          render();
        };
        if (calm.matches) go();
        else timers.push(globalThis.setTimeout(go, i * 110));
      });
      setSay(targets.length === 1 ? 'bench.say.runOne' : 'bench.say.runMany', { n: targets.length });
    });

    dupBtn.addEventListener('click', () => {
      const dups = tabs.filter((tab) => tab.dup && !tab.closed);
      if (dups.length === 0) {
        setSay('bench.say.noDup');
        return;
      }
      for (const tab of dups) {
        tab.closed = true;
        tab.el.li.remove();
      }
      render();
      setSay(dups.length === 1 ? 'bench.say.closedOne' : 'bench.say.closedMany', { n: dups.length });
    });

    wakeBtn.addEventListener('click', () => {
      clearTimers();
      const asleep = tabs.filter((tab) => tab.suspended && !tab.closed);
      if (asleep.length === 0) {
        setSay('bench.say.wokeNone');
        return;
      }
      for (const tab of asleep) {
        tab.suspended = false;
        tab.idle = 1;
      }
      render();
      setSay('bench.say.wokeAll');
    });

    select.addEventListener('change', render);

    return { render };
  }

  // ---------------------------------------------------------------------------
  // Reveal on scroll (content is visible by default; this only adds the entrance)
  // ---------------------------------------------------------------------------
  function initReveal() {
    const items = [...document.querySelectorAll('[data-reveal]')];
    if (!items.length) return;
    if (!('IntersectionObserver' in globalThis)) {
      for (const el of items) el.classList.add('is-in');
      return;
    }
    const seen = new Map();
    for (const el of items) {
      const parent = el.parentElement;
      const n = seen.get(parent) || 0;
      seen.set(parent, n + 1);
      el.style.setProperty('--d', `${Math.min(n, 4) * 70}ms`);
    }
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-in');
        io.unobserve(entry.target);
      }
    }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    for (const el of items) io.observe(el);
  }

  // ---------------------------------------------------------------------------
  // Footer wordmark, fitted to the content width by measurement
  // ---------------------------------------------------------------------------
  function fitFootName() {
    const el = document.getElementById('foot-name');
    if (!el) return;
    const fit = () => {
      el.style.fontSize = '100px';
      const range = document.createRange();
      range.selectNodeContents(el);
      const natural = range.getBoundingClientRect().width;
      const room = el.getBoundingClientRect().width;
      if (natural > 0 && room > 0) {
        el.style.fontSize = `${Math.floor((100 * room) / natural * 0.99 * 10) / 10}px`;
      }
    };
    fit();
    globalThis.addEventListener('resize', fit);
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------
  function boot() {
    try {
      const benchHost = document.getElementById('bench');
      if (benchHost) bench = createBench(benchHost);
      initLanguageSwitch();
      applyLanguage(resolveInitialLanguage());
      initReveal();
      fitFootName();
    } catch {
      // Never leave content hidden if something above fails.
      root.classList.remove('js');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
