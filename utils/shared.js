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
  const SYNC_ITEM_QUOTA_BYTES = 8192;
  const MAX_SNOOZE_MINUTES = 1440;
  const MAX_DATA_FAVICON_LENGTH = 16384;
  const STATS_HISTORY_DAYS = 7;
  const OPTIONAL_HOST_ORIGINS = Object.freeze(['<all_urls>']);
  const SUPPORTED_LANGUAGES = Object.freeze(['auto', 'en', 'pt_BR', 'es']);
  const SUPPORTED_THEMES = Object.freeze(['auto', 'light', 'dark']);
  const SUPPORTED_UI_MODES = Object.freeze(['popup', 'sidepanel']);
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
    theme: 'auto',
    uiMode: 'popup',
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

  // Pre-allocated frozen result singletons for isTabEligible (zero heap allocation)
  const RES_OK = Object.freeze({ eligible: true, reason: 'ok' });
  const RES_INVALID_TAB = Object.freeze({ eligible: false, reason: 'invalid_tab' });
  const RES_ACTIVE = Object.freeze({ eligible: false, reason: 'active' });
  const RES_ALREADY_DISCARDED = Object.freeze({ eligible: false, reason: 'already_discarded' });
  const RES_TAB_EXEMPT = Object.freeze({ eligible: false, reason: 'tab_exempt' });
  const RES_SNOOZED = Object.freeze({ eligible: false, reason: 'snoozed' });
  const RES_PAUSED = Object.freeze({ eligible: false, reason: 'paused' });
  const RES_OFFLINE = Object.freeze({ eligible: false, reason: 'offline' });
  const RES_MEMORY_BELOW_THRESHOLD = Object.freeze({ eligible: false, reason: 'memory_below_threshold' });
  const RES_PINNED = Object.freeze({ eligible: false, reason: 'pinned' });
  const RES_AUDIBLE = Object.freeze({ eligible: false, reason: 'audible' });
  const RES_NOT_DISCARDABLE = Object.freeze({ eligible: false, reason: 'not_discardable' });
  const RES_LOADING = Object.freeze({ eligible: false, reason: 'loading' });
  const RES_UNSAVED_FORM = Object.freeze({ eligible: false, reason: 'unsaved_form' });
  const RES_ACTIVE_MEDIA = Object.freeze({ eligible: false, reason: 'active_media' });
  const RES_GROUPED = Object.freeze({ eligible: false, reason: 'grouped' });
  const RES_NO_URL = Object.freeze({ eligible: false, reason: 'no_url' });
  const RES_SYSTEM_URL = Object.freeze({ eligible: false, reason: 'system_url' });
  const RES_DOMAIN_WHITELISTED = Object.freeze({ eligible: false, reason: 'domain_whitelisted' });
  const RES_URL_WHITELISTED = Object.freeze({ eligible: false, reason: 'url_whitelisted' });
  const RES_NOT_YET_INACTIVE = Object.freeze({ eligible: false, reason: 'not_yet_inactive' });

  // Reusable scratch object for zero-allocation fast ASCII HTTP(S) URL parsing.
  // Safe in single-threaded JS as long as callers consume fields synchronously.
  const _fastUrl = {
    schemeLen: 0,
    hostStart: 0,
    hostEnd: 0,
    authEnd: 0,
    pathEnd: 0,
    hasUpper: false,
    isDefaultPort: false
  };

  /**
   * Low-level ASCII fast-path parser for canonical http:// and https:// URLs.
   * Populates `_fastUrl` with index boundaries and returns true on success,
   * or false to signal fallback to WHATWG `new URL()` for edge cases
   * (userinfo, IPv6 brackets, non-ASCII/IDNA, percent-encoded hosts, dot-segments,
   * backslashes, or non-http schemes).
   * @param {string} url
   * @returns {boolean}
   */
  function fastScanHttpUrl(url) {
    const len = url.length;
    if (len < 8) return false;
    // Leading or trailing whitespace -> fallback
    if (url.charCodeAt(0) <= 32 || url.charCodeAt(len - 1) <= 32) return false;

    let schemeLen = 0;
    let isHttps = false;
    const c0 = url.charCodeAt(0);
    if (c0 === 104) { // 'h'
      if (
        url.charCodeAt(1) === 116 && // 't'
        url.charCodeAt(2) === 116 && // 't'
        url.charCodeAt(3) === 112    // 'p'
      ) {
        const c4 = url.charCodeAt(4);
        if (
          c4 === 115 && // 's'
          url.charCodeAt(5) === 58 && // ':'
          url.charCodeAt(6) === 47 && // '/'
          url.charCodeAt(7) === 47    // '/'
        ) {
          schemeLen = 8;
          isHttps = true;
        } else if (
          c4 === 58 && // ':'
          url.charCodeAt(5) === 47 && // '/'
          url.charCodeAt(6) === 47    // '/'
        ) {
          schemeLen = 7;
        } else {
          return false;
        }
      } else {
        return false;
      }
    } else {
      return false;
    }

    let i = schemeLen;
    let colonIdx = -1;
    let hasUpper = false;

    while (i < len) {
      const ch = url.charCodeAt(i);
      if (ch === 47 || ch === 63 || ch === 35) break; // '/', '?', '#'
      if (ch === 58) { // ':'
        if (colonIdx !== -1) return false; // IPv6 or malformed
        colonIdx = i;
      } else if (colonIdx === -1) {
        if (ch >= 65 && ch <= 90) {
          hasUpper = true;
        } else if (
          !(
            (ch >= 97 && ch <= 122) ||
            (ch >= 48 && ch <= 57) ||
            ch === 46 || // '.'
            ch === 45    // '-'
          )
        ) {
          // Reject '@', '[', ']', '%', '\\', whitespace, non-ASCII -> fallback to new URL()
          return false;
        }
      } else if (ch < 48 || ch > 57) {
        // Non-digit in port (could be user:pass@host) -> fallback
        return false;
      }
      i++;
    }

    const authEnd = i;
    const hostEnd = colonIdx !== -1 ? colonIdx : authEnd;
    if (hostEnd <= schemeLen) return false;

    let isDefaultPort = false;
    if (colonIdx !== -1) {
      const portLen = authEnd - colonIdx - 1;
      if (portLen === 0) {
        isDefaultPort = true;
      } else if (isHttps && portLen === 3) {
        if (
          url.charCodeAt(colonIdx + 1) === 52 && // '4'
          url.charCodeAt(colonIdx + 2) === 52 && // '4'
          url.charCodeAt(colonIdx + 3) === 51    // '3'
        ) {
          isDefaultPort = true;
        }
      } else if (!isHttps && portLen === 2) {
        if (
          url.charCodeAt(colonIdx + 1) === 56 && // '8'
          url.charCodeAt(colonIdx + 2) === 48    // '0'
        ) {
          isDefaultPort = true;
        }
      }
    }

    // Scan pathname up to '?' or '#' (reject backslashes or dot-segments for fallback)
    let pathEnd = authEnd;
    while (pathEnd < len) {
      const ch = url.charCodeAt(pathEnd);
      if (ch === 63 || ch === 35) break; // '?', '#'
      if (ch === 92) return false; // '\\'
      if (ch === 46 && pathEnd > authEnd && url.charCodeAt(pathEnd - 1) === 47) {
        const next = pathEnd + 1 < len ? url.charCodeAt(pathEnd + 1) : 0;
        if (
          next === 0 || next === 47 || next === 63 || next === 35 ||
          (next === 46 && (pathEnd + 2 >= len || url.charCodeAt(pathEnd + 2) === 47 || url.charCodeAt(pathEnd + 2) === 63 || url.charCodeAt(pathEnd + 2) === 35))
        ) {
          return false; // '/.' or '/..' dot-segment -> fallback
        }
      }
      pathEnd++;
    }

    _fastUrl.schemeLen = schemeLen;
    _fastUrl.hostStart = schemeLen;
    _fastUrl.hostEnd = hostEnd;
    _fastUrl.authEnd = authEnd;
    _fastUrl.pathEnd = pathEnd;
    _fastUrl.hasUpper = hasUpper;
    _fastUrl.isDefaultPort = isDefaultPort;
    return true;
  }

  /**
   * Normalizes a URL by stripping query string, hash, and trailing slash.
   * Uses a zero-allocation ASCII fast-path for standard http(s) URLs.
   * @param {string} url
   * @returns {string}
   */
  function normalizeUrl(url) {
    if (typeof url !== 'string') return '';
    if (fastScanHttpUrl(url)) {
      const { authEnd, hostEnd, hasUpper, isDefaultPort } = _fastUrl;
      let pathEnd = _fastUrl.pathEnd;
      if (pathEnd > authEnd && url.charCodeAt(pathEnd - 1) === 47) {
        pathEnd--;
      }
      if (!hasUpper && !isDefaultPort) {
        return pathEnd === url.length ? url : url.slice(0, pathEnd);
      }
      const originEnd = isDefaultPort ? hostEnd : authEnd;
      const origin = hasUpper
        ? url.slice(0, originEnd).toLowerCase()
        : url.slice(0, originEnd);
      return pathEnd > authEnd ? origin + url.slice(authEnd, pathEnd) : origin;
    }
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
   * Uses a zero-allocation ASCII fast-path for standard http(s) URLs.
   * @param {string} url
   * @returns {string}
   */
  function extractHostname(url) {
    if (typeof url !== 'string' || !url) return '';
    if (fastScanHttpUrl(url)) {
      let start = _fastUrl.hostStart;
      const end = _fastUrl.hostEnd;
      // Strip leading 'www.' (case-insensitive) via 4 charCode checks (no RegExp)
      if (
        end - start > 4 &&
        (url.charCodeAt(start) | 32) === 119 &&
        (url.charCodeAt(start + 1) | 32) === 119 &&
        (url.charCodeAt(start + 2) | 32) === 119 &&
        url.charCodeAt(start + 3) === 46
      ) {
        start += 4;
      }
      const host = url.slice(start, end);
      return _fastUrl.hasUpper ? host.toLowerCase() : host;
    }
    try {
      const h = new URL(url).hostname.toLowerCase();
      return h.startsWith('www.') ? h.slice(4) : h;
    } catch {
      return '';
    }
  }

  const _textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  /**
   * Computes exact UTF-8 byte length of a string.
   * @param {string} str
   * @returns {number}
   */
  function utf8ByteLength(str) {
    if (typeof str !== 'string' || !str) return 0;
    if (_textEncoder) return _textEncoder.encode(str).length;
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  /**
   * Estimates chrome.storage.sync per-item byte usage (key + JSON value in UTF-8).
   * @param {string} key
   * @param {*} value
   * @returns {number}
   */
  function estimateSyncItemBytes(key, value) {
    if (typeof key !== 'string') return Infinity;
    try {
      const serialized = JSON.stringify(value);
      if (serialized === undefined) return Infinity;
      return utf8ByteLength(key) + utf8ByteLength(serialized);
    } catch {
      return Infinity;
    }
  }

  /**
   * Returns true if storing `value` under `key` fits within chrome.storage.sync QUOTA_BYTES_PER_ITEM.
   * @param {string} key
   * @param {*} value
   * @param {number} [quotaBytes=SYNC_ITEM_QUOTA_BYTES]
   * @returns {boolean}
   */
  function fitsSyncQuota(key, value, quotaBytes = SYNC_ITEM_QUOTA_BYTES) {
    return estimateSyncItemBytes(key, value) <= quotaBytes;
  }

  /**
   * Returns true if `host` is a canonical dotted-decimal IPv4 address (0-255 per octet).
   * @param {string} host
   * @returns {boolean}
   */
  function isValidIpv4(host) {
    const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!match) return false;
    for (let i = 1; i <= 4; i++) {
      const part = match[i];
      if (part.length > 1 && part.charCodeAt(0) === 48) return false;
      if (Number(part) > 255) return false;
    }
    return true;
  }

  /**
   * Returns true if the string is a valid domain, localhost, or IPv4 host
   * (with optional http/https prefix, www., path, and valid port 1-65535).
   * @param {string} d
   * @returns {boolean}
   */
  function isValidDomain(d) {
    if (typeof d !== 'string') return false;
    let clean = d
      .trim()
      .toLowerCase()
      .replace(/^(https?:\/\/)?(www\.)?/, '')
      .split('/')[0];
    if (!clean) return false;

    const portMatch = /:(\d+)$/.exec(clean);
    if (portMatch) {
      const port = Number(portMatch[1]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
      clean = clean.slice(0, portMatch.index);
    }

    if (!clean || clean.length > MAX_DOMAIN_LENGTH) return false;
    if (clean === 'localhost' || isValidIpv4(clean)) return true;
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

    if (typeof raw.theme === 'string' && SUPPORTED_THEMES.includes(raw.theme)) {
      clean.theme = raw.theme;
    }

    if (typeof raw.uiMode === 'string' && SUPPORTED_UI_MODES.includes(raw.uiMode)) {
      clean.uiMode = raw.uiMode;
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
   * Uses a single-instruction first-charCode fast-path so regular http(s) URLs
   * exit immediately without iterating all system prefixes.
   * @param {string|null|undefined} url
   * @returns {boolean}
   */
  function isSystemUrl(url) {
    if (!url) return true;
    const c0 = url.charCodeAt(0);
    // Fast path: 'h' (http://, https://) is never a system URL
    if (c0 === 104) return false;
    if (c0 === 99) return url.startsWith('chrome://') || url.startsWith('chrome-extension://');
    if (c0 === 97) return url.startsWith('about:');
    if (c0 === 101) return url.startsWith('edge://');
    if (c0 === 100) return url.startsWith('devtools://');
    if (c0 === 118) return url.startsWith('view-source:');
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
   * Inserts a normalized domain into a null-prototype reversed-label suffix trie
   * (e.g. 'docs.github.com' -> trie['com']['github']['docs'].$ = rawEntry).
   * @param {object} trie
   * @param {string} dom
   * @param {string} rawEntry
   */
  function insertDomainTrie(trie, dom, rawEntry) {
    let node = trie;
    let end = dom.length;
    while (end > 0) {
      const dot = dom.lastIndexOf('.', end - 1);
      const label = dot === -1 ? dom.slice(0, end) : dom.slice(dot + 1, end);
      let next = node[label];
      if (!next) {
        next = Object.create(null);
        node[label] = next;
      }
      node = next;
      if (dot === -1) break;
      end = dot;
    }
    if (node.$ === undefined) {
      node.$ = rawEntry;
    }
  }

  /**
   * Walks a hostname slice [hostStart, hostEnd) in `src` right-to-left by '.'
   * boundaries against a reversed-label suffix trie. Returns the most-specific
   * matching whitelist entry or null, exiting early on the first non-matching label.
   * @param {string} src
   * @param {number} hostStart
   * @param {number} hostEnd
   * @param {boolean} needsLower
   * @param {object} trie
   * @returns {string|null}
   */
  function matchHostRangeTrie(src, hostStart, hostEnd, needsLower, trie) {
    if (!trie || hostEnd <= hostStart) return null;
    // Strip leading 'www.' if present
    let start = hostStart;
    if (
      hostEnd - start > 4 &&
      (src.charCodeAt(start) | 32) === 119 &&
      (src.charCodeAt(start + 1) | 32) === 119 &&
      (src.charCodeAt(start + 2) | 32) === 119 &&
      src.charCodeAt(start + 3) === 46
    ) {
      start += 4;
    }

    let node = trie;
    let best = null;
    let end = hostEnd;

    while (end > start) {
      let dot = end - 1;
      while (dot >= start && src.charCodeAt(dot) !== 46) {
        dot--;
      }
      const labelStart = dot < start ? start : dot + 1;
      let label = src.slice(labelStart, end);
      if (needsLower) label = label.toLowerCase();
      const next = node[label];
      if (!next) break;
      node = next;
      if (node.$ !== undefined) best = node.$;
      if (dot < start) break;
      end = dot;
    }
    return best;
  }

  /**
   * Precompiles domain and URL whitelists into O(1) lookup structures
   * (reversed-label suffix trie + domain Map + origin-bucketed path table)
   * so repeated checks across hundreds of tabs avoid re-parsing entries.
   * @param {string[]} whitelist
   * @param {string[]} whitelistUrls
   * @returns {{ domains: Map<string, string>, domainTrie: object, urlsByOrigin: Map<string, Array<{ normalized: string, path: string, raw: string }>> }}
   */
  function compileWhitelist(whitelist, whitelistUrls) {
    const domains = new Map();
    const domainTrie = Object.create(null);
    if (Array.isArray(whitelist)) {
      for (let i = 0; i < whitelist.length; i++) {
        const entry = whitelist[i];
        if (typeof entry !== 'string') continue;
        let dom = entry.toLowerCase().trim();
        if (dom.startsWith('www.')) dom = dom.slice(4);
        if (dom && !domains.has(dom)) {
          domains.set(dom, entry);
          insertDomainTrie(domainTrie, dom, entry);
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
        let pathOnly = '';
        try {
          const parsed = new URL(trimmed);
          origin = parsed.origin;
          pathOnly = parsed.pathname.endsWith('/')
            ? parsed.pathname.slice(0, -1)
            : parsed.pathname;
          normalized = pathOnly ? `${origin}${pathOnly}` : origin;
        } catch {
          // Keep raw trimmed string under '' bucket for backwards compatibility
        }
        if (!normalized) continue;
        let bucket = urlsByOrigin.get(origin);
        if (!bucket) {
          bucket = [];
          urlsByOrigin.set(origin, bucket);
        }
        bucket.push({ normalized, path: pathOnly, raw: entry });
      }
    }

    return { domains, domainTrie, urlsByOrigin };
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

  function matchUrlPathBucket(url, authEnd, pathEnd, bucket) {
    let cleanEnd = pathEnd;
    if (cleanEnd > authEnd && url.charCodeAt(cleanEnd - 1) === 47) {
      cleanEnd--;
    }
    const tabPathLen = cleanEnd - authEnd;
    for (let i = 0; i < bucket.length; i++) {
      const { path: entryPath, raw } = bucket[i];
      const entryLen = entryPath.length;
      if (entryLen === 0) return raw;
      if (tabPathLen < entryLen) continue;
      if (tabPathLen === entryLen) {
        if (url.startsWith(entryPath, authEnd)) return raw;
      } else if (
        url.charCodeAt(authEnd + entryLen) === 47 &&
        url.startsWith(entryPath, authEnd)
      ) {
        return raw;
      }
    }
    return null;
  }

  function matchUrlCompiled(url, urlsByOrigin, parsedUrl) {
    if (!url || !urlsByOrigin || urlsByOrigin.size === 0) return null;
    if (!parsedUrl && fastScanHttpUrl(url)) {
      const { authEnd, hostEnd, pathEnd, hasUpper, isDefaultPort } = _fastUrl;
      const originEnd = isDefaultPort ? hostEnd : authEnd;
      const origin = hasUpper
        ? url.slice(0, originEnd).toLowerCase()
        : url.slice(0, originEnd);
      const bucket = urlsByOrigin.get(origin);
      if (!bucket) return null;
      return matchUrlPathBucket(url, authEnd, pathEnd, bucket);
    }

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
   * @param {string[]|{ domains: Map<string, string>, domainTrie?: object }} whitelist
   * @returns {string|null}
   */
  function findMatchingDomain(url, whitelist) {
    if (!url || !whitelist) return null;
    if (whitelist.domains instanceof Map) {
      if (whitelist.domains.size === 0) return null;
      if (whitelist.domainTrie && fastScanHttpUrl(url)) {
        return matchHostRangeTrie(
          url,
          _fastUrl.hostStart,
          _fastUrl.hostEnd,
          _fastUrl.hasUpper,
          whitelist.domainTrie
        );
      }
      const hostname = extractHostname(url);
      if (whitelist.domainTrie) {
        return matchHostRangeTrie(hostname, 0, hostname.length, false, whitelist.domainTrie);
      }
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
   * Checks a tab URL against compiled whitelist structures in a single fast scan
   * (zero `new URL()` allocations on standard http/https URLs).
   * Returns 'domain', 'url', or null.
   * @param {string} url
   * @param {{ domains: Map<string, string>, domainTrie?: object, urlsByOrigin: Map<string, Array> }} compiled
   * @returns {'domain'|'url'|null}
   */
  function matchCompiledWhitelist(url, compiled) {
    const hasDomains = compiled.domains.size > 0;
    const hasUrls = compiled.urlsByOrigin.size > 0;
    if (!hasDomains && !hasUrls) return null;

    if (fastScanHttpUrl(url)) {
      const { hostStart, hostEnd, authEnd, pathEnd, hasUpper, isDefaultPort } = _fastUrl;
      if (hasDomains) {
        const hit = compiled.domainTrie
          ? matchHostRangeTrie(url, hostStart, hostEnd, hasUpper, compiled.domainTrie)
          : matchHostnameCompiled(extractHostname(url), compiled.domains);
        if (hit !== null) return 'domain';
      }
      if (hasUrls) {
        const originEnd = isDefaultPort ? hostEnd : authEnd;
        const origin = hasUpper
          ? url.slice(0, originEnd).toLowerCase()
          : url.slice(0, originEnd);
        const bucket = compiled.urlsByOrigin.get(origin);
        if (bucket && matchUrlPathBucket(url, authEnd, pathEnd, bucket) !== null) {
          return 'url';
        }
      }
      return null;
    }

    let parsedUrl = null;
    try {
      parsedUrl = new URL(url.trim());
    } catch {
      parsedUrl = null;
    }

    if (hasDomains && parsedUrl) {
      let hostname = parsedUrl.hostname.toLowerCase();
      if (hostname.startsWith('www.')) hostname = hostname.slice(4);
      const hit = compiled.domainTrie
        ? matchHostRangeTrie(hostname, 0, hostname.length, false, compiled.domainTrie)
        : matchHostnameCompiled(hostname, compiled.domains);
      if (hit !== null) {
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
   * Updates a date-keyed suspension count map (`{ 'YYYY-MM-DD': count }`) and
   * prunes entries older than the most recent `maxDays` unique dates.
   * @param {Record<string, number>|null|undefined} prevHistory
   * @param {string} dateKey
   * @param {number} addedCount
   * @param {number} [maxDays=STATS_HISTORY_DAYS]
   * @returns {Record<string, number>}
   */
  function updateDailyHistory(prevHistory, dateKey, addedCount, maxDays = STATS_HISTORY_DAYS) {
    const next = Object.create(null);
    if (prevHistory && typeof prevHistory === 'object') {
      const keys = Object.keys(prevHistory);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
        const val = Number(prevHistory[k]);
        if (Number.isFinite(val) && val >= 0) {
          next[k] = Math.round(val);
        }
      }
    }

    if (typeof dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateKey) && addedCount > 0) {
      next[dateKey] = (next[dateKey] || 0) + Math.round(addedCount);
    }

    const sortedKeys = Object.keys(next).sort();
    const keepStart = Math.max(0, sortedKeys.length - maxDays);
    const trimmed = {};
    for (let i = keepStart; i < sortedKeys.length; i++) {
      const k = sortedKeys[i];
      trimmed[k] = next[k];
    }
    return trimmed;
  }

  /**
   * Builds a contiguous array of the last `days` calendar days (oldest → today)
   * combining `dailyHistory` with legacy `dailyStats` for today.
   * @param {Record<string, number>|null|undefined} history
   * @param {{ date?: string, count?: number }|null|undefined} dailyStats
   * @param {number} [days=STATS_HISTORY_DAYS]
   * @param {Date|number} [refDate=new Date()]
   * @returns {Array<{ dateKey: string, count: number, isToday: boolean }>}
   */
  function buildRecentDailySeries(history, dailyStats, days = STATS_HISTORY_DAYS, refDate = new Date()) {
    const base = refDate instanceof Date ? new Date(refDate.getTime()) : new Date(refDate);
    const safeHistory = history && typeof history === 'object' ? history : {};
    const series = [];
    for (let offset = days - 1; offset >= 0; offset--) {
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offset);
      const dateKey = getLocalDateKey(d);
      const fromHistory = Number(safeHistory[dateKey]);
      let count = Number.isFinite(fromHistory) && fromHistory > 0 ? Math.round(fromHistory) : 0;
      if (offset === 0 && dailyStats && dailyStats.date === dateKey) {
        const legacyToday = Number(dailyStats.count);
        if (Number.isFinite(legacyToday) && legacyToday > count) {
          count = Math.round(legacyToday);
        }
      }
      series.push({ dateKey, count, isToday: offset === 0 });
    }
    return series;
  }

  /**
   * Canonicalizes a tab URL for duplicate detection: keeps query strings intact
   * (so distinct pages like ?v=1 vs ?v=2 are not merged), strips only #hash
   * fragments, normalizes host casing/default port, and strips root trailing slash.
   * Returns '' for system URLs or invalid URLs.
   * @param {string} url
   * @returns {string}
   */
  function canonicalizeTabUrl(url) {
    if (typeof url !== 'string' || !url || isSystemUrl(url)) return '';
    try {
      const u = new URL(url.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      const path = u.pathname === '/' ? '' : u.pathname;
      return `${u.origin}${path}${u.search}`;
    } catch {
      return '';
    }
  }

  /**
   * Finds duplicate tabs sharing the same canonical URL (query-preserving, hash-insensitive).
   * Keeps the highest-priority tab per URL (active > pinned > loaded > lowest index)
   * and returns IDs of duplicate tabs safe to close.
   * @param {object[]} tabs
   * @returns {{ duplicateTabIds: number[], groups: Array<{ url: string, keepId: number, duplicateIds: number[] }> }}
   */
  function findDuplicateTabs(tabs) {
    if (!Array.isArray(tabs) || tabs.length < 2) {
      return { duplicateTabIds: [], groups: [] };
    }

    const byUrl = new Map();
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      if (!tab || !Number.isInteger(tab.id)) continue;
      const canonical = canonicalizeTabUrl(tab.url);
      if (!canonical) continue;
      let bucket = byUrl.get(canonical);
      if (!bucket) {
        bucket = [];
        byUrl.set(canonical, bucket);
      }
      bucket.push(tab);
    }

    const duplicateTabIds = [];
    const groups = [];
    const scoreTab = (t) =>
      (t.active ? 8 : 0) +
      (t.pinned ? 4 : 0) +
      (t.audible ? 2 : 0) +
      (!t.discarded ? 1 : 0);

    for (const [url, bucket] of byUrl.entries()) {
      if (bucket.length < 2) continue;
      let keep = bucket[0];
      let keepScore = scoreTab(keep);
      for (let i = 1; i < bucket.length; i++) {
        const cand = bucket[i];
        const candScore = scoreTab(cand);
        if (
          candScore > keepScore ||
          (candScore === keepScore && (cand.index ?? i) < (keep.index ?? 0))
        ) {
          keep = cand;
          keepScore = candScore;
        }
      }
      const dupIds = [];
      for (let i = 0; i < bucket.length; i++) {
        const t = bucket[i];
        if (t.id !== keep.id && !t.active && !t.pinned) {
          dupIds.push(t.id);
          duplicateTabIds.push(t.id);
        }
      }
      if (dupIds.length > 0) {
        groups.push({ url, keepId: keep.id, duplicateIds: dupIds });
      }
    }

    return { duplicateTabIds, groups };
  }

  /**
   * Parses a single or multi-entry domain string (separated by commas, semicolons,
   * whitespace, or newlines) into deduplicated valid normalized domains and invalid tokens.
   * @param {string} rawText
   * @returns {{ valid: string[], invalid: string[] }}
   */
  function parseBatchDomains(rawText) {
    if (typeof rawText !== 'string') return { valid: [], invalid: [] };
    const tokens = rawText.split(/[\r\n,;\s]+/).map((s) => s.trim()).filter(Boolean);
    const seen = new Set();
    const valid = [];
    const invalid = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (isValidDomain(token)) {
        const norm = normalizeDomain(token);
        if (norm && !seen.has(norm)) {
          seen.add(norm);
          valid.push(norm);
        }
      } else {
        invalid.push(token);
      }
    }
    return { valid, invalid };
  }

  /**
   * Parses a single or multi-entry URL string (separated by newlines, commas, or whitespace)
   * into deduplicated valid normalized URLs and invalid tokens.
   * @param {string} rawText
   * @returns {{ valid: string[], invalid: string[] }}
   */
  function parseBatchUrls(rawText) {
    if (typeof rawText !== 'string') return { valid: [], invalid: [] };
    const tokens = rawText.split(/[\r\n,;\s]+/).map((s) => s.trim()).filter(Boolean);
    const seen = new Set();
    const valid = [];
    const invalid = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (isValidUrl(token)) {
        const norm = normalizeUrl(token);
        if (norm && !seen.has(norm)) {
          seen.add(norm);
          valid.push(norm);
        }
      } else {
        invalid.push(token);
      }
    }
    return { valid, invalid };
  }

  /**
   * Creates a versioned, sanitized JSON-serializable settings backup object.
   * @param {object} settings
   * @param {string} [appVersion='']
   * @returns {{ schema: string, schemaVersion: number, appVersion: string, exportedAt: string, settings: object }}
   */
  function serializeSettingsBackup(settings, appVersion = '') {
    return {
      schema: 'ram-saver-backup',
      schemaVersion: 1,
      appVersion: typeof appVersion === 'string' ? appVersion : '',
      exportedAt: new Date().toISOString(),
      settings: sanitizeSettings(settings)
    };
  }

  /**
   * Parses and strictly validates an imported JSON settings backup.
   * Supports both wrapped backup envelopes (`{ schema: 'ram-saver-backup', settings }`)
   * and plain settings objects. Filters and deduplicates whitelists and enforces sync quotas.
   * @param {string|object} rawInput
   * @returns {{ ok: boolean, settings?: object, error?: string }}
   */
  function parseSettingsBackup(rawInput) {
    let parsed = rawInput;
    if (typeof rawInput === 'string') {
      try {
        parsed = JSON.parse(rawInput);
      } catch {
        return { ok: false, error: 'invalid_json' };
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'invalid_format' };
    }

    let sourceSettings = parsed;
    if (parsed.schema !== undefined || parsed.settings !== undefined) {
      if (
        (parsed.schema !== undefined && parsed.schema !== 'ram-saver-backup') ||
        !parsed.settings ||
        typeof parsed.settings !== 'object' ||
        Array.isArray(parsed.settings)
      ) {
        return { ok: false, error: 'invalid_format' };
      }
      sourceSettings = parsed.settings;
    }

    const knownKeys = Object.keys(DEFAULT_SETTINGS);
    const hasAtLeastOneKnownKey = knownKeys.some((k) =>
      Object.prototype.hasOwnProperty.call(sourceSettings, k)
    );
    if (!hasAtLeastOneKnownKey) {
      return { ok: false, error: 'invalid_format' };
    }

    const clean = sanitizeSettings(sourceSettings);

    // Normalize, validate, and deduplicate domain & URL whitelists
    const domainSeen = new Set();
    const validDomains = [];
    for (let i = 0; i < clean.whitelist.length; i++) {
      const entry = clean.whitelist[i];
      if (!isValidDomain(entry)) continue;
      const norm = normalizeDomain(entry);
      if (norm && !domainSeen.has(norm)) {
        domainSeen.add(norm);
        validDomains.push(norm);
      }
    }
    clean.whitelist = validDomains;

    const urlSeen = new Set();
    const validUrls = [];
    for (let i = 0; i < clean.whitelistUrls.length; i++) {
      const entry = clean.whitelistUrls[i];
      if (!isValidUrl(entry)) continue;
      const norm = normalizeUrl(entry);
      if (norm && !urlSeen.has(norm)) {
        urlSeen.add(norm);
        validUrls.push(norm);
      }
    }
    clean.whitelistUrls = validUrls;

    if (
      !fitsSyncQuota('whitelist', clean.whitelist) ||
      !fitsSyncQuota('whitelistUrls', clean.whitelistUrls)
    ) {
      return { ok: false, error: 'quota_exceeded' };
    }

    return { ok: true, settings: clean };
  }

  /**
   * Filters a list of tabs to those positioned strictly to the left or right
   * of `activeTabIndex` in the tab strip.
   * @param {Array<{ index?: number }>} tabs
   * @param {number} activeTabIndex
   * @param {'left'|'right'} direction
   * @returns {Array}
   */
  function filterDirectionalTabs(tabs, activeTabIndex, direction) {
    if (!Array.isArray(tabs) || !Number.isInteger(activeTabIndex)) return [];
    if (direction !== 'left' && direction !== 'right') return [];
    const result = [];
    for (let i = 0; i < tabs.length; i++) {
      const tab = tabs[i];
      if (!tab || !Number.isInteger(tab.index)) continue;
      if (direction === 'left' ? tab.index < activeTabIndex : tab.index > activeTabIndex) {
        result.push(tab);
      }
    }
    return result;
  }

  /**
   * Returns the snooze expiration timestamp (ms) matching `url`'s hostname or any
   * parent domain in `domainSnoozeData` (Map or plain session object with `snooze_domain_` keys),
   * or 0 if not currently snoozed.
   * @param {string|null|undefined} url
   * @param {Map<string, number>|Record<string, number>|null|undefined} domainSnoozeData
   * @param {number} nowMs
   * @returns {number}
   */
  function getDomainSnoozeUntil(url, domainSnoozeData, nowMs) {
    if (!url || !domainSnoozeData) return 0;
    const isMap = domainSnoozeData instanceof Map;
    if (isMap && domainSnoozeData.size === 0) return 0;

    const host = extractHostname(url);
    if (!host) return 0;

    let bestUntil = 0;
    let candidate = host;
    while (candidate) {
      const raw = isMap
        ? domainSnoozeData.get(candidate)
        : domainSnoozeData[`snooze_domain_${candidate}`];
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > nowMs && raw > bestUntil) {
        bestUntil = raw;
      }
      const dot = candidate.indexOf('.');
      if (dot === -1) break;
      candidate = candidate.slice(dot + 1);
    }
    return bestUntil;
  }

  /**
   * Returns the latest active snooze expiration timestamp (ms) for a tab
   * (considering both per-tab and per-domain snoozes), or 0 if not snoozed.
   * @param {{ id?: number, url?: string }|null|undefined} tab
   * @param {Map<number, number>|Record<string, number>|null|undefined} tabSnoozeData
   * @param {Map<string, number>|Record<string, number>|null|undefined} domainSnoozeData
   * @param {number} nowMs
   * @returns {number}
   */
  function getTabSnoozeUntil(tab, tabSnoozeData, domainSnoozeData, nowMs) {
    if (!tab) return 0;
    let tabUntil = 0;
    if (tabSnoozeData && tab.id !== undefined) {
      const isMap = tabSnoozeData instanceof Map;
      if (!isMap || tabSnoozeData.size > 0) {
        const raw = isMap
          ? tabSnoozeData.get(tab.id)
          : tabSnoozeData[`snooze_tab_${tab.id}`];
        if (typeof raw === 'number' && Number.isFinite(raw) && raw > nowMs) {
          tabUntil = raw;
        }
      }
    }
    const domainUntil = getDomainSnoozeUntil(tab.url, domainSnoozeData, nowMs);
    return tabUntil > domainUntil ? tabUntil : domainUntil;
  }

  /**
   * Returns true if a tab or its domain is currently snoozed.
   * @param {object} tab
   * @param {Map<number, number>|Record<string, number>|null|undefined} tabSnoozeData
   * @param {Map<string, number>|Record<string, number>|null|undefined} domainSnoozeData
   * @param {number} nowMs
   * @returns {boolean}
   */
  function isTabSnoozed(tab, tabSnoozeData, domainSnoozeData, nowMs) {
    return getTabSnoozeUntil(tab, tabSnoozeData, domainSnoozeData, nowMs) > nowMs;
  }

  /**
   * Returns the specific immunity reason for a tab, or null if not immune.
   * @param {object} tab
   * @param {object} settings
   * @param {boolean} [isExempt=false]
   * @param {{ domains: Map<string, string>, urlsByOrigin: Map<string, Array> }|null} [compiledWhitelist=null]
   * @param {number} [snoozedUntil=0]
   * @param {number} [nowMs=0]
   * @returns {'exempt'|'snoozed'|'pinned'|'audible'|'protected'|'grouped'|'system'|'domain'|'url'|null}
   */
  function getTabImmunityReason(
    tab,
    settings,
    isExempt = false,
    compiledWhitelist = null,
    snoozedUntil = 0,
    nowMs = 0
  ) {
    if (!tab) return 'system';
    if (isExempt) return 'exempt';
    if (typeof snoozedUntil === 'number' && snoozedUntil > nowMs) return 'snoozed';
    if (settings?.noSuspendPinned && tab.pinned) return 'pinned';
    if (settings?.noSuspendAudio && tab.audible) return 'audible';
    if (tab.autoDiscardable === false) return 'protected';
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
    if (!tab) return RES_INVALID_TAB;
    if (tab.active) return RES_ACTIVE;
    if (tab.discarded) return RES_ALREADY_DISCARDED;
    if (isExempt) return RES_TAB_EXEMPT;
    if (context && typeof context.snoozedUntil === 'number' && context.snoozedUntil > nowMs) {
      return RES_SNOOZED;
    }
    if (!forceAll && context && isPaused(context.pausedUntil, nowMs)) {
      return RES_PAUSED;
    }
    if (!forceAll && settings.noSuspendOffline && context?.isOffline) {
      return RES_OFFLINE;
    }
    if (!forceAll && settings.memoryThresholdEnabled && context?.memoryAboveThreshold === false) {
      return RES_MEMORY_BELOW_THRESHOLD;
    }
    if (settings.noSuspendPinned && tab.pinned) return RES_PINNED;
    if (settings.noSuspendAudio && tab.audible) return RES_AUDIBLE;
    if (tab.autoDiscardable === false) return RES_NOT_DISCARDABLE;
    if (settings.noSuspendForms && hasUnsavedForm) return RES_UNSAVED_FORM;
    if (settings.noSuspendMedia && context?.hasActiveMedia) {
      return RES_ACTIVE_MEDIA;
    }
    if (settings.noSuspendGrouped && isTabInGroup(tab)) {
      return RES_GROUPED;
    }
    if (!tab.url || tab.url === 'about:blank') return RES_NO_URL;
    if (isSystemUrl(tab.url)) return RES_SYSTEM_URL;

    if (compiledWhitelist) {
      const wlHit = matchCompiledWhitelist(tab.url, compiledWhitelist);
      if (wlHit === 'domain') return RES_DOMAIN_WHITELISTED;
      if (wlHit === 'url') return RES_URL_WHITELISTED;
    } else {
      if (isDomainWhitelisted(tab.url, settings.whitelist)) {
        return RES_DOMAIN_WHITELISTED;
      }
      if (isUrlWhitelisted(tab.url, settings.whitelistUrls)) {
        return RES_URL_WHITELISTED;
      }
    }

    if (!forceAll) {
      if (tab.status === 'loading') {
        return RES_LOADING;
      }
      const thresholdMs = getEffectiveThresholdMs(settings);
      if (nowMs - lastActiveMs < thresholdMs) {
        return RES_NOT_YET_INACTIVE;
      }
    }

    return RES_OK;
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
    const tabSnoozeMap = extra?.tabSnoozeMap || null;
    const domainSnoozeMap = extra?.domainSnoozeMap || null;

    let earliestDelayMs = maxDelayMs;
    const isActivityMap = activityData instanceof Map;
    const isExemptSet = exemptData instanceof Set;

    if (Array.isArray(tabs)) {
      for (let i = 0; i < tabs.length; i++) {
        const tab = tabs[i];
        if (!tab || tab.active || tab.discarded || tab.status === 'loading') continue;

        const isExempt = isExemptSet
          ? exemptData.has(tab.id)
          : Boolean(exemptData && exemptData[`exempt_tab_${tab.id}`]);
        if (isTabImmune(tab, settings, isExempt, compiledWhitelist)) continue;

        const snoozeUntil = (tabSnoozeMap || domainSnoozeMap)
          ? getTabSnoozeUntil(tab, tabSnoozeMap, domainSnoozeMap, nowMs)
          : 0;
        const dirtyUntil = dirtyFormMap ? dirtyFormMap.get(tab.id) : undefined;
        const mediaUntil = activeMediaMap ? activeMediaMap.get(tab.id) : undefined;
        const cooldownUntil = Math.max(
          snoozeUntil > nowMs ? snoozeUntil : 0,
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
    SYNC_ITEM_QUOTA_BYTES,
    MAX_SNOOZE_MINUTES,
    MAX_DATA_FAVICON_LENGTH,
    STATS_HISTORY_DAYS,
    OPTIONAL_HOST_ORIGINS,
    SUPPORTED_LANGUAGES,
    SUPPORTED_THEMES,
    SUPPORTED_UI_MODES,
    TIMER_PRESETS_MINUTES,
    SNOOZE_PRESETS_MINUTES,
    SYSTEM_URL_PREFIXES,
    DEFAULT_SETTINGS,
    normalizeUrl,
    normalizeDomain,
    extractHostname,
    estimateSyncItemBytes,
    fitsSyncQuota,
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
    updateDailyHistory,
    buildRecentDailySeries,
    canonicalizeTabUrl,
    findDuplicateTabs,
    filterDirectionalTabs,
    getDomainSnoozeUntil,
    getTabSnoozeUntil,
    isTabSnoozed,
    parseBatchDomains,
    parseBatchUrls,
    serializeSettingsBackup,
    parseSettingsBackup,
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
