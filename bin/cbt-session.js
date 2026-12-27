(() => {
  'use strict';
  const label = document.getElementById('mode');
  const deadline = Date.now() + Number('@@TTL@@') * 1000;
  const home = '/cbt/automation/';
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('rossi-cbt') : null;
  const leave = () => {
    document.documentElement.hidden = true;
    location.replace(home);
  };
  if (channel) channel.onmessage = event => { if (event.data === 'logout') leave(); };
  window.addEventListener('pageshow', event => { if (event.persisted) leave(); });
  window.addEventListener('pagehide', () => { document.documentElement.hidden = true; });
  const refresh = () => {
    const remaining = Math.ceil((deadline - Date.now()) / 60000);
    if (remaining <= 0) return leave();
    label.textContent = 'CBT · ' + remaining + '분 남음';
    if (remaining <= 5) {
      document.getElementById('intro').textContent = '곧 CBT가 종료됩니다. 작업을 JSON으로 저장하세요.';
    }
  };
  document.getElementById('intro').textContent = '이 브라우저에서 시나리오를 작성하고 코드를 생성하세요. 종료 전에 JSON을 저장하세요.';
  refresh();
  setInterval(refresh, 30000);
  setTimeout(leave, Math.max(0, deadline - Date.now()));
  document.addEventListener('visibilitychange', refresh);
})();
