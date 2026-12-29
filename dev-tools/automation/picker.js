// Only the authenticated CBT build includes the reviewed, downloadable readers.
const RossiPicker = (() => {
  'use strict';

  const downloads = /* READERS */ null;
  const endpoint = 'http://127.0.0.1:8914/rossi-screen/v1';
  const el = id => document.getElementById('pick-' + id);
  const dialog = document.getElementById('pick');
  const host = document.getElementById('host');
  const names = { android: 'Android', dex: '이 휴대폰', ios: 'iOS',
    chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit' };
  let editor, link, pending, web, stopping;

  function summary() {
    const dex = host.value === 'dex';
    el('web').hidden = dex;
    el('hint').textContent = link ? names[link.target] + ' 연결됨 · 화면을 다시 열어 단계를 추가하세요.'
      : dex ? '이 휴대폰의 앱이나 Chrome 화면에서 버튼과 입력칸을 고르세요.'
      : '화면의 버튼이나 입력칸을 누르면 동작과 선택자가 채워집니다.';
    el('stop').hidden = !link;
  }

  function selection() {
    const os = el('host').value;
    const platform = el('platform').value;
    const android = platform !== 'ios';
    const target = web ? el('browser').value : !android ? 'ios' : os === 'dex' ? 'dex' : 'android';
    return { os, target, platform, connected: link?.target === target && link.os === os };
  }

  function instructions(os, target) {
    const win = os === 'win';
    const filename = names[target] + (win ? '.cmd' : '.command');
    const dex = os === 'dex';
    const steps = [];
    let message;
    if (dex) {
      message = '다운로드 폴더에 받은 뒤 같은 휴대폰의 Termux에서 실행하세요.';
      steps.push('처음이라면 Termux에서 termux-setup-storage를 실행하고 파일 접근을 허용하세요. Python과 android-tools가 없으면 설치 안내가 나옵니다.',
        'Wi-Fi에 연결한 뒤 설정 → 개발자 옵션 → 무선 디버깅을 켜세요. 처음에는 “페어링 코드로 기기 페어링”에서 포트와 6자리 코드를 Termux에 입력하세요.',
        '무선 디버깅 기본 화면의 “IP 주소 및 포트”에서 연결용 포트를 확인하세요. 페어링 포트와 다릅니다. 작업이 끝나면 무선 디버깅을 꺼 주세요.');
    } else {
      message = win ? 'ZIP 압축을 풀고 Windows 폴더의 ' + filename + ' 파일을 실행하세요.'
        : '다운로드 폴더에 ZIP 압축을 풀고 터미널에서 아래 명령을 실행하세요.';
      steps.push((win ? 'Windows 11과 WinGet' : 'macOS와 Homebrew') +
        '가 필요합니다. 처음 실행할 때 Python과 필요한 도구를 준비합니다. 설치 안내를 확인하고 진행하세요.');
      if (target === 'android') {
        steps.push('휴대폰의 개발자 옵션에서 USB 디버깅을 켜고 데이터 케이블로 연결하세요. 이 컴퓨터의 디버깅만 승인하세요.',
          '잠금을 해제하고 대상 앱을 여세요. 목록에 기기가 없으면 USB 연결과 ADB 드라이버를 확인하세요. 에뮬레이터도 사용할 수 있습니다.');
      } else if (target === 'ios') {
        steps.push('USB로 연결한 iPhone에서 이 컴퓨터를 신뢰하고 개발자 모드와 서명된 WebDriverAgent를 준비하세요.',
          win ? 'Windows에서 직접 연결하려면 iOS 18 이상 실기기, 호환 XCUITest 드라이버, UDID, OS 버전, 미리 설치했거나 실행 중인 WebDriverAgent가 필요합니다. Mac의 Appium을 로컬 포트에 연결해도 됩니다.'
            : 'Mac에서 Xcode와 XCUITest 드라이버를 준비하세요. 연결한 실기기 또는 시뮬레이터를 사용할 수 있습니다.',
          'Appium Inspector에서 127.0.0.1:4723의 네이티브 앱 세션을 열고 유지하세요. 다음 화면에서 세션 ID를 입력합니다. 연결 도구는 세션을 만들거나 종료하지 않습니다.');
      } else {
        steps.push('연결하면 별도의 ' + names[target] + ' 창에서 시작 주소를 엽니다. 평소 쓰는 브라우저의 로그인 정보는 가져오지 않습니다.',
          '그 창에서 원하는 페이지로 이동하거나 스크롤한 뒤 편집기에서 현재 화면을 다시 가져오세요. 해당 탭의 보이는 영역에서 선택합니다.');
      }
    }
    el('instructions').textContent = message;
    el('steps').replaceChildren(...steps.map(text => {
      const item = document.createElement('li');
      item.textContent = text;
      return item;
    }));
    el('summary').textContent = target === 'dex' ? '처음 연결할 때 · 무선 디버깅 설정'
      : target === 'ios' ? 'iOS 연결 조건과 세션 준비' : '처음 연결할 때';
    el('download-label').textContent = dex ? 'DeX 연결 도구 받기' : 'PC 연결 도구 받기';
    el('command').parentElement.hidden = win;
    el('command').textContent = dex ? 'bash "$HOME/storage/downloads/Rossi-Screen-DeX.sh"'
      : 'bash "$HOME/Downloads/Rossi-Screen/macOS/' + filename + '"';
  }

  function update() {
    const { os, target, connected, platform } = selection();
    const filesOnly = os === 'dex' && target !== 'dex';
    const blocked = Boolean(link && !connected);
    el('desktop').hidden = !web;
    el('mobile').hidden = web;
    el('address').hidden = !web && platform !== 'chrome';
    el('files').hidden = web || platform === 'chrome';
    el('prepare').hidden = el('pair').hidden = Boolean(link) || filesOnly;
    el('paired').hidden = !link;
    el('connection').textContent = link ? names[link.target] + ' 연결됨' : '';
    el('code').value = el('status').textContent = '';
    el('go').hidden = blocked || filesOnly;
    el('go').textContent = web ? (connected ? '웹페이지 보기' : '연결하고 웹페이지 열기')
      : target === 'ios' ? 'iOS 세션 연결하기' : '기기 목록 보기';
    el('next').textContent = filesOnly ? 'DeX에서는 같은 휴대폰의 Android 화면을 연결할 수 있습니다. iOS 캡처 파일은 여기서도 열 수 있습니다.'
      : blocked ? '다른 대상을 사용하려면 현재 연결을 종료한 뒤 새 연결 도구를 실행하세요.'
      : web ? '별도 창에서 페이지를 열고 현재 화면을 읽습니다. 로그인이나 스크롤 후에도 다시 가져올 수 있습니다.'
      : target === 'ios' ? 'Appium Inspector에서 열어 둔 XCUITest 세션 ID를 다음 화면에 입력하세요.'
      : (os === 'dex' ? '휴대폰 기본 화면' : 'USB로 연결한 기기') +
        '에서 ' + (platform === 'chrome' ? 'Chrome의 대상 웹페이지' : '대상 앱') + '를 열고 다음 화면에서 ‘현재 화면 가져오기’를 누르세요.';
    if (!filesOnly) instructions(os, target);
  }

  function open(device) {
    if (stopping) return;
    const current = editor.current();
    web = !device;
    el('title').textContent = web ? '웹페이지에서 선택' : '기기 화면에서 선택';
    el('host').value = host.value;
    el('host').querySelector('[value=dex]').disabled = web;
    el('platform').value = current.platform === 'ios' && current.target === 'app' ? 'ios'
      : current.platform === 'android' && current.target === 'web' ? 'chrome' : 'android';
    const pc = editor.find(RossiScenario.defaults('playwright'));
    el('browser').value = pc.browser;
    el('url').value = (web ? pc : editor.find(RossiScenario.defaults('appium'))).url;
    el('help').open = false;
    el('copy').textContent = '복사';
    update();
    dialog.showModal();
    dialog.scrollTop = 0;
    if (web && !el('url').value) el('url').focus();
  }

  function startUrl() {
    const input = el('url').value.trim();
    const value = /^https?:\/\//i.test(input) ? input : 'https://' + input;
    const result = RossiScenario.validateConfig({ ...RossiScenario.defaults('playwright'), url: value });
    if (result.url === RossiScenario.demoUrl) throw new Error('내장 예시는 ‘예시 실행’으로 확인하세요. 실제 웹 주소를 입력해 주세요.');
    return result.url;
  }

  async function call(code, body, signal, keepalive = false) {
    const timeout = new AbortController();
    const stop = () => timeout.abort();
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, body.op === 'pair' ? 25000 : body.op === 'stop' ? 5000 : 60000);
    let response, data;
    try {
      response = await fetch(endpoint, {
        method: 'POST', mode: 'cors', credentials: 'omit', cache: 'no-store',
        referrerPolicy: 'no-referrer', redirect: 'error', keepalive, signal: timeout.signal,
        headers: { 'Content-Type': 'application/json', 'X-Rossi-Screen': code },
        body: JSON.stringify(body),
      });
      if (Number(response.headers.get('Content-Length')) > 30 * 1024 * 1024) throw new Error();
      data = await response.json();
    } catch {
      throw new Error('연결 도구와 브라우저의 로컬 네트워크 권한을 확인하세요. 연결이 차단되면 Chrome, Edge 또는 Firefox에서 편집기를 여세요. 연결 도구를 다시 실행했다면 기존 연결을 종료한 뒤 새 코드를 입력하세요.');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
    if (!response.ok) {
      if (response.status === 401 || response.status === 410) {
        if (link?.token === code) { link = null; summary(); }
      }
      throw new Error(typeof data?.error === 'string' ? data.error.slice(0, 150) : '연결 도구를 다시 실행하세요.');
    }
    return data;
  }

  async function disconnect(event) {
    if (stopping || !link) return;
    const previous = link;
    stopping = true;
    el('stop').disabled = el('disconnect').disabled = true;
    el('hint').textContent = el('connection').textContent = '연결을 종료하고 있습니다…';
    let stopped = false;
    try {
      const reply = await call(previous.token, { op: 'stop' }, null, event.type === 'pagehide');
      stopped = reply.stopped === true;
    } catch { /* The terminal may have been closed already. */ }
    link = null;
    stopping = false;
    el('stop').disabled = el('disconnect').disabled = false;
    summary();
    if (dialog.open) update();
    if (!stopped) {
      const warning = '연결 종료를 확인하지 못했습니다. 연결 도구 창이 열려 있다면 Ctrl+C로 종료하세요.';
      el('hint').textContent = warning;
      if (dialog.open) el('status').textContent = warning;
    }
  }

  function busy(state) {
    for (const control of el('form').elements) control.disabled = state;
    el('form').setAttribute('aria-busy', state);
  }

  async function submit(event) {
    event.preventDefault();
    if (pending || stopping) return;
    const { os, target, platform, connected } = selection();
    if (link && !connected || os === 'dex' && target !== 'dex') return;
    const job = pending = new AbortController();
    try {
      const url = web || platform === 'chrome' ? startUrl() : null;
      const code = el('code').value;
      if (!connected && !/^\d{8}$/.test(code)) {
        el('code').focus();
        throw new Error('연결 도구 창에 표시된 숫자 8자리를 입력하세요.');
      }
      busy(true);
      el('status').textContent = '이 기기의 연결 도구를 확인하고 있습니다…';
      if (!connected) {
        const pair = await call(code, { op: 'pair', target }, job.signal);
        if (pending !== job) return;
        if (typeof pair?.token !== 'string' || !/^[a-f0-9]{64}$/.test(pair.token)) throw new Error('연결 도구의 응답을 확인하세요.');
        link = { os, target, token: pair.token };
        update();
        summary();
      }
      const current = link;
      if (web) {
        el('status').textContent = '별도 브라우저 창에서 시작 URL을 열고 있습니다…';
        await call(current.token, { op: 'open', url }, job.signal);
        if (pending !== job) return;
      }
      const request = async (params, signal) => {
        if (link !== current) throw new Error('창을 닫고 연결 도구를 다시 연결하세요.');
        const data = await call(current.token, params, signal);
        if (params.op === 'devices' && target === 'dex' && !data.devices?.length) {
          throw new Error('같은 휴대폰의 무선 디버깅 연결을 확인하고 Termux에서 연결 도구를 다시 실행하세요.');
        }
        return data;
      };
      proceed(platform, { request, target, url });
    } catch (error) {
      if (pending === job) {
        if (!link && el('pair').hidden) update();
        el('status').textContent = error.message;
        el('status').scrollIntoView({ block: 'nearest' });
      }
    } finally {
      if (pending === job) { pending = null; busy(false); }
    }
  }

  function proceed(platform, reader) {
    const config = web ? RossiScenario.defaults('playwright')
      : RossiScenario.defaults('appium', platform === 'ios' ? 'ios' : 'android', platform === 'chrome' ? 'web' : 'app');
    if (reader && host.value !== el('host').value) {
      host.value = el('host').value;
      host.dispatchEvent(new Event('change'));
    }
    dialog.close();
    editor.proceed(config, reader);
  }

  function bind(callbacks) {
    editor = callbacks;
    summary();
    host.addEventListener('change', summary);
    el('web').addEventListener('click', () => open(false));
    el('device').addEventListener('click', () => open(true));
    for (const name of ['host', 'platform', 'browser']) el(name).addEventListener('change', update);
    el('download').addEventListener('click', () => {
      const dex = el('host').value === 'dex';
      const data = Uint8Array.from(atob(dex ? downloads.dex : downloads.desktop), c => c.charCodeAt(0));
      editor.download(dex ? 'Rossi-Screen-DeX.sh' : 'Rossi-Screen.zip', data,
        dex ? 'application/octet-stream' : 'application/zip');
    });
    el('copy').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(el('command').textContent);
        el('copy').textContent = '복사됨';
      } catch {
        window.getSelection().selectAllChildren(el('command'));
        el('copy').textContent = '선택됨';
      }
    });
    el('files').addEventListener('click', () => proceed(el('platform').value, null));
    el('form').addEventListener('submit', submit);
    el('close').addEventListener('click', () => dialog.close());
    for (const id of ['stop', 'disconnect']) el(id).addEventListener('click', disconnect);
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      pending?.abort();
      pending = null;
      el('code').value = el('url').value = '';
      busy(false);
    });
    window.addEventListener('pagehide', disconnect);
  }

  return { bind, open };
})();
