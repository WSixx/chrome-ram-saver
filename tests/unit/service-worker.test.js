// =============================================================================
// tests/unit/service-worker.test.js
// Unit tests for background/service-worker.js using mocked Chrome MV3 APIs.
// =============================================================================

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const shared = require('../../utils/shared');

const SW_SOURCE = fs.readFileSync(
  path.resolve(__dirname, '../../background/service-worker.js'),
  'utf8'
);

function createStorageArea(initial = {}) {
  const store = { ...initial };
  return {
    _data: store,
    get: jest.fn(async (keys) => {
      if (keys === null || keys === undefined) return { ...store };
      if (typeof keys === 'string') return { [keys]: store[keys] };
      if (Array.isArray(keys)) {
        const res = {};
        for (const k of keys) {
          if (Object.prototype.hasOwnProperty.call(store, k)) res[k] = store[k];
        }
        return res;
      }
      const res = { ...keys };
      for (const k of Object.keys(keys)) {
        if (Object.prototype.hasOwnProperty.call(store, k)) res[k] = store[k];
      }
      return res;
    }),
    set: jest.fn(async (items) => {
      Object.assign(store, items);
    }),
    remove: jest.fn(async (keys) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) delete store[k];
    }),
  };
}

function createEvent() {
  const listeners = [];
  return {
    addListener: jest.fn((fn) => listeners.push(fn)),
    emit: (...args) => listeners.map((fn) => fn(...args)),
  };
}

