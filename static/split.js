(() => {
  'use strict';

  // This document lives only in the selected popup. On a subsequent Forward
  // visit, the workspace has consumed the request and the button stays usable.
  const restore = document.getElementById('split-return');
  if (location.protocol === 'blob:' && restore) {
    restore.addEventListener('click', () => history.back());
    window.opener?.parent.postMessage('rossi-split-back-ready', location.origin);
    return;
  }

  const root = document.getElementById('split-view');
  if (!root) return;
  const byId = id => document.getElementById(id);
  const store = window.RossiWorkLinks;
  const storageKey = 'rossi-tools-split-v1';
  const defaultPhases = ['sandbox', 'cbt', '운영'];
  const previousProductionName = '\uB9AC\uAE00';
  const maxPanes = 6;
  const equalThirds = [33.33, 66.67];
  const tabs = byId('phase-tabs');
  const boards = byId('split-boards');
  const sources = new Map();
  const address = byId('direct-url');
  const addressError = byId('direct-url-error');
  const search = byId('source-search');
  const filter = byId('source-filter');
  const sidebar = byId('split-sources');
  const narrow = matchMedia('(max-width: 840px)');
  const listWidth = 680;
  const mobile = matchMedia('(max-width: ' + listWidth + 'px)');
  const finePointer = matchMedia('(any-pointer: fine)');
  // A narrow desktop window still has independent popups, even in the list layout.
  const canGroupWindows = () => innerWidth > listWidth || finePointer.matches;
  const jumps = root.querySelectorAll('.pane-jumps button');
  const dialog = byId('phase-dialog');
  const backDialog = byId('back-dialog');
  const nameField = byId('phase-name');
  const positionField = byId('phase-position');
  const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
  const ratio = n => Number.isFinite(n) ? clamp(n, 20, 80) : 50;
  const roundPercent = n => Math.round(n * 100) / 100;
  const cleanName = name => typeof name === 'string' ? store.cleanName(name, 30) : '';
  const isDirect = slot => slot?.type === 'url';
  let selected = 0;
  let zoom = null;
  let board;
  let drag = null;
  let savedLayout = null;
  let storageReadFailed = false;

  // Registered sites and tools are always referenced by their existing IDs.
  for (const button of byId('tool-list').children) {
    const key = button.dataset.source;
    sources.set(key, { key, tool: true, name: button.querySelector('.source-name').textContent, url: button.dataset.path });
  }

  function filterList() {
    const term = search.value.trim().toLocaleLowerCase();
    for (const kind of ['site', 'tool']) {
      let count = 0;
      for (const button of byId(kind + '-list').children) {
        const item = sources.get(button.dataset.source);
        const matches = (item.name + ' ' + (item.host || '')).toLocaleLowerCase().includes(term);
        button.hidden = !matches || (!item.tool && filter.value && item.filterId !== filter.value);
        if (!button.hidden) count++;
      }
      byId(kind + '-empty').hidden = count !== 0;
    }
  }

  function readLinks() {
    const { links, filters, unavailable } = store.readState();
    if (unavailable) {
      // An interrupted read is not an instruction to remove links from saved panes.
      storageReadFailed = true;
      filter.hidden = true;
      byId('site-empty').hidden = false;
      byId('site-empty').textContent = '저장된 업무 링크를 읽지 못했습니다. 새로고침해 주세요.';
      return false;
    }
    const previous = filter.value;
    filter.replaceChildren(new Option('모든 필터', ''));
    for (const entry of filters) filter.add(new Option(entry.name, entry.id));
    if (filters.some(entry => entry.id === previous)) filter.value = previous;
    filter.hidden = filters.length === 0;
    for (const [key, item] of sources) if (!item.tool && !isDirect(key)) sources.delete(key);
    const list = byId('site-list');
    list.replaceChildren();
    for (const link of links.sort((a, b) => Number(b.favorite) - Number(a.favorite))) {
      const url = new URL(link.url);
      const key = 'link:' + link.id;
      if (sources.has(key) || url.username || url.password) continue;
      const canEmbed = store.canEmbed(url);
      sources.set(key, { key, id: link.id, name: link.name, host: url.host, url: link.url,
        filterId: link.filterId, canEmbed, openInSplit: canEmbed && link.openInSplit });
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.source = key;
      button.draggable = true;
      button.title = link.name + ' · ' + url.host;
      const name = document.createElement('span');
      name.className = 'source-name';
      name.textContent = (link.favorite ? '★ ' : '') + link.name;
      const host = document.createElement('small');
      host.textContent = url.host;
      button.append(name, host);
      list.append(button);
    }
    byId('site-empty').textContent = list.children.length ? '해당하는 사이트가 없습니다.' : '링크 관리에서 업무 사이트를 등록하세요.';
    filterList();
    return true;
  }
  readLinks();

  function parseAddress(value) {
    if (typeof value !== 'string' || !/^https?:\/\/[^\s/\\]/i.test(value.trim())) return null;
    const url = store.normaliseUrl(value);
    return url && !url.username && !url.password ? url : null;
  }

  // A pasted URL belongs to a single slot. Use the slot object as its key
  // so two panes can open the same address and still be edited independently.
  function setAddress(url, inline = false, slot = { type: 'url' }) {
    const canEmbed = store.canEmbed(url);
    slot.url = url.href;
    slot.openInSplit = inline === true && canEmbed;
    sources.set(slot, { key: slot, name: url.host, host: url.host, url: slot.url,
      canEmbed, openInSplit: slot.openInSplit });
    return slot;
  }

  function readSlot(slot) {
    if (!isDirect(slot)) return sources.has(slot) ? slot : null;
    const url = parseAddress(slot.url);
    return url ? setAddress(url, slot.openInSplit) : null;
  }

  // Saved slots contain registry IDs, not window identities. A second use
  // of a link on the same board needs its own opener, history and draft.
  // Keep the usual shared key for a single occurrence across phase tabs.
  const windowKeys = new WeakMap();
  function setSlot(tab, index, key) {
    const old = tab.slots[index];
    if (old === key) return;
    const keys = windowKeys.get(tab);
    if (isDirect(old) || keys[index]?.linkKey) forgetWindow(keys[index]);
    if (isDirect(old)) sources.delete(old);
    tab.slots[index] = key;
    keys[index] = typeof key === 'string' && key.startsWith('link:') && keys.includes(key)
      ? { linkKey: key } : key;
  }
  function paneWindowKey(pane) {
    return windowKeys.get(current())[Number(pane.dataset.slot)];
  }

  // Two tracks use x or y. Three tracks use two cumulative percentages,
  // with at least 20% of the available space between adjacent boundaries.
  function readGeometry(data = {}) {
    const [a, b] = Array.isArray(data.cuts) ? data.cuts : [];
    const valid = Number.isFinite(a) && Number.isFinite(b) && a >= 20 && b <= 80 && roundPercent(b - a) >= 20;
    return { stacked: data.stacked === true, x: ratio(data.x), y: ratio(data.y),
      cuts: valid ? [a, b] : [...equalThirds] };
  }

  function makeTab(data) {
    const count = Number.isInteger(data.count) && data.count >= 1 && data.count <= maxPanes ? data.count : 2;
    // A single pane has no dividers. Keep all multi-pane layouts while it is active.
    const layouts = {};
    for (let n = 2; n <= maxPanes; n++) {
      if (n !== count && data.layouts?.[n]) layouts[n] = readGeometry(data.layouts[n]);
    }
    const tab = {
      name: cleanName(data.name),
      filterId: Array.from(filter.options).some(option => option.value === data.filterId) ? data.filterId : '',
      count, ...readGeometry(count === 1 ? undefined : data), layouts,
      slots: Array(maxPanes).fill(null),
    };
    windowKeys.set(tab, []);
    for (let i = 0; i < maxPanes; i++) setSlot(tab, i, readSlot(data.slots?.[i]));
    return tab;
  }

  function availableTabName(entries, name) {
    let candidate = name;
    let n = 2;
    while (entries.some(tab => tab.name === candidate)) candidate = name + ' ' + n++;
    return candidate;
  }

  function load() {
    try {
      savedLayout = localStorage.getItem(storageKey);
      const saved = JSON.parse(savedLayout);
      if (Array.isArray(saved?.tabs) && saved.tabs.length && saved.tabs.every(tab => tab && cleanName(tab.name))) {
        const active = Number.isInteger(saved.active) ? clamp(saved.active, 0, saved.tabs.length - 1) : 0;
        const restored = saved.tabs.map(makeTab);
        // Older layouts have no phase IDs. Match the retired default exactly
        // and only once, so a later manual rename or deletion stays in effect.
        if (saved.phaseNamesVersion == null) {
          const previous = restored.find(tab => tab.name === previousProductionName);
          if (previous) previous.name = availableTabName(restored, defaultPhases[2]);
        }
        return { active, tabs: restored, showSources: saved.showSources !== false };
      }
    } catch { /* A new layout also works in memory. */ }
    // Only seed new workspaces. Saved names, filters and deletions take precedence.
    const initial = defaultPhases.map(name => {
      const matching = Array.from(filter.options).find(option => option.text.toLowerCase() === name);
      return makeTab({ name, filterId: matching?.value });
    });
    return { active: 0, tabs: initial, showSources: true };
  }
  const state = load();
  const current = () => state.tabs[state.active];
  const visible = () => current().slots.slice(0, current().count);

  // A second browser window can start from a dashboard shortcut. Don't let an
  // older copy of the layout silently undo its changes or revive deleted tabs.
  function save(overwrite = false) {
    const status = byId('save-status');
    const replace = byId('save-this-window');
    replace.hidden = true;
    if (storageReadFailed) {
      status.textContent = '저장 공간을 읽지 못해 자동 저장을 멈췄습니다. 새로고침해 주세요.';
      status.classList.add('error');
      return;
    }
    try {
      const latest = localStorage.getItem(storageKey);
      // Keep window-only layouts safe if a previous version reads them.
      const windowOnly = [...new Set(state.tabs.flatMap(tab => tab.slots).filter(key => {
        const item = sources.get(key);
        return typeof key === 'string' && item?.canEmbed && !item.openInSplit;
      }))];
      const value = JSON.stringify({ ...state, phaseNamesVersion: 2, windowOnly });
      if (!overwrite && latest !== savedLayout && latest !== value) {
        status.textContent = '다른 창에서 설정이 변경되어 자동 저장을 멈췄습니다.';
        status.classList.add('error');
        replace.hidden = false;
        return;
      }
      if (latest !== value) localStorage.setItem(storageKey, value);
      savedLayout = value;
      // Swapping two identical direct URLs can still move the one live window.
      rememberOpenWindows();
      status.textContent = '이 브라우저에 배치 저장됨';
      status.classList.remove('error');
    } catch {
      status.textContent = '저장 공간을 사용할 수 없어 변경 내용이 유지되지 않습니다.';
      status.classList.add('error');
    }
  }
  byId('save-this-window').addEventListener('click', () => {
    if (confirm('다른 창에서 저장한 탭과 분할 설정을 이 창의 설정으로 덮어쓸까요?')) save(true);
  });

  function clearAddressError() {
    address.removeAttribute('aria-invalid');
    addressError.textContent = '';
  }

  function resetAddress(value = '') {
    if (!address) return;
    address.value = value;
    clearAddressError();
  }

  function toggleSources(open, focus = true) {
    root.classList.toggle('show-sources', open);
    byId('toggle-sources').setAttribute('aria-expanded', String(open));
    boards.inert = open && narrow.matches;
    // The narrow-screen drawer is temporary. Preserve the desktop preference.
    if (!narrow.matches && open !== state.showSources) {
      state.showSources = open;
      save();
      checkWindows();
    }
    if (!open) resetAddress();
    if (open && focus) {
      const slot = current().slots[selected];
      resetAddress(isDirect(slot) ? slot.url : '');
      sidebar.scrollTop = 0;
      (address || search).focus({ preventScroll: true });
      address?.select();
    }
  }

  // Position new windows after the entire board has been laid out.
  function windowFeatures(pane) {
    const bounds = pane.querySelector('.pane-body').getBoundingClientRect();
    const edge = Math.max(0, (window.outerWidth - innerWidth) / 2);
    const left = Math.round(screenX + edge + bounds.left);
    // Some window managers put the native title bar above the requested
    // top coordinate. Keep it off the pane controls, including Back.
    const titleBar = 32;
    const top = Math.round(screenY + Math.max(0, outerHeight - innerHeight - edge) + bounds.top) + titleBar;
    const width = Math.round(bounds.width);
    // Leave room for browser controls even on a laptop with three rows.
    const height = Math.max(100, Math.round(bounds.height) - titleBar - 42);
    return ['popup', 'left=' + left, 'top=' + top, 'width=' + width, 'height=' + height].join(',');
  }

  // Chrome won't reliably raise a detached cross-origin window. Give each
  // HTTPS site a scriptless, empty opener, never the workspace itself.
  // Only the standalone window navigates to the site.
  const siteWindows = new Map();
  const scriptUrl = document.currentScript.src;
  let backDocument;

  // A new Chrome tab cannot rediscover a cross-origin popup by window.name.
  // Keep the last known open slots separately from the saved layout. These
  // hints can suppress an automatic launch, never supply a URL to open.
  const previousWindows = new Map();
  const windowStorageKey = 'rossi-tools-split-open-windows-v1';
  const windowHintLifetime = 12 * 60 * 60 * 1000;
  function readOpenWindows() {
    if (!savedLayout) return;
    try {
      const rows = JSON.parse(localStorage.getItem(windowStorageKey));
      if (!Array.isArray(rows)) return;
      const now = Date.now();
      for (const row of rows) {
        if (!row || !Number.isInteger(row.tab) || !Number.isInteger(row.slot) ||
            !Number.isFinite(row.until) || row.until <= now || row.until > now + windowHintLifetime) continue;
        const tab = state.tabs[row.tab];
        const item = sources.get(tab?.slots[row.slot]);
        if (!item || item.tool || item.openInSplit || (item.id ?? null) !== row.link) continue;
        previousWindows.set(windowKeys.get(tab)[row.slot], { url: item.url, until: row.until });
      }
    } catch { /* The layout and live windows still work without recovery storage. */ }
  }
  function rememberOpenWindows() {
    if (!savedLayout || storageReadFailed) return;
    try {
      // A stale tab must not assign its old windows to another tab's slots.
      if (localStorage.getItem(storageKey) !== savedLayout) return;
      const now = Date.now();
      const rows = [];
      state.tabs.forEach((phase, tab) => phase.slots.forEach((source, slot) => {
        const item = sources.get(source);
        if (!item || item.tool || item.openInSplit) return;
        const key = windowKeys.get(phase)[slot];
        const entry = siteWindows.get(key);
        const previous = previousWindows.get(key);
        // Only a live handle can renew a hint. Reopening the workspace cannot.
        let until = previous?.url === item.url ? previous.until : 0;
        if (entry?.url === item.url && !entry.popup.closed) until = now + windowHintLifetime;
        if (until > now) rows.push({ tab, slot, link: item.id ?? null, until });
      }));
      if (rows.length) localStorage.setItem(windowStorageKey, JSON.stringify(rows));
      else localStorage.removeItem(windowStorageKey);
    } catch { /* Storage can be blocked, including on the way out. */ }
  }
  readOpenWindows();
  window.addEventListener('pagehide', rememberOpenWindows);

  // Only the browser can interrupt a tab close. Cancelling must leave the
  // live window handles, frames and drafts untouched.
  function warnBeforeLeaving(event) {
    if (!dialog.open && !address?.value.trim() && !state.tabs.some(tab => tab.slots.some(Boolean))) return;
    event.preventDefault();
    event.returnValue = true;
  }
  window.addEventListener('beforeunload', warnBeforeLeaving);
  root.querySelector('.logout-form').addEventListener('submit', () => {
    window.removeEventListener('beforeunload', warnBeforeLeaving);
  });

  function forgetWindow(key) {
    previousWindows.delete(key);
    siteWindows.get(key)?.owner?.remove();
    siteWindows.delete(key);
  }

  function createWindowOwner() {
    const owner = document.createElement('iframe');
    owner.hidden = true;
    owner.tabIndex = -1;
    owner.title = '별도 창 관리';
    owner.referrerPolicy = 'no-referrer';
    owner.sandbox = 'allow-same-origin allow-popups allow-popups-to-escape-sandbox';
    document.body.append(owner);
    return owner;
  }

  // An iframe added during the click doesn't receive the user's activation.
  let nextOwner = createWindowOwner();
  let lastWindowRequest = -Infinity;
  function launchSite(pane, item) {
    const features = windowFeatures(pane);
    if (!item.canEmbed || !crypto.randomUUID) {
      // Keep HTTP and local addresses detached, with manual window switching.
      const popup = window.open('about:blank', '_blank', features);
      if (!popup) return null;
      try {
        popup.opener = null;
        if (popup.opener !== null) throw new Error('Cannot isolate site window');
        popup.location.replace(item.url);
        return { popup, url: item.url };
      } catch {
        popup.close();
        return null;
      }
    }
    const owner = nextOwner;
    const name = 'rossi-' + crypto.randomUUID();
    lastWindowRequest = performance.now();
    const visibleAtLaunch = !document.hidden;
    const popup = owner.contentWindow.open(item.url, name, features);
    if (!popup) return null;
    // Chrome can switch to a new tab synchronously inside open(), without
    // dispatching a hidden event. Raising that tab on return traps the user.
    const asTab = visibleAtLaunch && document.hidden;
    nextOwner = createWindowOwner();
    return { url: item.url, owner, blank: owner.contentDocument, popup, name, asTab, features, slot: pane.dataset.slot };
  }

  // Targeting a named cross-origin window only raises it. Compare the current
  // pane with the placement requested at launch, without reading the site.
  function placementChanged(card, entry) {
    if (!entry?.owner?.isConnected || entry.asTab) return false;
    // Temporary zoom and the scrolling mobile list hide the desktop grid.
    // Preserve any pending move until its real pane can be measured again.
    // A resize can run before the media query reports the new list layout.
    if (zoom !== null || innerWidth <= listWidth) return card.dataset.state === 'moved';
    return entry.features !== windowFeatures(card.closest('.split-pane'));
  }

  const connectedWindow = state => state === 'opened' || state === 'tab' || state === 'moved';
  const mac = /Mac/.test(navigator.platform);
  const switcher = mac ? '브라우저의 창 메뉴' : 'Alt + Tab';
  const manualBack = '열린 창의 빈 곳을 우클릭해 ‘뒤로’를 선택하세요.';
  const windowLabels = {
    previous: ['새 창으로 열기', /Android|iPhone|iPad/.test(navigator.userAgent) && mobile.matches
      ? '브라우저의 탭 목록이나 최근 앱에서 기존 창을 찾아보세요.'
      : '기존 창은 ' + switcher.replaceAll(' + ', '\u00a0+\u00a0') + ', 탭은 Ctrl\u00a0+\u00a0Tab으로 전환하세요.'],
    opened: ['열린 창 보기', '가려진 창은 ' + switcher + '에서 선택하세요.'],
    moved: ['이 칸에 창 열기', '바뀐 위치에 사이트를 새로 엽니다. 기존 창은 ' + switcher + '에서 선택하세요.'],
    tab: ['열린 탭 보기', '브라우저가 새 탭에서 열었습니다. Ctrl + Tab으로도 전환할 수 있습니다.'],
    limited: ['새 창으로 열기', '창 전환이 제한됩니다. ' + switcher + '에서 기존 창을 선택하세요. ' + manualBack],
    lost: ['새 창으로 열기', '창이 닫혔거나 연결이 끊겼습니다. ' + switcher + '에서 먼저 확인하세요.'],
    manual: ['창 열기', '이 주소는 직접 열어 주세요.'],
    blocked: ['창 열기', '‘창 열기’를 다시 눌러 주세요. 계속 열리지 않으면 팝업 권한을 확인하세요.'],
  };
  function windowStatus(card, state, requested = false) {
    const [label, message] = windowLabels[state];
    if (state === 'lost' && card.dataset.state !== 'lost') rememberOpenWindows();
    card.dataset.state = state;
    card.querySelector('.pane-message').textContent = requested && state === 'opened'
      ? '창 전환을 요청했습니다. 보이지 않으면 ' + switcher + ' 또는 위의 ‘새 창’을 사용하세요.' : message;
    card.querySelector('.window-launch').textContent = label;
    card.querySelector('a').hidden = connectedWindow(state) || state === 'previous';
    const back = card.closest('.split-pane').querySelector('.pane-back');
    if (back) {
      back.disabled = !backDialog || !connectedWindow(state);
      back.title = back.disabled ? '연결된 창이 필요합니다. ' + manualBack : '이 창에서 이전 페이지로 이동 · 작성 중인 내용은 먼저 저장하세요.';
    }
  }

  function raiseWindow(card, entry, manual = false) {
    try {
      if (entry.popup.closed) return windowStatus(card, 'lost');
      if (entry.owner && entry.owner.contentDocument === entry.blank) {
        if (entry.asTab && !manual) return windowStatus(card, 'tab');
        const state = entry.asTab ? 'tab' : placementChanged(card, entry) ? 'moved' : 'opened';
        // The empty URL keeps the current page and any unsaved edits intact.
        lastWindowRequest = performance.now();
        const target = entry.owner.contentWindow.open('', entry.name, 'popup');
        if (target === entry.popup) return windowStatus(card, state, manual);
        // A blocked background request can still work with a user's click.
        if (!target && !manual) return windowStatus(card, state);
        // A site can change its window name. Close only a newly created blank.
        if (target && target.opener === entry.owner.contentWindow && target.location.href === 'about:blank') {
          target.close();
        }
      }
    } catch { /* A site can sever the opener relationship. */ }
    // Don't repeatedly try an obsolete name when switching phases.
    entry.owner?.remove();
    windowStatus(card, 'limited');
  }

  // An external site does not expose its history. Use an app-owned document
  // in the same popup, without sending the site URL or browsing data anywhere.
  function returnPage() {
    if (!backDocument) {
      const html = '<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
        '<meta name="color-scheme" content="dark light">' +
        '<title>뒤로 가기 · ROSSI TOOLS</title><body><button id="split-return">직전 페이지로 돌아가기</button>' +
        '<script src="' + scriptUrl + '"></script></body></html>';
      backDocument = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    }
    return backDocument + '#' + crypto.randomUUID();
  }

  let pendingBack = null;
  function requestBack(pane, trigger) {
    if (!backDialog || backDialog.open) return;
    const card = pane.querySelector('.window-card');
    const item = loaded.get(pane);
    if (!item || !card || !connectedWindow(card.dataset.state)) return;
    const entry = siteWindows.get(paneWindowKey(pane));
    if (entry?.url !== item.url || entry.popup.closed) return windowStatus(card, 'lost');
    pendingBack = { pane, card, entry, trigger };
    byId('back-target').textContent = (Number(pane.dataset.slot) + 1) + '번 칸 · ' + item.host;
    backDialog.showModal();
  }

  byId('back-cancel')?.addEventListener('click', () => backDialog.close());
  backDialog?.addEventListener('close', () => {
    if (!backDialog.open) pendingBack = null;
  });
  byId('back-confirm')?.addEventListener('click', event => {
    if (!backDialog.open || !pendingBack) return;
    const { pane, card, entry, trigger } = pendingBack;
    // In a four-pane layout the confirm button can appear under the pointer.
    // A second tap on a different element may register as a new single click.
    const repeatTap = event.timeStamp - trigger.timeStamp < 500 &&
      Math.hypot(event.clientX - trigger.clientX, event.clientY - trigger.clientY) < 16;
    if (event.detail > 1 || (event.detail && repeatTap)) {
      byId('back-cancel').focus();
      return;
    }
    backDialog.close();
    // The site can close or be replaced from another tab while the warning is open.
    const item = loaded.get(pane);
    if (!item || !board.contains(card) || pane.hidden || !connectedWindow(card.dataset.state) ||
        siteWindows.get(paneWindowKey(pane)) !== entry || entry.url !== item.url) return;
    if (entry.popup.closed) return windowStatus(card, 'lost');
    // Restore stacking while the click still has user activation. Never use
    // the launch/replacement path, even after a layout change.
    const moved = card.dataset.state === 'moved';
    if (canGroupWindows() && !entry.asTab) checkWindows(raiseWindow, paneWindowKey(pane));
    raiseWindow(card, entry, true);
    if (!connectedWindow(card.dataset.state)) return;
    windowStatus(card, moved ? 'moved' : card.dataset.state);
    describeLayout();
    entry.backUrl = null;
    let history;
    try { history = entry.popup.history; } catch { /* Cross-origin window. */ }
    try {
      if (history) return history.back();
      entry.backUrl = returnPage();
      entry.popup.location.href = entry.backUrl;
    } catch {
      entry.backUrl = null;
      card.querySelector('.pane-message').textContent = '이동하지 못했습니다. ' + manualBack;
    }
  });

  // Wait for the document itself, including when a site asks the user to
  // confirm leaving. Only the exact request in the original window may act.
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.data !== 'rossi-split-back-ready') return;
    const entry = [...siteWindows.values()].find(site => site.popup === event.source);
    if (!entry?.backUrl || entry.popup.closed) return;
    try {
      if (entry.popup.location.href !== entry.backUrl) return;
      entry.backUrl = null;
      const history = entry.popup.history;
      // Skip the return document and the page we just left. If that page
      // was the first, restore it instead of leaving the user here.
      const first = history.length < 3;
      history.go(first ? -1 : -2);
      if (first) {
        for (const card of visibleWindowCards()) {
          const pane = card.closest('.split-pane');
          if (siteWindows.get(paneWindowKey(pane)) !== entry) continue;
          card.querySelector('.pane-message').textContent = '이 창에 이전 페이지가 없습니다.';
          byId('split-status').textContent = (Number(pane.dataset.slot) + 1) + '번 창에 이전 페이지가 없습니다.';
        }
      }
    } catch { /* The popup was closed or navigated elsewhere. */ }
  });

  function openWindow(pane, action) {
    const item = loaded.get(pane);
    if (!item) return;
    const card = pane.querySelector('.window-card');
    const manual = action === 'show';
    const key = paneWindowKey(pane);
    const entry = siteWindows.get(key);
    const moved = card && placementChanged(card, entry);
    // Opening a new popup consumes the click Chrome needs to raise its peers.
    // Raise those first. A phase switch already visits every visible window.
    if (card && canGroupWindows() && action !== 'activate' && card.dataset.state !== 'tab') {
      if (mac && manual && card.dataset.state === 'opened' && entry?.url === item.url && !moved) {
        return showWindowGroup(key, card, entry);
      }
      checkWindows(raiseWindow, key, manual);
    }
    if (!card || action === 'new') {
      window.open(item.url, '_blank', windowFeatures(pane) + ',noopener,noreferrer');
      byId('split-status').textContent = '창이 열리지 않으면 팝업 권한을 확인하거나 새 탭 버튼을 사용하세요.';
      return;
    }
    const previous = previousWindows.get(key);
    if (!manual && !entry && previous?.url === item.url && previous.until > Date.now()) {
      return windowStatus(card, 'previous');
    }
    if (entry?.url === item.url && (!manual || connectedWindow(card.dataset.state))) {
      if (!moved) return raiseWindow(card, entry, manual);
      // The screen position can change between rendering the button and a click.
      // Only a click on the relocation button may start a replacement.
      if (!manual || card.dataset.state !== 'moved') return windowStatus(card, entry.popup.closed ? 'lost' : 'moved');
    }
    // Never recursively launch a saved link to this workspace.
    if (!manual && new URL(item.url).origin === location.origin) return windowStatus(card, 'manual');
    // Only a confirmed replacement of a direct URL can change a slot's
    // destination in place. Keep the existing managed popup when possible.
    if (!moved && isDirect(item.key) && entry?.owner && entry.url !== item.url && item.canEmbed &&
        !entry.asTab && !entry.popup.closed && entry.owner.contentDocument === entry.blank) {
      try {
        entry.popup.location.replace(item.url);
        entry.url = item.url;
        return raiseWindow(card, entry);
      } catch { /* A disconnected window cannot be reused. */ }
    }
    let opened;
    try { opened = launchSite(pane, item); } catch { /* Browser policy may block popups. */ }
    if (!opened) {
      // Keep the old window available if the user undoes the layout change.
      if (moved && entry.url === item.url && !entry.popup.closed) {
        windowStatus(card, 'moved');
        card.querySelector('.pane-message').textContent = '새 창이 열리지 않았습니다. 팝업 권한을 확인하고 다시 시도하세요. 기존 창은 유지됩니다.';
        return;
      }
      return windowStatus(card, 'blocked');
    }
    forgetWindow(key);
    siteWindows.set(key, opened);
    rememberOpenWindows();
    windowStatus(card, opened.asTab ? 'tab' : opened.owner ? 'opened' : 'limited');
  }

  function visibleWindowCards() {
    return board.querySelectorAll('.split-pane:not([hidden]) .window-card');
  }

  // Only target existing windows on the active board. Never reopen a closed
  // site or steal focus on ordinary clicks back into the workspace.
  function checkWindows(onReady, exceptKey = null, includeResized = false) {
    if (document.hidden || !board || dialog.open) return;
    for (const card of visibleWindowCards()) {
      if (!connectedWindow(card.dataset.state)) continue;
      const pane = card.closest('.split-pane');
      const key = paneWindowKey(pane);
      if (key === exceptKey) continue;
      const item = loaded.get(pane);
      const entry = siteWindows.get(key);
      if (entry?.url !== item.url || entry.popup.closed) {
        windowStatus(card, 'lost');
        continue;
      }
      const moved = placementChanged(card, entry);
      if (moved !== (card.dataset.state === 'moved')) windowStatus(card, moved ? 'moved' : 'opened');
      // An explicit request can show a peer still at its previous size.
      // Never revive a swapped-out window or open a replacement for a peer.
      if (moved && !(includeResized && entry.slot === pane.dataset.slot)) continue;
      if (onReady && !entry.asTab && !backDialog?.open) onReady(card, entry);
    }
  }
  // Space out Mac window activations so the desktop can apply each one
  // before the next request. Never launch a site from a delayed callback.
  let pendingRaise;
  function cancelWindowGroup() {
    clearTimeout(pendingRaise);
    pendingRaise = undefined;
  }
  function showWindowGroup(key, selectedCard, selectedEntry) {
    cancelWindowGroup();
    const queue = [];
    checkWindows((card, entry) => queue.push({ card, entry }), key, true);
    queue.push({ card: selectedCard, entry: selectedEntry });
    const started = performance.now();
    function next() {
      // A suspended page must not steal focus later on.
      pendingRaise = undefined;
      if (document.hidden || dialog.open || backDialog?.open || performance.now() - started > 750) return;
      const { card, entry } = queue.shift();
      const pane = card.closest('.split-pane');
      const item = loaded.get(pane);
      if (item && board.contains(pane) && !pane.hidden && siteWindows.get(paneWindowKey(pane)) === entry &&
          entry.url === item.url && connectedWindow(card.dataset.state) && !entry.asTab &&
          (!placementChanged(card, entry) || entry.slot === pane.dataset.slot)) {
        raiseWindow(card, entry, card === selectedCard);
      }
      if (queue.length) pendingRaise = setTimeout(next, 45);
    }
    next();
  }
  window.addEventListener('pointerdown', cancelWindowGroup, true);
  window.addEventListener('keydown', cancelWindowGroup, true);
  window.addEventListener('pagehide', cancelWindowGroup);
  window.addEventListener('focus', () => checkWindows());
  window.addEventListener('resize', () => checkWindows());
  let openedAsTab = false;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelWindowGroup();
      // A mobile browser can suspend a resize before the pointer is released.
      if (board?.classList.contains('resizing')) save();
      rememberOpenWindows();
      // Some browsers turn a popup into a foreground tab. Don't immediately
      // send the user back to that tab when they return to the workspace.
      openedAsTab = performance.now() - lastWindowRequest < 500;
    } else {
      checkWindows(canGroupWindows() && !openedAsTab ? raiseWindow : undefined);
    }
  });

  function showMessage(body, text) {
    const p = document.createElement('p');
    p.className = 'pane-message';
    p.textContent = text;
    body.replaceChildren(p);
  }

  function showWindowCard(body, item) {
    // An already loaded page can still have the previous release's pane template.
    const template = byId('window-template');
    if (!template) return showMessage(body, '새 창이나 새 탭에서 열어 주세요.');
    const card = template.content.firstElementChild.cloneNode(true);
    card.querySelector('strong').textContent = item.host;
    card.querySelector('.pane-message').setAttribute('role', 'status');
    card.querySelector('a').href = item.url;
    card.querySelector('.window-embed').hidden = !item.canEmbed;
    body.replaceChildren(card);
  }

  // Preserve each live frame when resizing, rearranging, renaming or switching tabs.
  const loaded = new WeakMap();
  function setContent(pane, item) {
    const previous = loaded.get(pane);
    if (previous === item) return;
    loaded.set(pane, item);
    const body = pane.querySelector('.pane-body');
    const inline = item?.tool || item?.openInSplit;
    const mode = pane.querySelector('.pane-mode');
    if (mode) {
      mode.hidden = !item?.canEmbed;
      mode.setAttribute('aria-pressed', String(!inline));
      mode.title = inline ? '이 사이트를 별도 창에서 자동으로 열기' : '창 전용을 끄고 분할 안에서 자동으로 열기';
    }
    const host = isDirect(item?.key) ? '' : item?.host || '';
    pane.querySelector('.pane-name').textContent = item?.name || '화면 선택';
    pane.querySelector('.pane-host').textContent = host;
    pane.querySelector('.pane-link').hidden = !item;
    const back = pane.querySelector('.pane-back');
    if (back) back.hidden = !item || inline;
    pane.querySelector('.pane-window').hidden = !item;
    pane.querySelector('.pane-clear').hidden = !item;
    if (!item) {
      pane.querySelector('.pane-link').removeAttribute('href');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pane-empty';
      button.textContent = '사이트 또는 도구 선택';
      body.replaceChildren(button);
      return;
    }
    pane.querySelector('.pane-link').href = item.url;
    if (!inline) {
      if (previous?.key === item.key && previous.url === item.url && body.querySelector('.window-card')) return;
      showWindowCard(body, item);
      return;
    }
    const existing = body.querySelector('iframe');
    if (existing && previous?.key === item.key && previous.url === item.url) {
      existing.title = item.name;
      return;
    }
    const frame = document.createElement('iframe');
    frame.title = item.name;
    frame.referrerPolicy = 'no-referrer';
    if (item.tool) {
      // Keep forms unavailable until deferred scripts have bound their submit handlers.
      frame.inert = true;
      frame.setAttribute('aria-busy', 'true');
      frame.src = item.url + '?panel=1';
      frame.addEventListener('load', () => {
        if (frame.parentElement !== body || frame.contentDocument?.URL === 'about:blank') return;
        if (!frame.contentDocument?.body?.classList.contains('tool-panel')) {
          showMessage(body, '도구를 열 수 없습니다. 새 탭에서 로그인 상태를 확인하고 다시 열어 주세요.');
          return;
        }
        frame.inert = false;
        frame.removeAttribute('aria-busy');
      });
    } else {
      // A cross-origin load event cannot tell us whether framing was denied.
      // Keep the window and tab actions available even when the browser shows an error.
      frame.sandbox = 'allow-forms allow-scripts allow-same-origin allow-popups allow-downloads';
      frame.src = item.url;
    }
    body.replaceChildren(frame);
  }

  function changeLinkMode(pane, openInSplit) {
    const item = loaded.get(pane);
    if (!item?.canEmbed) return;
    if (isDirect(item.key)) {
      setAddress(new URL(item.url), openInSplit, item.key);
      layout();
      pane.querySelector(openInSplit ? '.pane-mode' : '.window-launch')?.focus();
      return;
    }
    const registry = store.readState();
    const link = registry.links.find(entry => entry.id === item.id && entry.url === item.url);
    if (!link) {
      refreshLinks();
      byId('split-status').textContent = '링크 정보를 다시 확인해 주세요. 열기 방식을 변경하지 않았습니다.';
      return;
    }
    link.openInSplit = openInSplit;
    try {
      if (!store.writeState(registry)) {
        refreshLinks();
        byId('split-status').textContent = '다른 창에서 링크가 변경됐습니다. 다시 선택해 주세요.';
        return;
      }
    } catch {
      byId('split-status').textContent = '열기 방식을 저장할 수 없습니다. 브라우저 저장 공간을 확인하세요.';
      return;
    }
    refreshLinks();
    pane.querySelector(openInSplit ? '.pane-mode' : '.window-launch')?.focus();
  }

  const tripleAxis = tab => tab.count < 5 ? null : tab.stacked ? 'y' : 'x';

  function updateDividers() {
    const tab = current();
    const triple = tripleAxis(tab);
    const [first, second] = tab.cuts;
    board.dataset.triple = triple || '';
    board.style.setProperty('--x', String(tab.x / 100));
    board.style.setProperty('--y', String(tab.y / 100));
    board.style.setProperty('--first', first + 'fr');
    board.style.setProperty('--middle', roundPercent(second - first) + 'fr');
    board.style.setProperty('--last', roundPercent(100 - second) + 'fr');
    for (const grip of board.querySelectorAll('[data-axis]')) {
      const axis = grip.dataset.axis[0];
      const index = grip.dataset.axis.endsWith('2') ? 1 : 0;
      const three = axis === triple;
      grip.hidden = tab.count === 1 || (index === 1 && !three) ||
        (tab.count === 2 && axis !== (tab.stacked ? 'y' : 'x'));
      if (grip.hidden) continue;
      const label = axis === 'x' ? '좌우 크기 조절' : '상하 크기 조절';
      grip.setAttribute('aria-label', three ? (index ? '두 번째 ' : '첫 번째 ') + label : label);
      grip.setAttribute('aria-valuemin', index === 1 ? (first + 20).toFixed(2) : '20');
      grip.setAttribute('aria-valuemax', three && !index ? (second - 20).toFixed(2) : '80');
      grip.setAttribute('aria-valuenow', three ? tab.cuts[index] : tab[axis]);
    }
  }

  function makeDivider(axis, index = 0) {
    const vertical = axis === 'x';
    const grip = document.createElement('div');
    grip.dataset.axis = axis + (index ? '2' : '');
    grip.tabIndex = 0;
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
    grip.title = '끌어서 크기 조절 · 두 번 클릭하면 균등 분할';
    function move(value) {
      const tab = current();
      if (axis === tripleAxis(tab)) {
        const min = index ? tab.cuts[0] + 20 : 20;
        const max = index ? 80 : tab.cuts[1] - 20;
        tab.cuts[index] = roundPercent(clamp(value, min, max));
      } else {
        tab[axis] = Math.round(ratio(value));
      }
      updateDividers();
    }
    function finishResize() {
      board.classList.remove('resizing');
      checkWindows();
      save();
    }
    function reset() {
      const tab = current();
      if (axis === tripleAxis(tab)) tab.cuts = [...equalThirds];
      else tab[axis] = 50;
      updateDividers();
      finishResize();
    }
    grip.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      grip.setPointerCapture(event.pointerId);
      board.classList.add('resizing');
    });
    grip.addEventListener('pointermove', event => {
      if (!grip.hasPointerCapture(event.pointerId)) return;
      const rect = board.getBoundingClientRect();
      const offset = vertical ? event.clientX - rect.left : event.clientY - rect.top;
      const gap = vertical ? grip.offsetWidth : grip.offsetHeight;
      const size = (vertical ? rect.width : rect.height) - gap * (axis === tripleAxis(current()) ? 2 : 1);
      if (size > 0) move(100 * (offset - (index + .5) * gap) / size);
    });
    grip.addEventListener('lostpointercapture', finishResize);
    grip.addEventListener('dblclick', reset);
    grip.addEventListener('keydown', event => {
      const keys = vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
      if (event.key !== 'Home' && !keys.includes(event.key)) return;
      event.preventDefault();
      if (event.key === 'Home') return reset();
      move(Number(grip.getAttribute('aria-valuenow')) + (event.key === keys[0] ? -5 : 5));
      finishResize();
    });
    return grip;
  }

  function makeBoard() {
    const grid = document.createElement('div');
    grid.className = 'split-board';
    grid.setAttribute('role', 'tabpanel');
    grid.append(makeDivider('x'), makeDivider('x', 1), makeDivider('y'), makeDivider('y', 1));
    for (let i = 0; i < maxPanes; i++) {
      const pane = byId('pane-template').content.firstElementChild.cloneNode(true);
      pane.dataset.slot = i;
      grid.append(pane);
    }
    return grid;
  }

  function selectSlot(index) {
    if (address?.value && !board.querySelector('[data-slot="' + index + '"].selected')) resetAddress();
    selected = index;
    byId('source-target').textContent = (selected + 1) + '번 화면에 열기';
    for (const pane of board.querySelectorAll('.split-pane')) {
      pane.classList.toggle('selected', Number(pane.dataset.slot) === selected);
    }
    jumps.forEach((button, i) => {
      button.hidden = i >= current().count;
      button.setAttribute('aria-current', String(i === selected));
    });
  }

  function describeLayout() {
    const showsSite = visible().some(key => sources.get(key)?.openInSplit);
    if (current().count === 1 && !showsSite) {
      byId('split-status').textContent = '화면 제목을 눌러 사이트나 도구를 선택하세요.';
    } else if (mobile.matches) {
      byId('split-status').textContent = showsSite ? '연결 거부 시 창 전용을 누르세요.' : '번호를 눌러 화면으로 이동하세요.';
    } else {
      byId('split-status').textContent = showsSite
        ? '창 전용을 누르면 별도 창에서 열립니다. 링크별 열기 방식은 이 브라우저에 저장됩니다.'
        : '경계선을 끌어 크기를 조절하고, 화면 제목을 끌어 위치를 바꿀 수 있습니다.';
    }
  }

  function layout(activateWindows = false) {
    cancelWindowGroup();
    const tab = current();
    const single = tab.count === 1;
    board.dataset.count = tab.count;
    board.classList.toggle('stacked', tab.stacked);
    board.classList.toggle('zoomed', zoom !== null);
    for (const button of root.querySelectorAll('button[data-count]')) {
      const count = Number(button.dataset.count);
      const geometry = count === tab.count ? tab : tab.layouts[count];
      button.setAttribute('aria-pressed', String(count === tab.count));
      button.classList.toggle('stacked', count !== 4 && geometry?.stacked === true);
    }
    byId('split-rotate').disabled = single || tab.count === 4;
    byId('split-even').disabled = single;
    root.querySelector('.pane-jumps').hidden = single;
    updateDividers();
    for (const pane of board.querySelectorAll('.split-pane')) {
      const i = Number(pane.dataset.slot);
      pane.hidden = i >= tab.count || (zoom !== null && zoom !== i);
      if (pane.hidden) continue;
      pane.setAttribute('aria-label', (i + 1) + '번 화면');
      pane.querySelector('.pane-index').textContent = i + 1;
      const item = sources.get(tab.slots[i]) || null;
      setContent(pane, item);
      const pick = pane.querySelector('.pane-pick');
      const host = pane.querySelector('.pane-host').textContent;
      pick.draggable = !!item && !single;
      pick.title = item ? item.name + (host ? ' · ' + host : '') + ' · 클릭해서 변경' +
        (single ? '' : ', 끌어서 위치 교환') : '이 칸에 열 항목 선택';
      const button = pane.querySelector('.pane-zoom');
      button.hidden = single || !item;
      button.title = zoom === null ? '크게 보기' : '분할로 돌아가기';
      button.setAttribute('aria-label', button.title);
    }
    selectSlot(Math.min(selected, tab.count - 1));
    describeLayout();
    save();
    checkWindows();
    for (const card of visibleWindowCards()) {
      if (activateWindows || !card.dataset.state) {
        openWindow(card.closest('.split-pane'), activateWindows ? 'activate' : 'assign');
      }
    }
  }

  function assign(index, selection) {
    const slot = current().slots[index];
    const old = sources.get(slot);
    if (selection instanceof URL && isDirect(slot) && selection.href === slot.url) {
      if (!slot.openInSplit) openWindow(board.querySelector('[data-slot="' + index + '"]'), 'show');
      resetAddress();
      if (narrow.matches) toggleSources(false);
      return;
    }
    if (old && old.key !== selection && !confirm('“' + old.name + '” 화면을 ' + (selection ? '바꿀까요?' : '비울까요?') + ' 저장하지 않은 입력은 사라집니다.')) return;
    const key = selection instanceof URL
      ? setAddress(selection, false, isDirect(slot) ? slot : undefined)
      : selection;
    setSlot(current(), index, key);
    resetAddress();
    if (!key) zoom = null;
    const next = visible().indexOf(null);
    selected = key && zoom === null && next >= 0 ? next : index;
    layout();
    if (narrow.matches) toggleSources(false);
  }

  function swapPanes(a, b) {
    const i = Number(a.dataset.slot);
    const j = Number(b.dataset.slot);
    const slots = current().slots;
    const keys = windowKeys.get(current());
    [slots[i], slots[j]] = [slots[j], slots[i]];
    [keys[i], keys[j]] = [keys[j], keys[i]];
    // Moving an iframe in the DOM would reload it. Move only its grid position.
    a.dataset.slot = j;
    b.dataset.slot = i;
    selected = j;
    layout();
  }

  // Change only the tab strip. Activating a board again would reset zoom,
  // discard pending input and raise its external windows.
  function movePhase(from, to) {
    const active = current();
    const [moved] = state.tabs.splice(from, 1);
    state.tabs.splice(to, 0, moved);
    state.active = state.tabs.indexOf(active);
    renderTabs();
    save();
  }

  let draggedPhase = null;
  function clearInsertion() {
    tabs.querySelector('[data-insert]')?.removeAttribute('data-insert');
  }
  function endPhaseDrag() {
    draggedPhase = null;
    clearInsertion();
  }
  function dropPosition(event) {
    const buttons = Array.from(tabs.children);
    const target = buttons.indexOf(event.target);
    if (target !== -1) return target;
    // In a gap, insert before the next tab, accounting for removal of the source.
    const next = buttons.findIndex(button => button.getBoundingClientRect().left > event.clientX);
    if (next === -1) return buttons.length - 1;
    return next > draggedPhase ? next - 1 : next;
  }
  tabs.addEventListener('dragover', event => {
    if (draggedPhase === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const position = dropPosition(event);
    const target = tabs.children[position];
    if (target.dataset.insert) return;
    clearInsertion();
    if (position !== draggedPhase) target.dataset.insert = draggedPhase < position ? 'after' : 'before';
  });
  tabs.addEventListener('dragleave', clearInsertion);
  tabs.addEventListener('dragend', endPhaseDrag);
  tabs.addEventListener('drop', event => {
    if (draggedPhase === null) return;
    event.preventDefault();
    const from = draggedPhase;
    const to = dropPosition(event);
    endPhaseDrag();
    if (from !== to) movePhase(from, to);
  });

  function renderTabs() {
    endPhaseDrag();
    tabs.replaceChildren();
    state.tabs.forEach((tab, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'phase-' + i;
      button.textContent = tab.name;
      button.draggable = state.tabs.length > 1;
      button.title = tab.name + (button.draggable ? ' · 끌어서 순서 변경' : '') + ' · 두 번 클릭해서 편집';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-keyshortcuts', 'Shift+ArrowLeft Shift+ArrowRight');
      button.setAttribute('aria-selected', String(i === state.active));
      button.tabIndex = i === state.active ? 0 : -1;
      button.addEventListener('click', () => {
        if (state.active !== i) {
          activate(i);
          tabs.children[i].focus({ preventScroll: true });
        }
      });
      button.addEventListener('dragstart', event => {
        draggedPhase = i;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('application/x-rossi-phase', '1');
      });
      const grid = grids.get(tab);
      if (grid) {
        grid.id = 'board-' + i;
        grid.setAttribute('aria-labelledby', button.id);
        button.setAttribute('aria-controls', grid.id);
      }
      tabs.append(button);
    });
    const active = tabs.children[state.active];
    active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    document.title = current().name + ' · 화면 분할 · ROSSI TOOLS';
  }

  // Only mount a tab on first use. Hidden tabs retain their browsing contexts.
  const grids = new Map();
  function activate(index) {
    if (board) board.hidden = true;
    state.active = index;
    zoom = null;
    const tab = current();
    if (!grids.has(tab)) {
      const grid = makeBoard();
      grids.set(tab, grid);
      boards.append(grid);
    }
    board = grids.get(tab);
    board.hidden = false;
    resetAddress();
    search.value = '';
    filter.value = tab.filterId;
    filterList();
    selected = Math.max(0, visible().indexOf(null));
    renderTabs();
    layout(true);
  }

  function editPhase(mode) {
    dialog.dataset.mode = mode;
    const edit = mode === 'edit';
    byId('phase-heading').textContent = edit ? '탭 편집' : mode === 'copy' ? '탭 복제' : '새 탭 추가';
    nameField.value = edit ? current().name : mode === 'copy' ? current().name.slice(0, 26) + ' 복사본' : '';
    nameField.setCustomValidity('');
    if (positionField) {
      const others = state.tabs.filter(tab => !edit || tab !== current());
      byId('phase-order').hidden = !others.length;
      positionField.replaceChildren(new Option('1번째 · 맨 앞', '0'));
      others.forEach((tab, i) => {
        positionField.add(new Option((i + 2) + '번째 · ' + tab.name + ' 다음', String(i + 1)));
      });
      positionField.selectedIndex = edit ? state.active : others.length;
    }
    byId('phase-delete').hidden = !edit;
    byId('phase-delete').disabled = state.tabs.length < 2;
    byId('phase-copy').hidden = !edit;
    byId('phase-save').textContent = edit ? '저장' : '추가';
    if (!dialog.open) dialog.showModal();
    nameField.select();
  }

  byId('phase-add').addEventListener('click', () => editPhase('add'));
  byId('phase-edit').addEventListener('click', () => editPhase('edit'));
  byId('phase-cancel').addEventListener('click', () => dialog.close());
  byId('phase-copy').addEventListener('click', () => editPhase('copy'));
  tabs.addEventListener('dblclick', event => {
    if (event.target.closest('[role="tab"]')) editPhase('edit');
  });
  tabs.addEventListener('keydown', event => {
    const length = state.tabs.length;
    if (event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      const to = state.active + (event.key === 'ArrowLeft' ? -1 : 1);
      if (to >= 0 && to < length) movePhase(state.active, to);
      tabs.children[state.active].focus();
      return;
    }
    const positions = {
      ArrowLeft: (state.active + length - 1) % length, ArrowRight: (state.active + 1) % length,
      Home: 0, End: length - 1,
    };
    if (!Object.hasOwn(positions, event.key)) return;
    event.preventDefault();
    activate(positions[event.key]);
    tabs.children[state.active].focus();
  });
  nameField.addEventListener('input', () => nameField.setCustomValidity(''));
  byId('phase-form').addEventListener('submit', event => {
    event.preventDefault();
    const name = cleanName(nameField.value);
    const mode = dialog.dataset.mode;
    if (!name || state.tabs.some(tab => tab.name === name && !(mode === 'edit' && tab === current()))) {
      nameField.setCustomValidity(name ? '이미 사용 중인 탭 이름입니다.' : '탭 이름을 입력하세요.');
      nameField.reportValidity();
      return;
    }
    dialog.close();
    if (mode === 'edit') {
      current().name = name;
      movePhase(state.active, positionField?.selectedIndex ?? state.active);
    } else {
      const position = positionField?.selectedIndex ?? state.tabs.length;
      const added = makeTab({ ...(mode === 'copy' ? current() : {}), name });
      state.tabs.splice(position, 0, added);
      activate(position);
    }
  });
  byId('phase-delete').addEventListener('click', () => {
    if (state.tabs.length < 2 || !confirm('“' + current().name + '” 탭과 여기에 열린 화면을 모두 삭제할까요? 등록한 업무 링크는 남습니다.')) return;
    dialog.close();
    board.remove();
    grids.delete(current());
    current().slots.forEach((_, i) => setSlot(current(), i, null));
    state.tabs.splice(state.active, 1);
    activate(Math.min(state.active, state.tabs.length - 1));
  });

  for (const button of root.querySelectorAll('button[data-count]')) {
    button.addEventListener('click', () => {
      const count = Number(button.dataset.count);
      const hiding = visible().slice(count).some(Boolean);
      const tab = current();
      if (count !== tab.count) {
        if (tab.count > 1) tab.layouts[tab.count] = readGeometry(tab);
        Object.assign(tab, readGeometry(tab.layouts[count]));
        delete tab.layouts[count];
        tab.count = count;
      }
      if (visible().includes(null)) selected = visible().indexOf(null);
      zoom = null;
      layout();
      if (hiding) byId('split-status').textContent = '숨긴 칸은 분할 개수를 다시 늘리면 나타납니다.';
    });
  }
  byId('split-rotate').addEventListener('click', () => {
    current().stacked = !current().stacked;
    zoom = null;
    layout();
  });
  byId('split-even').addEventListener('click', () => {
    current().x = current().y = 50;
    current().cuts = [...equalThirds];
    zoom = null;
    layout();
  });
  byId('toggle-sources').addEventListener('click', () => toggleSources(!root.classList.contains('show-sources')));
  byId('close-sources').addEventListener('click', () => toggleSources(false));
  root.querySelector('.source-shade').addEventListener('click', () => toggleSources(false));
  narrow.addEventListener('change', () => toggleSources(!narrow.matches && state.showSources, false));
  mobile.addEventListener('change', describeLayout);
  jumps.forEach((button, i) => button.addEventListener('click', () => {
    toggleSources(false);
    selected = i;
    if (zoom !== null) zoom = i;
    layout();
    board.querySelector('.selected').scrollIntoView({ block: 'start' });
  }));
  address?.addEventListener('input', clearAddressError);
  byId('direct-url-form')?.addEventListener('submit', event => {
    event.preventDefault();
    const url = parseAddress(address.value);
    if (!url) {
      addressError.textContent = '로그인 정보가 없는 http:// 또는 https:// 주소를 입력하세요.';
      address.setAttribute('aria-invalid', 'true');
      address.focus();
      return;
    }
    assign(selected, url);
  });
  search.addEventListener('input', filterList);
  filter.addEventListener('change', () => {
    current().filterId = filter.value;
    filterList();
    save();
  });
  sidebar.addEventListener('click', event => {
    const button = event.target.closest('[data-source]');
    if (button) assign(selected, button.dataset.source);
  });
  boards.addEventListener('click', event => {
    const pane = event.target.closest('.split-pane');
    if (!pane) return;
    const index = Number(pane.dataset.slot);
    if (event.target.closest('.pane-pick, .pane-empty')) {
      selectSlot(index);
      toggleSources(true);
    } else if (event.target.closest('.pane-back')) {
      requestBack(pane, event);
    } else if (event.target.closest('.pane-mode, .window-embed')) {
      changeLinkMode(pane, !loaded.get(pane)?.openInSplit);
    } else if (event.target.closest('.pane-window, .window-launch')) {
      openWindow(pane, event.target.closest('.pane-window') ? 'new' : 'show');
    } else if (event.target.closest('.pane-clear')) {
      assign(index, null);
    } else if (event.target.closest('.pane-zoom')) {
      zoom = zoom === null ? index : null;
      selected = index;
      layout();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || dialog.open || backDialog?.open) return;
    if (narrow.matches && root.classList.contains('show-sources')) toggleSources(false);
    else if (zoom !== null) { zoom = null; layout(); }
  });

  // Only accept drags originating in this workspace, never dropped URLs or HTML.
  root.addEventListener('dragstart', event => {
    const source = event.target.closest('[data-source]');
    const handle = event.target.closest('.pane-pick');
    if (!source && !handle) return;
    drag = source ? { key: source.dataset.source } : { pane: handle.closest('.split-pane') };
    event.dataTransfer.effectAllowed = source ? 'copy' : 'move';
    event.dataTransfer.setData('application/x-rossi-split', '1');
    root.classList.add('dragging');
  });
  boards.addEventListener('dragover', event => {
    if (!drag) return;
    const pane = event.target.closest('.split-pane');
    event.preventDefault();
    event.dataTransfer.dropEffect = drag.key ? 'copy' : 'move';
    if (drag.target !== pane) {
      drag.target?.classList.remove('drop-target');
      drag.target = pane;
      pane?.classList.add('drop-target');
    }
  });
  function endDrag() {
    drag?.target?.classList.remove('drop-target');
    root.classList.remove('dragging');
    drag = null;
  }
  root.addEventListener('dragend', endDrag);
  boards.addEventListener('drop', event => {
    if (!drag) return;
    event.preventDefault();
    const pane = event.target.closest('.split-pane');
    const source = drag;
    endDrag();
    if (!pane) return;
    if (source.key) assign(Number(pane.dataset.slot), source.key);
    else swapPanes(source.pane, pane);
  });

  function refreshLinks() {
    if (!readLinks()) {
      save();
      return;
    }
    for (const [key, entry] of siteWindows) {
      if (sources.get(key.linkKey ?? key)?.url !== entry.url) forgetWindow(key);
    }
    for (const [key, entry] of previousWindows) {
      if (sources.get(key.linkKey ?? key)?.url !== entry.url) previousWindows.delete(key);
    }
    for (const tab of state.tabs) {
      if (!Array.from(filter.options).some(option => option.value === tab.filterId)) tab.filterId = '';
      tab.slots.forEach((key, i) => { if (!sources.has(key)) setSlot(tab, i, null); });
      const grid = grids.get(tab);
      if (!grid) continue;
      for (const pane of grid.querySelectorAll('.split-pane')) {
        const old = loaded.get(pane);
        if (!old || old.tool) continue;
        // Unmount revoked or replaced sites even in hidden tabs. layout() opens visible frames.
        const next = sources.get(old.key);
        if (!next?.openInSplit) setContent(pane, next || null);
        else if (old.url !== next.url) setContent(pane, null);
      }
    }
    if (zoom !== null && !current().slots[zoom]) zoom = null;
    layout();
  }
  window.addEventListener('storage', event => {
    if ([store.storageKey, store.legacyStorageKey, null].includes(event.key)) refreshLinks();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    window.addEventListener('beforeunload', warnBeforeLeaving);
    refreshLinks();
  });

  // Dashboard shortcuts can only target known entries, never a supplied URL.
  const params = new URLSearchParams(location.hash.slice(1));
  const key = params.has('link') ? 'link:' + params.get('link') : 'tool:' + params.get('tool');
  if (sources.has(key) && !visible().includes(key)) {
    if (!visible().includes(null)) {
      const name = availableTabName(state.tabs, sources.get(key).name.slice(0, 24));
      state.active = state.tabs.push(makeTab({ name })) - 1;
    }
    setSlot(current(), visible().indexOf(null), key);
  }
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  toggleSources(!narrow.matches && state.showSources, false);
  activate(state.active);
})();
