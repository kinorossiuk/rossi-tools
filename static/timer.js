(() => {
  'use strict';
  const root = document.querySelector('[data-timer-tool]');
  if (!root) return;

  const find = id => root.querySelector('#timer-' + id);
  const inputs = ['hours', 'minutes', 'seconds'].map(find);
  const adjustButtons = root.querySelectorAll('[data-timer-adjust]');
  const remaining = find('remaining');
  const progress = find('progress');
  const target = find('target');
  const startButton = find('start');
  const pauseButton = find('pause');
  const resetButton = find('reset');
  const soundButton = find('sound');
  const notificationButton = find('notification');
  const notificationCopy = find('notification-copy');
  const status = find('status');
  const stateKey = 'rossi-tools-timer-state-v1';
  const soundKey = 'rossi-tools-timer-sound-v1';
  const maxSeconds = 100 * 3600 - 1;
  const pageTitle = document.title;
  const kst = options => new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', hourCycle: 'h23', ...options,
  });
  const clock = kst({ hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const calendar = kst({ month: 'short', day: 'numeric' });

  let phase = 'ready';
  let durationMs = readInputs() * 1000;
  let pausedMs = 0;
  let endsAt = null;
  let timerId;
  let audioContext;
  let soundEnabled = readStorage(soundKey) !== 'off';
  let lastSaved = readStorage(stateKey);

  function setStatus(message, error = false) {
    status.textContent = message;
    status.classList.toggle('is-error', error);
  }

  function readStorage(key) {
    try { return localStorage.getItem(key); }
    catch { find('storage-warning').hidden = false; return null; }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, value);
      if (key === stateKey) lastSaved = value;
    }
    catch { find('storage-warning').hidden = false; }
  }

  function saveState() {
    const running = phase === 'running';
    const remainingMs = running ? durationMs : phase === 'paused' ? pausedMs : 0;
    writeStorage(stateKey, JSON.stringify({ running, remainingMs, endsAt: running ? endsAt : null }));
    rememberPause();
  }

  // v1 only stores time left when paused. Keep the reset value for reloads in this tab.
  function rememberPause() {
    try {
      if (phase === 'paused') sessionStorage.setItem(stateKey, JSON.stringify({ pausedMs, durationMs }));
      else sessionStorage.removeItem(stateKey);
    } catch { /* The countdown works without session storage. */ }
  }

  function restore() {
    let saved;
    try { saved = JSON.parse(lastSaved); } catch { return; }
    if (!saved || !Number.isFinite(saved.remainingMs) || saved.remainingMs < 0) return;
    const now = Date.now();
    if (saved.running === false && saved.remainingMs === 0) {
      phase = phase === 'running' && endsAt <= now ? 'complete' : 'ready';
      rememberPause();
      return;
    }
    if (saved.running === true && saved.remainingMs > 0 && Number.isSafeInteger(saved.endsAt) && saved.endsAt > 0
        && saved.endsAt - now <= maxSeconds * 1000) {
      endsAt = saved.endsAt;
      phase = endsAt > now ? 'running' : 'complete';
    } else if (saved.running === false) {
      pausedMs = Math.min(maxSeconds * 1000, saved.remainingMs);
      const wasRunning = phase === 'running';
      phase = 'paused';
      if (wasRunning && durationMs >= pausedMs) {
        rememberPause();
        return;
      }
    } else return;

    durationMs = Math.min(maxSeconds, Math.ceil(saved.remainingMs / 1000)) * 1000;
    if (phase === 'paused') {
      try {
        const cached = JSON.parse(sessionStorage.getItem(stateKey));
        if (cached?.pausedMs === pausedMs && Number.isSafeInteger(cached.durationMs)
            && cached.durationMs >= pausedMs && cached.durationMs <= maxSeconds * 1000) {
          durationMs = cached.durationMs;
        }
      } catch { /* Older sessions can resume from the saved remaining time. */ }
    }
    if (phase === 'complete') saveState();
  }

  function syncOtherTab() {
    const current = readStorage(stateKey);
    if (!current || current === lastSaved) return false;
    lastSaved = current;
    restore();
    setInputs();
    setStatus('다른 탭에서 변경한 타이머를 반영했습니다.');
    render();
    return true;
  }

  function readInputs() {
    const [hours, minutes, seconds] = inputs.map(input => {
      const value = Number(input.value);
      return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
    });
    return Math.min(maxSeconds, hours * 3600 + minutes * 60 + seconds);
  }

  const parts = total => [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  const digits = total => parts(total).map(n => String(n).padStart(2, '0'));
  function durationText(total) {
    const [hours, minutes, seconds] = parts(total);
    return (hours ? hours + '시간 ' : '') + minutes + '분 ' + seconds + '초';
  }

  function setInputs() {
    digits(durationMs / 1000).forEach((value, index) => { inputs[index].value = value; });
  }

  function editable() { return phase === 'ready' || phase === 'complete'; }

  function editDuration(delta = 0, normalize = true) {
    if (!editable()) return;
    phase = 'ready';
    const total = Math.max(0, Math.min(maxSeconds, readInputs() + delta));
    durationMs = total * 1000;
    if (normalize) setInputs();
    setStatus(normalize ? '설정 시간: ' + durationText(total) : '');
    render();
  }

  function endTime(date, now, withSeconds) {
    const day = calendar.format(date);
    const prefix = day === calendar.format(now) ? '' : day + ' ';
    const time = clock.format(date);
    return prefix + (withSeconds ? time : time.slice(0, 5));
  }

  // Recalculate from the deadline, including after a throttled background tab wakes.
  function tick() {
    clearTimeout(timerId);
    const now = Date.now();
    const left = phase === 'running' ? Math.max(0, endsAt - now)
      : phase === 'paused' ? pausedMs : phase === 'complete' ? 0 : durationMs;
    if (phase === 'running' && left === 0) {
      finish();
      return;
    }
    const time = digits(Math.ceil(left / 1000)).join(':');
    remaining.value = time;
    const fraction = durationMs ? Math.min(1, left / durationMs) : 0;
    progress.setAttribute('stroke-dashoffset', String(phase === 'complete' ? 0 : 100 * (1 - fraction)));
    progress.setAttribute('visibility', durationMs ? 'visible' : 'hidden');

    if (phase === 'running') {
      document.title = time + ' · ' + pageTitle;
      target.textContent = '종료 예정 ' + endTime(endsAt, now, true) + ' KST';
      timerId = setTimeout(tick, left % 1000 || 1000);
    } else if (phase === 'paused') {
      document.title = time + ' · 일시정지 · ' + pageTitle;
      target.textContent = Math.floor(100 * (1 - fraction)) + '% 진행';
    } else if (phase === 'complete') {
      document.title = '완료 · ' + pageTitle;
      target.textContent = '설정한 시간이 끝났어요';
    } else {
      document.title = pageTitle;
      if (durationMs >= 60000) {
        target.textContent = '지금 시작하면 ' + endTime(now + durationMs, now, false) + ' 종료';
        timerId = setTimeout(tick, 60000 - (now + durationMs) % 60000);
      } else {
        target.textContent = durationMs ? durationMs / 1000 + '초 후 종료' : '시간을 설정해 주세요';
      }
    }
  }

  function render() {
    const locked = !editable();
    const complete = phase === 'complete';
    const focusAction = [startButton, pauseButton].includes(document.activeElement);
    root.dataset.phase = phase;
    root.classList.toggle('is-complete', complete);
    find('phase').textContent = { ready: '준비', running: '집중 중', paused: '일시정지', complete: '완료' }[phase];
    remaining.setAttribute('aria-label', phase === 'ready' ? '설정 시간' : '남은 시간');
    find('hint').textContent = locked ? '초기화하면 변경할 수 있어요' : '';
    inputs.forEach(input => { input.disabled = locked; });
    adjustButtons.forEach(button => {
      button.disabled = locked || (Number(button.dataset.timerAdjust) < 0 ? !durationMs : durationMs >= maxSeconds * 1000);
    });
    startButton.disabled = startButton.hidden = locked;
    pauseButton.disabled = pauseButton.hidden = !locked;
    startButton.querySelector('span').textContent = complete ? '다시 시작' : '시작';
    pauseButton.querySelector('span').textContent = phase === 'running' ? '일시정지' : '계속';
    resetButton.querySelector('span').textContent = phase === 'ready' ? '지우기' : '초기화';
    resetButton.disabled = phase === 'ready' && !durationMs;
    if (focusAction) {
      (locked ? pauseButton : startButton).focus({ preventScroll: true });
    }
    tick();
  }

  function prepareSound() {
    if (!soundEnabled) return;
    try {
      audioContext ??= new AudioContext();
      if (audioContext.state === 'suspended') {
        audioContext.resume().catch(() => setStatus('브라우저에서 소리를 허용해 주세요.', true));
      }
    } catch { setStatus('이 브라우저에서 소리를 재생할 수 없어요.', true); }
  }

  function ring() {
    if (!soundEnabled) return;
    prepareSound();
    if (!audioContext) return;
    try {
      const now = audioContext.currentTime;
      for (const offset of [0, .3, .6]) {
        const at = now + offset;
        const oscillator = audioContext.createOscillator();
        const gain = audioContext.createGain();
        oscillator.frequency.value = 880;
        gain.gain.setValueAtTime(.0001, at);
        gain.gain.exponentialRampToValueAtTime(.13, at + .02);
        gain.gain.exponentialRampToValueAtTime(.0001, at + .22);
        oscillator.connect(gain).connect(audioContext.destination);
        oscillator.start(at);
        oscillator.stop(at + .24);
      }
    } catch { setStatus('종료 소리를 재생하지 못했어요. 브라우저 설정을 확인해 주세요.', true); }
  }

  function updateSound() {
    soundButton.setAttribute('aria-pressed', String(soundEnabled));
    soundButton.querySelector('span').textContent = soundEnabled ? '켜짐' : '꺼짐';
  }

  function updateNotification() {
    const permission = window.Notification?.permission || 'unsupported';
    notificationButton.dataset.permission = permission;
    notificationButton.disabled = permission !== 'default';
    notificationButton.querySelector('span').textContent = {
      default: '허용', granted: '허용됨', denied: '차단됨', unsupported: '미지원',
    }[permission];
    notificationCopy.textContent = permission === 'denied' ? '브라우저의 사이트 설정에서 알림을 허용할 수 있어요.'
      : permission === 'unsupported' ? '이 브라우저에서는 시스템 알림을 지원하지 않아요.' : '';
  }

  function finish() {
    // Tabs can reach zero together. Recheck the deadline while holding the lock
    // so only the first tab clears the shared countdown and sends the alert.
    const deadline = endsAt;
    const complete = () => {
      if (phase !== 'running' || endsAt !== deadline || syncOtherTab()) return;
      phase = 'complete';
      saveState();
      setStatus('타이머가 완료되었습니다.');
      render();
      notify();
    };
    if (navigator.locks) navigator.locks.request(stateKey, complete).catch(complete);
    else complete();
  }

  function notify() {
    ring();
    if (window.Notification?.permission === 'granted') {
      try {
        new Notification('타이머 완료', { body: '설정한 시간이 끝났어요.', tag: 'rossi-tools-timer' });
      } catch { notificationCopy.textContent = '이 기기에서는 브라우저 알림을 표시하지 못했어요.'; }
    }
  }

  function toggle() {
    if (phase === 'running') {
      pausedMs = Math.max(0, endsAt - Date.now());
      if (!pausedMs) return finish();
      phase = 'paused';
      setStatus('타이머를 일시정지했습니다.');
    } else {
      const resume = phase === 'paused';
      if (!resume) {
        durationMs = readInputs() * 1000;
        setInputs();
        if (!durationMs) {
          setStatus('1초 이상의 시간을 설정해 주세요.', true);
          inputs[1].focus();
          return;
        }
      }
      endsAt = Date.now() + (resume ? pausedMs : durationMs);
      phase = 'running';
      setStatus(resume ? '타이머를 이어서 실행합니다.' : '타이머를 시작했습니다.');
      prepareSound();
    }
    saveState();
    render();
  }

  startButton.addEventListener('click', toggle);
  pauseButton.addEventListener('click', toggle);
  resetButton.addEventListener('click', event => {
    const clear = phase === 'ready';
    if (clear) durationMs = 0;
    else {
      phase = 'ready';
      saveState();
    }
    setInputs();
    setStatus(clear ? '설정 시간을 지웠습니다.' : '타이머를 초기화했습니다.');
    render();
    if (!clear) startButton.focus({ preventScroll: true });
    else if (!event.detail) inputs[1].focus();
  });

  adjustButtons.forEach(button => {
    button.addEventListener('click', event => {
      editDuration(Number(button.dataset.timerAdjust));
      // A mouse click should leave Space available for starting the timer.
      if (event.detail) button.blur();
    });
  });
  inputs.forEach(input => {
    // Let the first click select the entire number, then allow normal caret placement.
    input.addEventListener('mousedown', event => {
      if (event.button !== 0 || document.activeElement === input) return;
      event.preventDefault();
      input.focus();
    });
    input.addEventListener('focus', () => input.select());
    input.addEventListener('input', () => editDuration(0, false));
    input.addEventListener('change', () => editDuration());
  });

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const enter = event.key === 'Enter' && inputs.includes(event.target);
    const space = event.key === ' ' && !event.target.closest('button, input, a, textarea, select, [contenteditable]');
    if (!enter && !space) return;
    event.preventDefault();
    if (event.repeat) return;
    toggle();
    if (enter && phase === 'running') pauseButton.focus({ preventScroll: true });
  });

  soundButton.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    writeStorage(soundKey, soundEnabled ? 'on' : 'off');
    updateSound();
    prepareSound();
  });
  notificationButton.addEventListener('click', async () => {
    try { await Notification.requestPermission(); updateNotification(); }
    catch { notificationCopy.textContent = '브라우저에서 알림 권한을 요청하지 못했어요.'; }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (!syncOtherTab()) tick();
    updateNotification();
  });
  window.addEventListener('pageshow', event => { if (event.persisted && !syncOtherTab()) tick(); });
  window.addEventListener('storage', event => {
    if (event.key === stateKey) syncOtherTab();
    if (event.key === soundKey) {
      soundEnabled = readStorage(soundKey) !== 'off';
      updateSound();
    }
  });

  restore();
  setInputs();
  updateSound();
  updateNotification();
  render();
})();