function loadServiceWorker({
  sync = {},
  local = {},
  session = {},
  tabs = [],
  memInfo = { capacity: 16 * 1024 ** 3, availableCapacity: 4 * 1024 ** 3 },
  online = true,
  hostPermission = true,
  executeScriptResult = [{ result: { aborted: false, reason: null, faviconChanged: false } }],
} = {}) {
  const syncArea = createStorageArea({ ...shared.DEFAULT_SETTINGS, ...sync });
  const localArea = createStorageArea({ ...local });
  const sessionArea = createStorageArea({ ...session });

  const tabState = tabs.map((t) => ({ ...t }));
  const onAlarm = createEvent();
  const onMessage = createEvent();
  const onStorageChanged = createEvent();
  const onContextMenuClicked = createEvent();
  const onInstalled = createEvent();
  const onStartup = createEvent();
  const onActivated = createEvent();
  const onUpdated = createEvent();
  const onCreated = createEvent();
  const onRemoved = createEvent();
  const onReplaced = createEvent();
  const onWindowRemoved = createEvent();
  const onFocusChanged = createEvent();
  const onCommand = createEvent();
  const onPermissionsAdded = createEvent();
  const onPermissionsRemoved = createEvent();
  let hostPermissionGranted = Boolean(hostPermission);

  const chromeMock = {
    runtime: {
      id: 'test-id',
      getURL: jest.fn((p) => `chrome-extension://test-id/${p}`),
      onInstalled,
      onStartup,
      onMessage,
    },
    storage: {
      sync: syncArea,
      local: localArea,
      session: sessionArea,
      onChanged: onStorageChanged,
    },
    alarms: {
      create: jest.fn(async () => {}),
      clear: jest.fn(async () => true),
      onAlarm,
    },
    action: {
      setBadgeText: jest.fn(async () => {}),
      setBadgeBackgroundColor: jest.fn(async () => {}),
    },
    tabs: {
      query: jest.fn(async (q = {}) =>
        tabState.filter((t) => {
          if (q.discarded !== undefined && Boolean(t.discarded) !== q.discarded) return false;
          if (q.windowId !== undefined && t.windowId !== q.windowId) return false;
          if (q.groupId !== undefined && t.groupId !== q.groupId) return false;
          if (q.active !== undefined && Boolean(t.active) !== q.active) return false;
          return true;
        })
      ),
      get: jest.fn(async (id) => tabState.find((t) => t.id === id) || null),
      discard: jest.fn(async (id) => {
        const t = tabState.find((x) => x.id === id);
        if (t) t.discarded = true;
        return t;
      }),
      reload: jest.fn(async (id) => {
        const t = tabState.find((x) => x.id === id);
        if (t) t.discarded = false;
      }),
      update: jest.fn(async (id, props) => {
        const t = tabState.find((x) => x.id === id);
        if (t) Object.assign(t, props);
        return t;
      }),
      remove: jest.fn(async (ids) => {
        const list = Array.isArray(ids) ? ids : [ids];
        for (const id of list) {
          const idx = tabState.findIndex((t) => t.id === id);
          if (idx !== -1) tabState.splice(idx, 1);
        }
      }),
      onActivated,
      onUpdated,
      onCreated,
      onRemoved,
      onReplaced,
    },
    windows: {
      WINDOW_ID_NONE: -1,
      getAll: jest.fn(async () => [{ id: 1, state: 'normal' }]),
      onRemoved: onWindowRemoved,
      onFocusChanged,
    },
    scripting: {
      executeScript: jest.fn(async () => executeScriptResult),
    },
    permissions: {
      contains: jest.fn(async () => hostPermissionGranted),
      onAdded: onPermissionsAdded,
      onRemoved: onPermissionsRemoved,
    },
    system: {
      memory: {
        getInfo: jest.fn(async () => memInfo),
      },
    },
    contextMenus: {
      removeAll: jest.fn((cb) => cb && cb()),
      create: jest.fn(),
      onClicked: onContextMenuClicked,
    },
    sidePanel: {
      setPanelBehavior: jest.fn(async () => {}),
      setOptions: jest.fn(async () => {}),
      open: jest.fn(async () => {}),
    },
    commands: {
      onCommand,
    },
    i18n: {
      getUILanguage: jest.fn(() => 'en'),
      getMessage: jest.fn((k) => k),
    },
  };

  const sandbox = {
    chrome: chromeMock,
    importScripts: jest.fn(),
    fetch: jest.fn(async () => ({ json: async () => ({}) })),
    navigator: { onLine: online },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Map,
    Set,
    Promise,
    Array,
    Object,
    Number,
    String,
    Boolean,
    console,
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.RamSaverUtils = shared;

  vm.createContext(sandbox);
  vm.runInContext(SW_SOURCE, sandbox);

  function sendMessage(
    message,
    sender = { id: 'test-id', url: 'chrome-extension://test-id/popup/popup.html' }
  ) {
    return new Promise((resolve) => {
      let responded = false;
      const returnsAsync = onMessage.emit(message, sender, (resp) => {
        responded = true;
        resolve(resp);
      });
      if (!responded && !returnsAsync.some(Boolean)) {
        resolve(undefined);
      }
    });
  }

  return {
    chrome: chromeMock,
    syncArea,
    localArea,
    sessionArea,
    tabState,
    sendMessage,
    events: {
      onAlarm,
      onStartup,
      onCreated,
      onContextMenuClicked,
      onStorageChanged,
      onPermissionsAdded,
      onPermissionsRemoved,
      onCommand,
    },
    setHostPermission: (val) => {
      hostPermissionGranted = Boolean(val);
    },
  };
}

describe('background/service-worker.js', () => {
  test('blocks automatic suspension when navigator is offline and noSuspendOffline=true', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const sw = loadServiceWorker({
      sync: { noSuspendOffline: true, thresholdMinutes: 30 },
      session: { tab_2: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://idle.example.com' },
      ],
      online: false,
    });

    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalled();
  });

  test('blocks automatic suspension when system RAM usage is below configured threshold', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const GB = 1024 ** 3;
    const sw = loadServiceWorker({
      sync: { memoryThresholdEnabled: true, memoryThresholdPercent: 80, thresholdMinutes: 30 },
      session: { tab_2: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://idle.example.com' },
      ],
      memInfo: { capacity: 16 * GB, availableCapacity: 8 * GB }, // 50% used < 80%
    });

    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalled();
  });

  test('suspends tab when RAM threshold is met and records auto/daily/peak stats', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const GB = 1024 ** 3;
    const sw = loadServiceWorker({
      sync: { memoryThresholdEnabled: true, memoryThresholdPercent: 80, thresholdMinutes: 30 },
      session: { tab_2: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://idle.example.com' },
      ],
      memInfo: { capacity: 16 * GB, availableCapacity: 2 * GB }, // 88% used >= 80%
    });

    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(2);

    const stats = await sw.sendMessage({ action: 'getStats' });
    expect(stats.totalSuspended).toBe(1);
    expect(stats.autoSuspendedTotal).toBe(1);
    expect(stats.manualSuspendedTotal).toBe(0);
    expect(stats.suspendedToday).toBe(1);
    expect(stats.peakSuspendedTabs).toBe(1);
  });

  test('handles Snooze pauseAutoSuspend, badge indicator, and PAUSE_ALARM_NAME auto-resume', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const sw = loadServiceWorker({
      session: { tab_2: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://idle.example.com' },
      ],
    });

    const pauseResp = await sw.sendMessage({ action: 'pauseAutoSuspend', minutes: 60 });
    expect(pauseResp.ok).toBe(true);
    expect(pauseResp.pausedUntil).toBeGreaterThan(Date.now());
    expect(sw.chrome.alarms.create).toHaveBeenCalledWith(
      shared.PAUSE_ALARM_NAME,
      expect.objectContaining({ when: pauseResp.pausedUntil })
    );
    expect(sw.chrome.action.setBadgeText).toHaveBeenCalledWith({ text: '⏸' });

    // Alarm while paused should not discard tabs
    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalled();

    // Pause expiration alarm clears pausedUntil and resumes suspension
    await Promise.all(sw.events.onAlarm.emit({ name: shared.PAUSE_ALARM_NAME }));
    expect(sw.localArea._data.pausedUntil).toBe(0);
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(2);
  });

  test('skips tab when executeScript reports active media/PiP', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const sw = loadServiceWorker({
      sync: { noSuspendMedia: true, thresholdMinutes: 30 },
      session: { tab_2: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://meet.google.com/abc' },
      ],
      executeScriptResult: [{ result: { aborted: true, reason: 'media', faviconChanged: false } }],
    });

    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalled();
  });

  test('wakeWindowTabs reloads all discarded tabs in the target window', async () => {
    const sw = loadServiceWorker({
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://a.com' },
        { id: 2, windowId: 1, active: false, discarded: true, url: 'https://b.com' },
        { id: 3, windowId: 1, active: false, discarded: true, url: 'https://c.com' },
        { id: 4, windowId: 2, active: false, discarded: true, url: 'https://other-win.com' },
      ],
    });

    const resp = await sw.sendMessage({ action: 'wakeWindowTabs', windowId: 1 });
    expect(resp).toEqual({ woken: 2 });
    expect(sw.chrome.tabs.reload).toHaveBeenCalledWith(2);
    expect(sw.chrome.tabs.reload).toHaveBeenCalledWith(3);
    expect(sw.chrome.tabs.reload).not.toHaveBeenCalledWith(4);
  });

  test('whitelistCurrentDomain avoids case-insensitive and parent-domain duplicates', async () => {
    const sw = loadServiceWorker({
      sync: { whitelist: ['GitHub.COM'] },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://docs.github.com/en' },
      ],
    });

    await Promise.all(
      sw.events.onContextMenuClicked.emit(
        { menuItemId: 'whitelist-domain' },
        { id: 1, windowId: 1, url: 'https://docs.github.com/en' }
      )
    );
    // Parent domain GitHub.COM already covers docs.github.com -> should NOT duplicate
    expect(sw.syncArea.set).not.toHaveBeenCalled();

    // New uncovered domain should be normalized and added
    await Promise.all(
      sw.events.onContextMenuClicked.emit(
        { menuItemId: 'whitelist-domain' },
        { id: 2, windowId: 1, url: 'https://WWW.Example.ORG/page' }
      )
    );
    expect(sw.syncArea._data.whitelist).toEqual(['GitHub.COM', 'example.org']);
  });

  test('rejects IPC messages from untrusted senders (web tabs or foreign extensions)', async () => {
    const sw = loadServiceWorker({
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://idle.example.com' },
      ],
    });

    // Sender from a web tab (content script context)
    const fromTab = await sw.sendMessage(
      { action: 'suspendAll' },
      { id: 'test-id', tab: { id: 1 }, url: 'https://evil.example.com' }
    );
    expect(fromTab).toBeUndefined();
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalled();

    // Sender from a foreign extension ID
    const fromForeign = await sw.sendMessage(
      { action: 'pauseAutoSuspend', minutes: 60 },
      { id: 'foreign-ext-id', url: 'chrome-extension://foreign-ext-id/popup.html' }
    );
    expect(fromForeign).toBeUndefined();
    expect(sw.localArea.set).not.toHaveBeenCalled();
  });

  test('clamps extreme snooze minutes and rejects invalid tabId/windowId', async () => {
    const sw = loadServiceWorker();

    const pauseResp = await sw.sendMessage({ action: 'pauseAutoSuspend', minutes: Infinity });
    expect(pauseResp.ok).toBe(true);
    expect(Number.isFinite(pauseResp.pausedUntil)).toBe(true);
    expect(pauseResp.pausedUntil - Date.now()).toBeLessThanOrEqual(31 * 60 * 1000);

    const hugePause = await sw.sendMessage({ action: 'pauseAutoSuspend', minutes: 999999 });
    expect(hugePause.ok).toBe(true);
    expect(hugePause.pausedUntil - Date.now()).toBeLessThanOrEqual(shared.MAX_SNOOZE_MINUTES * 60 * 1000 + 1000);

    const badTab = await sw.sendMessage({ action: 'suspendTab', tabId: -1 });
    expect(badTab.ok).toBe(false);
    expect(sw.chrome.tabs.get).not.toHaveBeenCalled();

    const badWin = await sw.sendMessage({ action: 'wakeWindowTabs', windowId: 'bad' });
    expect(badWin.woken).toBe(0);
    expect(sw.chrome.tabs.reload).not.toHaveBeenCalled();
  });

  test('startup lazy-load discards eligible tabs directly without injecting scripts', async () => {
    const sw = loadServiceWorker({
      sync: { lazyLoadStartup: true, markSuspendedTitle: true },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://bg1.example.com' },
        { id: 3, windowId: 1, active: false, discarded: false, url: 'https://bg2.example.com' },
      ],
    });

    await Promise.all(sw.events.onStartup.emit());
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(2);
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(3);
    expect(sw.chrome.scripting.executeScript).not.toHaveBeenCalled();
  });

  test('syncs session exemption changes from storage.onChanged without extra session.get IPC', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const sw = loadServiceWorker({
      sync: { thresholdMinutes: 30 },
      session: { tab_2: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://idle.example.com' },
      ],
    });

    // Hydrate cache via initial pause/check or storage.onChanged exemption
    sw.events.onStorageChanged.emit({ exempt_tab_2: { newValue: true } }, 'session');
    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalled();

    // Removing exemption allows suspension on next alarm without another session.get
    const getsBefore = sw.sessionArea.get.mock.calls.length;
    sw.events.onStorageChanged.emit({ exempt_tab_2: { oldValue: true } }, 'session');
    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(2);
    expect(sw.sessionArea.get.mock.calls.length).toBe(getsBefore);
  });

  test('skips tabs with autoDiscardable=false or status=loading during automatic alarm', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const sw = loadServiceWorker({
      sync: { thresholdMinutes: 30 },
      session: { tab_2: oldTime, tab_3: oldTime, tab_4: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, autoDiscardable: false, url: 'https://devtools.example.com' },
        { id: 3, windowId: 1, active: false, discarded: false, status: 'loading', url: 'https://slow.example.com' },
        { id: 4, windowId: 1, active: false, discarded: false, status: 'complete', url: 'https://idle.example.com' },
      ],
    });

    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalledWith(2);
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalledWith(3);
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(4);
  });

  test('injected form detector avoids SPA false-positives without userActivation and detects selects & modern contenteditable when interacted', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const sw = loadServiceWorker({
      sync: { noSuspendForms: true, noSuspendMedia: false, markSuspendedTitle: false, thresholdMinutes: 30 },
      session: { tab_2: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://spa.example.com' },
      ],
    });

    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
    const { func } = sw.chrome.scripting.executeScript.mock.calls[0][0];

    function runInPageContext({ hasBeenActive, forms = [], inputs = [], editables = [] }) {
      const pageCtx = {
        navigator: { userActivation: { hasBeenActive } },
        document: {
          title: 'Page',
          head: null,
          forms,
          pictureInPictureElement: null,
          querySelectorAll: (selector) => {
            if (selector.includes('contenteditable')) return editables;
            if (selector.includes('input:')) return inputs;
            return [];
          },
        },
      };
      vm.createContext(pageCtx);
      const compiled = vm.runInContext(`(${func.toString()})`, pageCtx);
      return compiled(true, false, false, true, '', '');
    }

    // Without userActivation, pre-populated SPA input & contenteditable should NOT abort suspension
    const unactivatedRes = runInPageContext({
      hasBeenActive: false,
      inputs: [{ tagName: 'INPUT', type: 'text', value: 'prefilled', defaultValue: '', form: null }],
      editables: [{
        textContent: 'Preloaded doc text',
        innerText: 'Preloaded doc text',
        getAttribute: () => null,
        closest: () => null,
      }],
    });
    expect(unactivatedRes).toEqual({ aborted: false, reason: null, faviconChanged: false });

    // With userActivation, modified <select> aborts suspension
    const dirtySelectRes = runInPageContext({
      hasBeenActive: true,
      forms: [{
        elements: [{
          tagName: 'SELECT',
          disabled: false,
          readOnly: false,
          options: [
            { selected: false, defaultSelected: true },
            { selected: true, defaultSelected: false },
          ],
        }],
      }],
    });
    expect(dirtySelectRes).toEqual({ aborted: true, reason: 'form', faviconChanged: false });

    // With userActivation, aria-readonly contenteditable is ignored while writable contenteditable aborts
    const readonlyRes = runInPageContext({
      hasBeenActive: true,
      editables: [{
        textContent: 'Readonly block',
        innerText: 'Readonly block',
        getAttribute: (name) => (name === 'aria-readonly' ? 'true' : null),
        closest: () => null,
      }],
    });
    expect(readonlyRes).toEqual({ aborted: false, reason: null, faviconChanged: false });

    const editableRes = runInPageContext({
      hasBeenActive: true,
      editables: [{
        textContent: 'Draft reply',
        innerText: 'Draft reply',
        getAttribute: () => null,
        closest: () => null,
      }],
    });
    expect(editableRes).toEqual({ aborted: true, reason: 'form', faviconChanged: false });
  });

  test('handles suspendWindowTabs, suspendGroupTabs, wakeGroupTabs, closeDuplicateTabs, and dailyHistory', async () => {
    const sw = loadServiceWorker({
      sync: { noSuspendGrouped: true },
      tabs: [
        { id: 1, windowId: 1, index: 0, active: true, discarded: false, groupId: -1, url: 'https://a.com' },
        { id: 2, windowId: 1, index: 1, active: false, discarded: false, groupId: -1, url: 'https://a.com#dup' },
        { id: 3, windowId: 1, index: 2, active: false, discarded: false, groupId: 7, url: 'https://g1.com' },
        { id: 4, windowId: 1, index: 3, active: false, discarded: false, groupId: 7, url: 'https://g2.com' },
        { id: 5, windowId: 2, index: 0, active: false, discarded: false, groupId: -1, url: 'https://other-win.com' },
      ],
    });

    // Close duplicates in window 1 closes tab 2 (keeps active tab 1)
    const dupResp = await sw.sendMessage({ action: 'closeDuplicateTabs', windowId: 1 });
    expect(dupResp).toEqual({ closed: 1 });
    expect(sw.chrome.tabs.remove).toHaveBeenCalledWith([2]);

    // Explicit suspendGroupTabs suspends group 7 even though noSuspendGrouped=true
    const suspGroup = await sw.sendMessage({ action: 'suspendGroupTabs', groupId: 7 });
    expect(suspGroup).toEqual({ suspended: 2 });
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(3);
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(4);
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalledWith(5);

    // dailyHistory recorded the 2 suspensions for today
    const stats = await sw.sendMessage({ action: 'getStats' });
    const today = shared.getLocalDateKey();
    expect(stats.dailyHistory[today]).toBe(2);

    // wakeGroupTabs reloads group 7 tabs
    const wakeGroup = await sw.sendMessage({ action: 'wakeGroupTabs', groupId: 7 });
    expect(wakeGroup).toEqual({ woken: 2 });
    expect(sw.chrome.tabs.reload).toHaveBeenCalledWith(3);
    expect(sw.chrome.tabs.reload).toHaveBeenCalledWith(4);

    // suspendWindowTabs targets only window 2
    const suspWin = await sw.sendMessage({ action: 'suspendWindowTabs', windowId: 2 });
    expect(suspWin).toEqual({ suspended: 1 });
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(5);
  });

  test('skips executeScript and still discards tabs when optional host permission is not granted', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const sw = loadServiceWorker({
      sync: { noSuspendForms: true, noSuspendMedia: true, markSuspendedTitle: true, thresholdMinutes: 30 },
      session: { tab_2: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://idle.example.com' },
      ],
      hostPermission: false,
    });

    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(2);
  });

  test('refreshes cached optional host permission on chrome.permissions.onAdded and onRemoved', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const sw = loadServiceWorker({
      sync: { noSuspendForms: true, markSuspendedTitle: true, thresholdMinutes: 30 },
      session: { tab_2: oldTime, tab_3: oldTime },
      tabs: [
        { id: 1, windowId: 1, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, active: false, discarded: false, url: 'https://first.example.com' },
        { id: 3, windowId: 1, active: false, discarded: false, url: 'https://second.example.com' },
      ],
      hostPermission: false,
    });

    // Without permission: skips executeScript
    await sw.sendMessage({ action: 'suspendTab', tabId: 2 });
    expect(sw.chrome.scripting.executeScript).not.toHaveBeenCalled();
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(2);

    // Grant permission dynamically and emit onAdded
    sw.setHostPermission(true);
    sw.events.onPermissionsAdded.emit({ origins: ['<all_urls>'] });
    await Promise.resolve();

    await sw.sendMessage({ action: 'suspendTab', tabId: 3 });
    expect(sw.chrome.scripting.executeScript).toHaveBeenCalledTimes(1);
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(3);

    // Revoke permission dynamically and emit onRemoved
    sw.setHostPermission(false);
    sw.events.onPermissionsRemoved.emit({ origins: ['<all_urls>'] });
    await Promise.resolve();
    expect(sw.chrome.permissions.contains).toHaveBeenCalledTimes(3);
  });

  test('syncs Chrome Side Panel behavior on startup, uiMode changes, and context menu click', async () => {
    const sw = loadServiceWorker({
      sync: { uiMode: 'sidepanel', lazyLoadStartup: false },
      tabs: [
        { id: 1, windowId: 42, active: true, discarded: false, url: 'https://example.com' },
      ],
    });

    await Promise.all(sw.events.onStartup.emit());
    expect(sw.chrome.sidePanel.setPanelBehavior).toHaveBeenCalledWith({
      openPanelOnActionClick: true,
    });
    expect(sw.chrome.sidePanel.setOptions).toHaveBeenCalledWith({
      path: 'popup/popup.html?mode=sidepanel',
      enabled: true,
    });

    // Switch back to popup mode via storage.onChanged
    sw.syncArea._data.uiMode = 'popup';
    sw.events.onStorageChanged.emit({ uiMode: { newValue: 'popup' } }, 'sync');
    await Promise.resolve();
    expect(sw.chrome.sidePanel.setPanelBehavior).toHaveBeenCalledWith({
      openPanelOnActionClick: false,
    });

    // Context menu open-side-panel opens side panel for the clicked tab's window
    await Promise.all(
      sw.events.onContextMenuClicked.emit(
        { menuItemId: 'open-side-panel' },
        { id: 1, windowId: 42, url: 'https://example.com' }
      )
    );
    expect(sw.chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 42 });
  });

  test('suspends tabs strictly to the left or right via messages, context menus, and keyboard shortcuts', async () => {
    const sw = loadServiceWorker({
      tabs: [
        { id: 1, windowId: 1, index: 0, active: false, discarded: false, url: 'https://left-1.example.com' },
        { id: 2, windowId: 1, index: 1, active: false, discarded: false, url: 'https://left-2.example.com' },
        { id: 3, windowId: 1, index: 2, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 4, windowId: 1, index: 3, active: false, discarded: false, url: 'https://right-1.example.com' },
        { id: 5, windowId: 1, index: 4, active: false, discarded: false, url: 'https://right-2.example.com' },
      ],
    });

    const leftResp = await sw.sendMessage({ action: 'suspendLeftTabs', windowId: 1 });
    expect(leftResp).toEqual({ suspended: 2 });
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(1);
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(2);
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalledWith(3);
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalledWith(4);

    // Keyboard shortcut suspend-right-tabs discards tabs 4 and 5
    await Promise.all(sw.events.onCommand.emit('suspend-right-tabs'));
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(4);
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(5);
  });

  test('protects snoozed tabs and domains until snooze is cleared or expires', async () => {
    const oldTime = Date.now() - 60 * 60 * 1000;
    const sw = loadServiceWorker({
      sync: { thresholdMinutes: 30 },
      session: { tab_2: oldTime, tab_3: oldTime, tab_4: oldTime },
      tabs: [
        { id: 1, windowId: 1, index: 0, active: true, discarded: false, url: 'https://active.example.com' },
        { id: 2, windowId: 1, index: 1, active: false, discarded: false, url: 'https://tab-snoozed.example.com' },
        { id: 3, windowId: 1, index: 2, active: false, discarded: false, url: 'https://docs.github.com/en' },
        { id: 4, windowId: 1, index: 3, active: false, discarded: false, url: 'https://normal.example.com' },
      ],
    });

    const tabRes = await sw.sendMessage({ action: 'snoozeTab', tabId: 2, minutes: 60 });
    expect(tabRes.ok).toBe(true);
    expect(tabRes.expiresAt).toBeGreaterThan(Date.now());

    const domRes = await sw.sendMessage({ action: 'snoozeDomain', domain: 'github.com', minutes: 60 });
    expect(domRes.ok).toBe(true);
    expect(domRes.domain).toBe('github.com');

    // Alarm suspends only tab 4; tabs 2 (tab-snoozed) and 3 (domain-snoozed) remain protected
    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(4);
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalledWith(2);
    expect(sw.chrome.tabs.discard).not.toHaveBeenCalledWith(3);

    // Clearing snoozes makes tabs 2 and 3 eligible again
    await sw.sendMessage({ action: 'clearTabSnooze', tabId: 2 });
    await sw.sendMessage({ action: 'clearDomainSnooze', domain: 'github.com' });
    await Promise.all(sw.events.onAlarm.emit({ name: shared.ALARM_NAME }));
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(2);
    expect(sw.chrome.tabs.discard).toHaveBeenCalledWith(3);
  });
});
