// =============================================================================
// RAM Saver — Shared Constants & Pure Utilities
// Universal module: works in Service Worker (importScripts), Browser (<script>),
// and Node/Jest (require).
// =============================================================================
(function (root) {
  'use strict';

  const ALARM_NAME = 'ram-saver-check';
  const PAUSE_ALARM_NAME = 'ram-saver-resume';
  const RAM_PER_TAB_MB = 60;
  const MIN_ALARM_DELAY_MS = 30 * 1000;
  const DIRTY_FORM_COOLDOWN_MS = 5 * 60 * 1000;
  const ACTIVE_MEDIA_COOLDOWN_MS = 5 * 60 * 1000;
  const MEMORY_RECHECK_DELAY_MS = 2 * 60 * 1000;
  const MAX_URL_LENGTH = 2048;
  const MAX_DOMAIN_LENGTH = 253;
  const MAX_WHITELIST_ITEMS = 500;
  const MAX_SNOOZE_MINUTES = 1440;
  const MAX_DATA_FAVICON_LENGTH = 16384;
  const SUPPORTED_LANGUAGES = Object.freeze(['auto', 'en', 'pt_BR', 'es']);
  const TIMER_PRESETS_MINUTES = Object.freeze([2, 5, 10, 15, 30, 60, 120, 240, 480, 720]);
  const SNOOZE_PRESETS_MINUTES = Object.freeze([30, 60, 120, 240]);
  const SYSTEM_URL_PREFIXES = Object.freeze([
    'chrome://',
    'chrome-extension://',
    'edge://',
    'about:',
    'devtools://',
    'view-source:'
  ]);

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    thresholdMinutes: 30,
    whitelist: [],
    whitelistUrls: [],
    userLanguage: 'auto',
    // Behavior toggles
    noSuspendAudio: true,
    noSuspendPinned: true,
    noSuspendForms: true,
    noSuspendGrouped: false,
    noSuspendOffline: true,
    noSuspendMedia: true,
    suspendOnMinimize: false,
    // Advanced
    lazyLoadStartup: true,
    activeTabLimit: false,
    activeTabLimitCount: 20,
    aggressiveMode: false,
    memoryThresholdEnabled: false,
    memoryThresholdPercent: 80,
    // Badge & Indicators
    showBadge: true,
    markSuspendedTitle: true
  });

  /**
   * Normalizes a URL by stripping query string, hash, and trailing slash.
   * @param {string} url
   * @returns {string}
   */
  function normalizeUrl(url) {
    if (typeof url !== 'string') return '';
    try {
      const u = new URL(url.trim());
      return `${u.origin}${u.pathname}`.replace(/\/$/, '');
    } catch {
      return url.trim();
    }
  }

  /**
   * Normalizes a domain string by stripping protocol, www, path, and port.
   * @param {string} d
   * @returns {string}
   */
  function normalizeDomain(d) {
    if (typeof d !== 'string') return '';
    return d
      .trim()
      .toLowerCase()
      .replace(/^(https?:\/\/)?(www\.)?/, '')
      .split('/')[0]
      .replace(/:\d+$/, '');
  }

  /**
   * Extracts a lowercase hostname without leading www. from a URL string.
   * Returns empty string for invalid URLs or URLs without a hostname (e.g. file://).
   * @param {string} url
   * @returns {string}
   */
  function extractHostname(url) {
    if (typeof url !== 'string' || !url) return '';
    try {
      return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return '';
    }
  }

  /**
   * Returns true if the string is a valid domain (no unsupported protocol, valid labels & TLD).
   * @param {string} d
   * @returns {boolean}
   */
  function isValidDomain(d) {
    if (typeof d !== 'string') return false;
    const clean = d
      .trim()
      .toLowerCase()
      .replace(/^(https?:\/\/)?(www\.)?/, '')
      .split('/')[0];
    if (!clean || clean.length > 253) return false;
    return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(clean);
  }

  /**
   * Returns true if the string is a valid http/https URL without embedded credentials.
   * @param {string} u
   * @returns {boolean}
   */
  function isValidUrl(u) {
    if (typeof u !== 'string') return false;
    const trimmed = u.trim();
    if (!trimmed || trimmed.length > MAX_URL_LENGTH) return false;
    try {
      const p = new URL(trimmed);
      if (p.protocol !== 'https:' && p.protocol !== 'http:') return false;
      if (p.username || p.password) return false;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Returns true if a hostname resolves syntactically to localhost, private RFC1918,
   * loopback, link-local, CGNAT, or non-public internal host formats.
   * Used to prevent local network probing (SSRF) when loading untrusted remote favicons.
   * @param {string} hostname
   * @returns {boolean}
   */
  function isPrivateOrLocalHost(hostname) {
    if (typeof hostname !== 'string' || !hostname) return true;
    const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!h) return true;

    if (
      h === 'localhost' ||
      h.endsWith('.localhost') ||
      h.endsWith('.local') ||
      h.endsWith('.internal')
    ) {
      return true;
    }

    // IPv6 literals (loopback ::1, unspecified ::, unique local fc00::/7, link-local fe80::/10, v4-mapped)
    if (h.includes(':')) {
      if (h === '::1' || h === '::' || h === '0:0:0:0:0:0:0:1' || h === '0:0:0:0:0:0:0:0') {
        return true;
      }
      if (/^(?:fc|fd)[0-9a-f]{2}:/i.test(h)) return true;
      if (/^fe[89ab][0-9a-f]:/i.test(h)) return true;
      if (h.startsWith('::ffff:')) {
        const mapped = h.slice(7);
        return isPrivateOrLocalHost(mapped);
      }
      return true; // Reject raw IPv6 literals for external favicon fetches
    }

    // Numeric / hex / octal single-label IP shorthands (e.g. 2130706433, 0x7f000001)
    if (/^(?:\d+|0x[0-9a-f]+)$/i.test(h)) return true;

    // Dotted IPv4 addresses
    const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (ipv4Match) {
      const a = Number(ipv4Match[1]);
      const b = Number(ipv4Match[2]);
      const c = Number(ipv4Match[3]);
      const d = Number(ipv4Match[4]);
      if (a > 255 || b > 255 || c > 255 || d > 255) return true;
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a >= 224) return true; // Multicast & reserved
    }

    return false;
  }

  /**
   * Sanitizes a tab's untrusted favIconUrl before assigning to <img src> in extension UI.
   * Permits only own-extension URLs, small raster data:image URIs (<= 16 KB), or public
   * HTTPS URLs without credentials or private/loopback hosts. Returns '' if unsafe.
   * @param {string|null|undefined} rawUrl
   * @param {string} [extensionOrigin='']
   * @returns {string}
   */
  function sanitizeFaviconUrl(rawUrl, extensionOrigin = '') {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';

    if (extensionOrigin && trimmed.startsWith(extensionOrigin)) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'chrome-extension:' && parsed.href.startsWith(extensionOrigin)) {
          return parsed.href;
        }
      } catch {
        return '';
      }
      return '';
    }

    if (trimmed.startsWith('data:')) {
      if (trimmed.length > MAX_DATA_FAVICON_LENGTH) return '';
      if (
        /^data:image\/(?:png|jpeg|jpg|gif|webp|x-icon|vnd\.microsoft\.icon|bmp|avif);base64,[A-Za-z0-9+/=]+$/i.test(
          trimmed
        )
      ) {
        return trimmed;
      }
      return '';
    }

    if (trimmed.length > MAX_URL_LENGTH) return '';

    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') return '';
      if (parsed.username || parsed.password) return '';
      if (isPrivateOrLocalHost(parsed.hostname)) return '';
      return parsed.href;
    } catch {
      return '';
    }
  }

  /**
   * Returns a strictly validated, schema-clean copy of extension settings containing
   * only known DEFAULT_SETTINGS keys with bounded types and ranges.
   * @param {object|null|undefined} raw
   * @returns {object}
   */
  function sanitizeSettings(raw) {
    const clean = { ...DEFAULT_SETTINGS };
    if (!raw || typeof raw !== 'object') return clean;

    const boolKeys = [
      'enabled',
      'noSuspendAudio',
      'noSuspendPinned',
      'noSuspendForms',
      'noSuspendGrouped',
      'noSuspendOffline',
      'noSuspendMedia',
      'suspendOnMinimize',
      'lazyLoadStartup',
      'activeTabLimit',
      'aggressiveMode',
      'memoryThresholdEnabled',
      'showBadge',
      'markSuspendedTitle'
    ];
    for (let i = 0; i < boolKeys.length; i++) {
      const key = boolKeys[i];
      if (typeof raw[key] === 'boolean') {
        clean[key] = raw[key];
      }
    }

    const clampInt = (val, min, max, fallback) => {
      const n = Number(val);
      if (!Number.isFinite(n)) return fallback;
      return Math.max(min, Math.min(max, Math.round(n)));
    };

    clean.thresholdMinutes = clampInt(
      raw.thresholdMinutes,
      1,
      MAX_SNOOZE_MINUTES,
      DEFAULT_SETTINGS.thresholdMinutes
    );
    clean.activeTabLimitCount = clampInt(
      raw.activeTabLimitCount,
      1,
      500,
      DEFAULT_SETTINGS.activeTabLimitCount
    );
    clean.memoryThresholdPercent = clampInt(
      raw.memoryThresholdPercent,
      50,
      95,
      DEFAULT_SETTINGS.memoryThresholdPercent
    );

    if (typeof raw.userLanguage === 'string' && SUPPORTED_LANGUAGES.includes(raw.userLanguage)) {
      clean.userLanguage = raw.userLanguage;
    }

    if (Array.isArray(raw.whitelist)) {
      const sanitizedDomains = [];
      for (let i = 0; i < raw.whitelist.length && sanitizedDomains.length < MAX_WHITELIST_ITEMS; i++) {
        const item = raw.whitelist[i];
        if (typeof item === 'string') {
          const trimmed = item.trim();
          if (trimmed && trimmed.length <= MAX_DOMAIN_LENGTH) {
            sanitizedDomains.push(trimmed);
          }
        }
      }
      clean.whitelist = sanitizedDomains;
    }

    if (Array.isArray(raw.whitelistUrls)) {
      const sanitizedUrls = [];
      for (let i = 0; i < raw.whitelistUrls.length && sanitizedUrls.length < MAX_WHITELIST_ITEMS; i++) {
        const item = raw.whitelistUrls[i];
        if (typeof item === 'string') {
          const trimmed = item.trim();
          if (trimmed && trimmed.length <= MAX_URL_LENGTH) {
            sanitizedUrls.push(trimmed);
          }
        }
      }
      clean.whitelistUrls = sanitizedUrls;
    }

    return clean;
  }

  /**
   * Returns true if the URL is a Chrome/system internal URL.
   * @param {string|null|undefined} url
   * @returns {boolean}
   */
  function isSystemUrl(url) {
    if (!url) return true;
    for (let i = 0; i < SYSTEM_URL_PREFIXES.length; i++) {
      if (url.startsWith(SYSTEM_URL_PREFIXES[i])) return true;
    }
    return false;
  }

  /**
   * Returns true if the tab belongs to a Chrome tab group.
   * @param {object} tab
   * @returns {boolean}
   */
  function isTabInGroup(tab) {
    return Boolean(tab) && typeof tab.groupId === 'number' && tab.groupId > -1;
  }

  /**
   * Precompiles domain and URL whitelists into O(1) lookup maps so repeated checks
   * across many tabs avoid re-parsing every whitelist entry on every tab.
   * @param {string[]} whitelist
   * @param {string[]} whitelistUrls
   * @returns {{ domains: Map<string, string>, urlsByOrigin: Map<string, Array<{ normalized: string, raw: string }>> }}
   */
  function compileWhitelist(whitelist, whitelistUrls) {
    const domains = new Map();
    if (Array.isArray(whitelist)) {
      for (let i = 0; i < whitelist.length; i++) {
        const entry = whitelist[i];
        if (typeof entry !== 'string') continue;
        const dom = entry.toLowerCase().trim().replace(/^www\./, '');
        if (dom && !domains.has(dom)) {
          domains.set(dom, entry);
        }
      }
    }

    const urlsByOrigin = new Map();
    if (Array.isArray(whitelistUrls)) {
      for (let i = 0; i < whitelistUrls.length; i++) {
        const entry = whitelistUrls[i];
        if (typeof entry !== 'string' || !entry) continue;
        const trimmed = entry.trim();
        if (!trimmed) continue;
        let origin = '';
        let normalized = trimmed;
        try {
          const parsed = new URL(trimmed);
          origin = parsed.origin;
          normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/$/, '');
        } catch {
          // Keep raw trimmed string under '' bucket for backwards compatibility
        }
        if (!normalized) continue;
        let bucket = urlsByOrigin.get(origin);
        if (!bucket) {
          bucket = [];
          urlsByOrigin.set(origin, bucket);
        }
        bucket.push({ normalized, raw: entry });
      }
    }

    return { domains, urlsByOrigin };
  }

  function matchHostnameCompiled(hostname, domainsMap) {
    if (!hostname || !domainsMap || domainsMap.size === 0) return null;
    let candidate = hostname;
    while (candidate) {
      const hit = domainsMap.get(candidate);
      if (hit !== undefined) return hit;
      const dotIdx = candidate.indexOf('.');
      if (dotIdx === -1) break;
      candidate = candidate.slice(dotIdx + 1);
    }
    return null;
  }

  function matchUrlCompiled(url, urlsByOrigin, parsedUrl) {
    if (!url || !urlsByOrigin || urlsByOrigin.size === 0) return null;
    let origin = '';
    let normalized = '';
    if (parsedUrl) {
      origin = parsedUrl.origin;
      normalized = `${parsedUrl.origin}${parsedUrl.pathname}`.replace(/\/$/, '');
    } else {
      try {
        const parsed = new URL(url.trim());
        origin = parsed.origin;
        normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/$/, '');
      } catch {
        normalized = url.trim();
      }
    }
    if (!normalized) return null;
    const bucket = urlsByOrigin.get(origin);
    if (!bucket) return null;
    for (let i = 0; i < bucket.length; i++) {
      const { normalized: normalizedEntry, raw } = bucket[i];
      if (normalized === normalizedEntry || normalized.startsWith(`${normalizedEntry}/`)) {
        return raw;
      }
    }
    return null;
  }

  /**
   * Returns the matching whitelist domain entry for the given URL, or null.
   * Accepts either a raw string[] whitelist or a compiled matcher from compileWhitelist().
   * @param {string} url
   * @param {string[]|{ domains: Map<string, string> }} whitelist
   * @returns {string|null}
   */
  function findMatchingDomain(url, whitelist) {
    if (!url || !whitelist) return null;
    if (whitelist.domains instanceof Map) {
      if (whitelist.domains.size === 0) return null;
      const hostname = extractHostname(url);
      return matchHostnameCompiled(hostname, whitelist.domains);
    }
    if (!Array.isArray(whitelist) || whitelist.length === 0) return null;
    const hostname = extractHostname(url);
    if (!hostname) return null;
    for (let i = 0; i < whitelist.length; i++) {
      const d = whitelist[i];
      if (typeof d !== 'string') continue;
      const dom = d.toLowerCase().trim().replace(/^www\./, '');
      if (dom && (hostname === dom || hostname.endsWith(`.${dom}`))) {
        return d;
      }
    }
    return null;
  }

  /**
   * Returns true if the given URL's hostname matches any whitelisted domain.
   * @param {string} url
   * @param {string[]|{ domains: Map<string, string> }} whitelist
   * @returns {boolean}
   */
  function isDomainWhitelisted(url, whitelist) {
    return findMatchingDomain(url, whitelist) !== null;
  }

  /**
   * Returns the matching whitelist URL entry for the given URL, or null.
   * Enforces path-segment boundaries so /app does not match /apple and
   * https://a.com does not match https://a.com.evil.com.
   * Accepts either a raw string[] whitelist or a compiled matcher from compileWhitelist().
   * @param {string} url
   * @param {string[]|{ urlsByOrigin: Map<string, Array> }} whitelistUrls
   * @returns {string|null}
   */
  function findMatchingUrl(url, whitelistUrls) {
    if (!url || !whitelistUrls) return null;
    if (whitelistUrls.urlsByOrigin instanceof Map) {
      return matchUrlCompiled(url, whitelistUrls.urlsByOrigin, null);
    }
    if (!Array.isArray(whitelistUrls) || whitelistUrls.length === 0) return null;
    const normalized = normalizeUrl(url);
    if (!normalized) return null;
    for (let i = 0; i < whitelistUrls.length; i++) {
      const entry = whitelistUrls[i];
      if (typeof entry !== 'string' || !entry) continue;
      const normalizedEntry = normalizeUrl(entry);
      if (
        normalizedEntry &&
        (normalized === normalizedEntry || normalized.startsWith(`${normalizedEntry}/`))
      ) {
        return entry;
      }
    }
    return null;
  }

  /**
   * Returns true if the normalized URL matches any whitelisted URL prefix at a path boundary.
   * @param {string} url
   * @param {string[]|{ urlsByOrigin: Map<string, Array> }} whitelistUrls
   * @returns {boolean}
   */
  function isUrlWhitelisted(url, whitelistUrls) {
    return findMatchingUrl(url, whitelistUrls) !== null;
  }

  /**
   * Checks a tab URL against compiled whitelist maps with at most one URL parse.
   * Returns 'domain', 'url', or null.
   * @param {string} url
   * @param {{ domains: Map<string, string>, urlsByOrigin: Map<string, Array> }} compiled
   * @returns {'domain'|'url'|null}
   */
  function matchCompiledWhitelist(url, compiled) {
    const hasDomains = compiled.domains.size > 0;
    const hasUrls = compiled.urlsByOrigin.size > 0;
    if (!hasDomains && !hasUrls) return null;

    let parsedUrl = null;
    try {
      parsedUrl = new URL(url.trim());
    } catch {
      parsedUrl = null;
    }

    if (hasDomains && parsedUrl) {
      const hostname = parsedUrl.hostname.toLowerCase().replace(/^www\./, '');
      if (matchHostnameCompiled(hostname, compiled.domains) !== null) {
        return 'domain';
      }
    }

    if (hasUrls && matchUrlCompiled(url, compiled.urlsByOrigin, parsedUrl) !== null) {
      return 'url';
    }

    return null;
  }

  /**
   * Returns true if temporary pause (Snooze) is currently active.
   * @param {number} pausedUntil
   * @param {number} [nowMs=Date.now()]
   * @returns {boolean}
   */
  function isPaused(pausedUntil, nowMs = Date.now()) {
    return typeof pausedUntil === 'number' && Number.isFinite(pausedUntil) && pausedUntil > nowMs;
  }

  /**
   * Returns remaining pause duration in milliseconds, or 0 if not paused.
   * @param {number} pausedUntil
   * @param {number} [nowMs=Date.now()]
   * @returns {number}
   */
  function getRemainingPauseMs(pausedUntil, nowMs = Date.now()) {
    return isPaused(pausedUntil, nowMs) ? pausedUntil - nowMs : 0;
  }

  /**
   * Computes system RAM usage stats from chrome.system.memory.getInfo() payload.
   * @param {{ capacity: number, availableCapacity: number }|null|undefined} memInfo
   * @returns {{ totalBytes: number, usedBytes: number, availableBytes: number, totalGB: number, usedGB: number, availableGB: number, usedPercent: number }|null}
   */
  function calculateMemoryUsage(memInfo) {
    if (!memInfo || typeof memInfo.capacity !== 'number' || !Number.isFinite(memInfo.capacity) || memInfo.capacity <= 0) {
      return null;
    }
    const totalBytes = memInfo.capacity;
    const rawAvail = typeof memInfo.availableCapacity === 'number' && Number.isFinite(memInfo.availableCapacity)
      ? memInfo.availableCapacity
      : 0;
    const availableBytes = Math.max(0, Math.min(totalBytes, rawAvail));
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    const bytesPerGB = 1024 * 1024 * 1024;
    const totalGB = Math.round((totalBytes / bytesPerGB) * 10) / 10;
    const usedGB = Math.round((usedBytes / bytesPerGB) * 10) / 10;
    const availableGB = Math.round((availableBytes / bytesPerGB) * 10) / 10;
    const usedPercent = Math.round((usedBytes / totalBytes) * 100);
    return {
      totalBytes,
      usedBytes,
      availableBytes,
      totalGB,
      usedGB,
      availableGB,
      usedPercent
    };
  }

  /**
   * Returns true if auto-suspension is allowed under the current system RAM threshold setting.
   * Fails open (returns true) if memoryThresholdEnabled is off or memInfo is unavailable.
   * @param {{ capacity: number, availableCapacity: number }|null|undefined} memInfo
   * @param {object} settings
   * @returns {boolean}
   */
  function isMemoryAboveThreshold(memInfo, settings) {
    if (!settings || !settings.memoryThresholdEnabled) return true;
    const usage = calculateMemoryUsage(memInfo);
    if (!usage) return true;
    const rawThreshold = Number(settings.memoryThresholdPercent);
    const threshold = Number.isFinite(rawThreshold)
      ? Math.max(1, Math.min(100, rawThreshold))
      : 80;
    return usage.usedPercent >= threshold;
  }

  /**
   * Returns the effective inactivity threshold in milliseconds (respecting aggressiveMode).
   * @param {object} settings
   * @returns {number}
   */
  function getEffectiveThresholdMs(settings) {
    const rawMinutes = Number(settings?.thresholdMinutes);
    const thresholdMinutes = Number.isFinite(rawMinutes) && rawMinutes > 0
      ? rawMinutes
      : DEFAULT_SETTINGS.thresholdMinutes;
    const effectiveMinutes = settings?.aggressiveMode
      ? Math.min(thresholdMinutes, 5)
      : thresholdMinutes;
    return Math.max(1, effectiveMinutes) * 60 * 1000;
  }

  /**
   * Returns the local calendar date string (YYYY-MM-DD) for daily stats rollover.
   * @param {Date|number} [date=new Date()]
   * @returns {string}
   */
  function getLocalDateKey(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  /**
   * Returns the specific immunity reason for a tab, or null if not immune.
   * @param {object} tab
   * @param {object} settings
   * @param {boolean} [isExempt=false]
   * @param {{ domains: Map<string, string>, urlsByOrigin: Map<string, Array> }|null} [compiledWhitelist=null]
   * @returns {'exempt'|'pinned'|'audible'|'grouped'|'system'|'domain'|'url'|null}
   */
  function getTabImmunityReason(tab, settings, isExempt = false, compiledWhitelist = null) {
    if (!tab) return 'system';
    if (isExempt) return 'exempt';
    if (settings?.noSuspendPinned && tab.pinned) return 'pinned';
    if (settings?.noSuspendAudio && tab.audible) return 'audible';
    if (settings?.noSuspendGrouped && isTabInGroup(tab)) return 'grouped';
    if (!tab.url || tab.url === 'about:blank' || isSystemUrl(tab.url)) return 'system';
    if (compiledWhitelist) {
      return matchCompiledWhitelist(tab.url, compiledWhitelist);
    }
    if (isDomainWhitelisted(tab.url, settings?.whitelist)) return 'domain';
    if (isUrlWhitelisted(tab.url, settings?.whitelistUrls)) return 'url';
    return null;
  }

  /**
   * Determines whether a tab is immune from suspension (ignoring inactivity time).
   * @param {object} tab
   * @param {object} settings
   * @param {boolean} [isExempt=false]
   * @param {{ domains: Map<string, string>, urlsByOrigin: Map<string, Array> }|null} [compiledWhitelist=null]
   * @returns {boolean}
   */
  function isTabImmune(tab, settings, isExempt = false, compiledWhitelist = null) {
    return getTabImmunityReason(tab, settings, isExempt, compiledWhitelist) !== null;
  }

  /**
   * Computes milliseconds remaining until a non-immune background tab becomes eligible
   * for automatic suspension, or null if the tab is active, discarded, or immune.
   * @param {object} tab
   * @param {object} settings
   * @param {number|undefined} lastActiveMs
   * @param {number} nowMs
   * @param {boolean} [isExempt=false]
   * @param {{ domains: Map<string, string>, urlsByOrigin: Map<string, Array> }|null} [compiledWhitelist=null]
   * @returns {number|null}
   */
  function getTabRemainingMs(
    tab,
    settings,
    lastActiveMs,
    nowMs,
    isExempt = false,
    compiledWhitelist = null
  ) {
    if (!tab || tab.active || tab.discarded) return null;
    if (getTabImmunityReason(tab, settings, isExempt, compiledWhitelist) !== null) return null;
    const thresholdMs = getEffectiveThresholdMs(settings);
    if (typeof lastActiveMs !== 'number' || !Number.isFinite(lastActiveMs)) {
      return thresholdMs;
    }
    return Math.max(0, (lastActiveMs + thresholdMs) - nowMs);
  }

  /**
   * Determines whether a tab is eligible for suspension given the current settings.
   * @param {object} tab - Chrome Tab object
   * @param {object} settings - Extension settings
   * @param {number} lastActiveMs - Timestamp when tab was last active (ms since epoch)
   * @param {number} nowMs - Current timestamp (ms since epoch)
   * @param {boolean} [forceAll=false] - If true, ignore the time threshold and global pause/offline/RAM gates
   * @param {boolean} [isExempt=false] - If true, tab is session-exempt
   * @param {boolean} [hasUnsavedForm=false] - If true, tab has unsaved form inputs
   * @param {{ domains: Map<string, string>, urlsByOrigin: Map<string, Array> }|null} [compiledWhitelist=null]
   * @param {{ pausedUntil?: number, isOffline?: boolean, hasActiveMedia?: boolean, memoryAboveThreshold?: boolean }|null} [context=null]
   * @returns {{ eligible: boolean, reason: string }}
   */
  function isTabEligible(
    tab,
    settings,
    lastActiveMs,
    nowMs,
    forceAll = false,
    isExempt = false,
    hasUnsavedForm = false,
    compiledWhitelist = null,
    context = null
  ) {
    if (!tab) return { eligible: false, reason: 'invalid_tab' };
    if (tab.active) return { eligible: false, reason: 'active' };
    if (tab.discarded) return { eligible: false, reason: 'already_discarded' };
    if (isExempt) return { eligible: false, reason: 'tab_exempt' };
    if (!forceAll && context && isPaused(context.pausedUntil, nowMs)) {
      return { eligible: false, reason: 'paused' };
    }
    if (!forceAll && settings.noSuspendOffline && context?.isOffline) {
      return { eligible: false, reason: 'offline' };
    }
    if (!forceAll && settings.memoryThresholdEnabled && context?.memoryAboveThreshold === false) {
      return { eligible: false, reason: 'memory_below_threshold' };
    }
    if (settings.noSuspendPinned && tab.pinned) return { eligible: false, reason: 'pinned' };
    if (settings.noSuspendAudio && tab.audible) return { eligible: false, reason: 'audible' };
    if (settings.noSuspendForms && hasUnsavedForm) return { eligible: false, reason: 'unsaved_form' };
    if (settings.noSuspendMedia && context?.hasActiveMedia) {
      return { eligible: false, reason: 'active_media' };
    }
    if (settings.noSuspendGrouped && isTabInGroup(tab)) {
      return { eligible: false, reason: 'grouped' };
    }
    if (!tab.url || tab.url === 'about:blank') return { eligible: false, reason: 'no_url' };
    if (isSystemUrl(tab.url)) return { eligible: false, reason: 'system_url' };

    if (compiledWhitelist) {
      const wlHit = matchCompiledWhitelist(tab.url, compiledWhitelist);
      if (wlHit === 'domain') return { eligible: false, reason: 'domain_whitelisted' };
      if (wlHit === 'url') return { eligible: false, reason: 'url_whitelisted' };
    } else {
      if (isDomainWhitelisted(tab.url, settings.whitelist)) {
        return { eligible: false, reason: 'domain_whitelisted' };
      }
      if (isUrlWhitelisted(tab.url, settings.whitelistUrls)) {
        return { eligible: false, reason: 'url_whitelisted' };
      }
    }

    const thresholdMs = getEffectiveThresholdMs(settings);
    const inactiveMs = nowMs - lastActiveMs;

    if (!forceAll && inactiveMs < thresholdMs) {
      return { eligible: false, reason: 'not_yet_inactive' };
    }

    return { eligible: true, reason: 'ok' };
  }

  /**
   * Computes the adaptive delay (in ms) until the next alarm check should run.
   * Returns null when automatic suspension is disabled so the alarm can be cleared
   * and the Service Worker can sleep with zero periodic wakeups.
   *
   * @param {object[]} tabs - Current non-discarded tabs
   * @param {object} settings - Extension settings
   * @param {Record<string, number>} activityData - Session map containing `tab_${id}` timestamps
   * @param {Record<string, boolean>} exemptData - Session map containing `exempt_tab_${id}` flags
   * @param {number} nowMs - Current timestamp (ms)
   * @param {Map<number, number>|null} [dirtyFormMap=null] - Map of tabId -> cooldown expiration ms
   * @param {{ domains: Map<string, string>, urlsByOrigin: Map<string, Array> }|null} [compiledWhitelist=null]
   * @param {number} [minDelayMs=MIN_ALARM_DELAY_MS]
   * @param {{ pausedUntil?: number, activeMediaMap?: Map<number, number>|null }|null} [extra=null]
   * @returns {number|null}
   */
  function computeNextCheckDelayMs(
    tabs,
    settings,
    activityData,
    exemptData,
    nowMs,
    dirtyFormMap = null,
    compiledWhitelist = null,
    minDelayMs = MIN_ALARM_DELAY_MS,
    extra = null
  ) {
    if (!settings || !settings.enabled) return null;

    const pausedUntil = extra?.pausedUntil || 0;
    if (isPaused(pausedUntil, nowMs)) {
      return Math.max(minDelayMs, pausedUntil - nowMs);
    }

    const rawThresholdMs = getEffectiveThresholdMs(settings);
    const maxDelayMs = Math.max(minDelayMs, rawThresholdMs);
    const activeMediaMap = extra?.activeMediaMap || null;

    let earliestDelayMs = maxDelayMs;
    const isActivityMap = activityData instanceof Map;
    const isExemptSet = exemptData instanceof Set;

    if (Array.isArray(tabs)) {
      for (let i = 0; i < tabs.length; i++) {
        const tab = tabs[i];
        if (!tab || tab.active || tab.discarded) continue;

        const isExempt = isExemptSet
          ? exemptData.has(tab.id)
          : Boolean(exemptData && exemptData[`exempt_tab_${tab.id}`]);
        if (isTabImmune(tab, settings, isExempt, compiledWhitelist)) continue;

        const dirtyUntil = dirtyFormMap ? dirtyFormMap.get(tab.id) : undefined;
        const mediaUntil = activeMediaMap ? activeMediaMap.get(tab.id) : undefined;
        const cooldownUntil = Math.max(
          dirtyUntil !== undefined && dirtyUntil > nowMs ? dirtyUntil : 0,
          mediaUntil !== undefined && mediaUntil > nowMs ? mediaUntil : 0
        );
        if (cooldownUntil > nowMs) {
          const cooldownRemaining = cooldownUntil - nowMs;
          if (cooldownRemaining < earliestDelayMs) {
            earliestDelayMs = cooldownRemaining;
          }
          continue;
        }

        const lastActive = isActivityMap
          ? activityData.get(tab.id)
          : (activityData ? activityData[`tab_${tab.id}`] : undefined);
        const remainingMs = lastActive === undefined
          ? rawThresholdMs
          : (lastActive + rawThresholdMs) - nowMs;

        if (remainingMs < earliestDelayMs) {
          earliestDelayMs = remainingMs;
        }
      }
    }

    return Math.max(minDelayMs, Math.min(maxDelayMs, earliestDelayMs));
  }

  const RamSaverUtils = Object.freeze({
    ALARM_NAME,
    PAUSE_ALARM_NAME,
    RAM_PER_TAB_MB,
    MIN_ALARM_DELAY_MS,
    DIRTY_FORM_COOLDOWN_MS,
    ACTIVE_MEDIA_COOLDOWN_MS,
    MEMORY_RECHECK_DELAY_MS,
    MAX_URL_LENGTH,
    MAX_DOMAIN_LENGTH,
    MAX_WHITELIST_ITEMS,
    MAX_SNOOZE_MINUTES,
    MAX_DATA_FAVICON_LENGTH,
    SUPPORTED_LANGUAGES,
    TIMER_PRESETS_MINUTES,
    SNOOZE_PRESETS_MINUTES,
    SYSTEM_URL_PREFIXES,
    DEFAULT_SETTINGS,
    normalizeUrl,
    normalizeDomain,
    extractHostname,
    isValidDomain,
    isValidUrl,
    isPrivateOrLocalHost,
    sanitizeFaviconUrl,
    sanitizeSettings,
    isSystemUrl,
    isTabInGroup,
    isPaused,
    getRemainingPauseMs,
    calculateMemoryUsage,
    isMemoryAboveThreshold,
    getEffectiveThresholdMs,
    getLocalDateKey,
    compileWhitelist,
    findMatchingDomain,
    isDomainWhitelisted,
    findMatchingUrl,
    isUrlWhitelisted,
    getTabImmunityReason,
    isTabImmune,
    getTabRemainingMs,
    isTabEligible,
    computeNextCheckDelayMs
  });

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RamSaverUtils;
  }
  if (root) {
    root.RamSaverUtils = RamSaverUtils;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
