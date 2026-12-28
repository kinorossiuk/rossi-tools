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
    const hours = Math.floor(remaining / 60);
    const minutes = remaining % 60;
    const duration = [hours && hours + '시간', minutes && minutes + '분'].filter(Boolean).join(' ');
    label.textContent = 'CBT · ' + duration + ' 남음';
    label.title = '로그인 만료 예정 ' + new Date(deadline).toLocaleString('ko-KR');
    label.classList.toggle('expiring', remaining <= 5);
    if (remaining <= 5) {
      document.getElementById('intro').textContent = '곧 CBT가 종료됩니다. 작업을 JSON으로 저장하세요.';
    }
  };
  document.getElementById('intro').textContent = '창을 닫거나 새로고침하기 전에 JSON을 저장하세요.';
  refresh();
  setInterval(refresh, 30000);
  setTimeout(leave, Math.max(0, deadline - Date.now()));
  document.addEventListener('visibilitychange', refresh);
})();
