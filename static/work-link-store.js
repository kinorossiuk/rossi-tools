// Share each site's opening preference with the dashboard. Layouts only need IDs.
(() => {
  'use strict';
  const legacyStorageKey = 'rossi-tools-work-links-v1';
  const storageKey = 'rossi-tools-work-links-v2';
  const maxLinks = 100;
  const maxFilters = 30;

  function normaliseUrl(value) {
    try {
      const url = new URL(value.trim());
      return ['https:', 'http:'].includes(url.protocol) ? url : null;
    } catch { return null; }
  }
  const canEmbed = url => url?.protocol === 'https:' && url.origin !== location.origin && !url.username && !url.password;

  const cleanName = (value, limit) => value.trim().replace(/\s+/g, ' ').slice(0, limit);
  const valid = entry => entry && typeof entry.id === 'string' &&
    typeof entry.name === 'string' && entry.name.trim() !== '';
  const unavailable = () => ({ links: [], filters: [], unavailable: true });

  function readState() {
    try {
      const snapshot = localStorage.getItem(storageKey);
      const saved = JSON.parse(snapshot ?? 'null');
      const current = Array.isArray(saved?.filters) && Array.isArray(saved?.links);
      if (saved !== null && !current) return unavailable();
      const entries = current ? saved.links : JSON.parse(localStorage.getItem(legacyStorageKey) ?? '[]');
      if (!Array.isArray(entries)) return unavailable();
      const filters = current ? saved.filters.filter(valid).slice(0, maxFilters)
        .map(item => ({ id: item.id, name: cleanName(item.name, 30) })) : [];
      const ids = new Set(filters.map(item => item.id));
      const links = [];
      for (const item of entries) {
        if (!valid(item) || typeof item.url !== 'string') continue;
        const url = normaliseUrl(item.url);
        if (!url) continue;
        links.push({
          id: item.id,
          name: cleanName(item.name, 50),
          url: url.href,
          openInSplit: current && item.openInSplit === true && canEmbed(url),
          favorite: item.favorite === true,
          filterId: ids.has(item.filterId) ? item.filterId : '',
        });
        if (links.length === maxLinks) break;
      }
      return { filters, links, snapshot, migrate: !current && links.length > 0 };
    } catch { return unavailable(); }
  }

  function writeState(state) {
    // An older dashboard must not silently undo a choice made in another tab.
    if (state.unavailable || state.snapshot !== localStorage.getItem(storageKey)) return false;
    const value = JSON.stringify({ version: 2, filters: state.filters, links: state.links });
    localStorage.setItem(storageKey, value);
    state.snapshot = value;
    return true;
  }

  window.RossiWorkLinks = { storageKey, legacyStorageKey, maxLinks, maxFilters, normaliseUrl, canEmbed, cleanName, readState, writeState };
})();
