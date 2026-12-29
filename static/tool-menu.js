(() => {
  'use strict';
  if (document.body.classList.contains('access-page')) {
    // A logged-out dashboard also revokes both grants in its server session.
    if (typeof BroadcastChannel === 'function') {
      for (const id of ['rossi-tool-automation', 'rossi-tool-api']) {
        const channel = new BroadcastChannel(id);
        channel.postMessage('logout');
        channel.close();
      }
    }
    // Keep an API share fragment in the browser through the first login.
    const form = document.querySelector('[data-tool-login="site"]');
    if (form && /^#rossi-api=[A-Za-z0-9_-]{1,12000}$/.test(location.hash)) {
      form.setAttribute('action', location.pathname + location.hash);
    }
    return;
  }
  const menu = document.querySelector('.tool-menu');
  if (!menu) return;
  document.addEventListener('click', event => {
    if (!menu.contains(event.target) || event.target.closest('.tool-options a')) menu.open = false;
  });
  document.addEventListener('focusin', event => {
    if (!menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener('keydown', event => {
    if (menu.open && event.key === 'Escape') {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
})();
