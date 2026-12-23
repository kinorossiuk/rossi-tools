// The dashboard owns these records. The split view only keeps their IDs.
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

  const cleanName = (value, limit) => value.trim().replace(/\s+/g, ' ').slice(0, limit);
  const valid = entry => entry && typeof entry.id === 'string' &&
    typeof entry.name === 'string' && entry.name.trim() !== '';
  const unavailable = () => ({ links: [], filters: [], unavailable: true });

  function readState() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      const current = Array.isArray(saved?.filters) && Array.isArray(saved?.links);
      if (saved !== null && !current) return unavailable();
      const entries = current ? saved.links : JSON.parse(localStorage.getItem(legacyStorageKey) ?? '[]');
      if (!Array.isArray(entries)) return unavailable();
      const filters = current ? saved.filters.filter(valid).slice(0, maxFilters)
        .map(item => ({ id: item.id, name: cleanName(item.name, 30) })) : [];
      const ids = new Set(filters.map(item => item.id));
      const links = entries.filter(item => valid(item) &&
        typeof item.url === 'string' && normaliseUrl(item.url)).slice(0, maxLinks).map(item => ({
        id: item.id,
        name: cleanName(item.name, 50),
        url: normaliseUrl(item.url).href,
        favorite: item.favorite === true,
        filterId: ids.has(item.filterId) ? item.filterId : '',
      }));
      return { filters, links, migrate: !current && links.length > 0 };
    } catch { return unavailable(); }
  }

  window.RossiWorkLinks = { storageKey, legacyStorageKey, maxLinks, maxFilters, normaliseUrl, cleanName, readState };
})();
