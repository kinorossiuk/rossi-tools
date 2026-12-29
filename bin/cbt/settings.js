'use strict';

// Only the private CBT build provides these reviewed installer templates.
const RossiCBT = (() => {
  const installers = /* INSTALLERS */ null;
  const field = id => document.getElementById(id);
  const host = field('host');
  const address = field('start-url');
  const protocol = field('url-protocol');
  const scheme = /^https?:\/\//i;
  const guide = field('guide');
  const hosts = {
    dex: { name: 'DeX', suffix: 'sh', path: '$HOME/storage/downloads/' },
    mac: { name: 'macOS', suffix: 'command', path: '$HOME/Downloads/' },
    win: { name: 'Windows', suffix: 'cmd', path: '%USERPROFILE%\\Downloads\\' },
  };
  const targets = { chromium: 'Chromium', firefox: 'Firefox', webkit: 'WebKit', android: 'Android', ios: 'iOS' };
  const preference = 'rossi.cbt.automation.host';
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  host.value = /win/i.test(platform) ? 'win' : /^mac/i.test(platform) ? 'mac' : 'dex';
  try {
    const saved = localStorage.getItem(preference);
    if (Object.hasOwn(hosts, saved)) host.value = saved;
  } catch { /* Blocked storage should not prevent editing. */ }

  function splitUrl(value, fallback) {
    const prefix = value.match(scheme)?.[0];
    protocol.value = prefix ? prefix.toLowerCase() : fallback;
    if (prefix) address.value = value.slice(prefix.length);
  }

  function readUrl(draft) {
    splitUrl(address.value.trim(), protocol.value);
    draft.protocol = protocol.value;
    const value = address.value.trim();
    return value ? protocol.value + value : '';
  }

  function validStart(value) {
    // URL() otherwise accepts "https://ftp://..." as a host named "ftp".
    const rest = value.replace(scheme, '');
    return !/^[\\/\s]|^[a-z][a-z\d+.\-]*:(?!\d+(?:[/?#]|$))/i.test(rest);
  }

  function activate(draft) {
    splitUrl(address.value, draft.protocol || 'https://');
    updateHint(draft.config);
  }

  function mode(config) {
    const os = host.value;
    const web = config.tool === 'playwright';
    const target = web ? config.browser : config.platform;
    if (!Object.hasOwn(hosts, os) || !Object.hasOwn(targets, target)) throw new Error('실행 환경을 확인하세요.');
    const remote = !web && (os === 'dex' || (os === 'win' && target === 'ios'));
    const supported = !(web && os === 'dex' && target !== 'chromium');
    return { os, web, target, remote, supported };
  }

  function updateHint(config) {
    const { remote, supported, target } = mode(config);
    const hint = field('host-hint');
    hint.hidden = supported && !remote;
    hint.textContent = !supported ? 'DeX에서 실행하려면 브라우저를 Chromium으로 바꾸세요.'
      : remote && target === 'android' ? '화면은 이 휴대폰에서 고를 수 있습니다. 내려받은 코드를 실행할 때는 별도 Appium 서버가 필요합니다.'
      : remote ? '기본 iOS 실행 가이드는 Mac의 Appium 서버를 사용합니다. 화면을 가져오는 방법은 기기 화면에서 선택을 확인하세요.' : '';
  }

  function installer({ os, target, supported }) {
    if (!supported) return null;
    // Never substitute URLs, steps, device identifiers or other user input.
    const spec = hosts[os];
    const file = 'Rossi-' + spec.name + '-' + target + '.' + spec.suffix;
    const command = (os === 'win' ? '' : 'bash ') + '"' + spec.path + file + '"';
    const body = installers[os].replace('@TARGET@', target);
    return { file, command, content: os === 'win' ? body.replace(/\n/g, '\r\n') : body };
  }

  function setup(config) {
    const selection = mode(config);
    const { os, web, target, remote, supported } = selection;
    const win = os === 'win';
    const android = target === 'android';
    const terminal = win ? '명령 프롬프트(cmd)' : os === 'dex' ? 'Termux' : '터미널';
    for (const button of guide.querySelectorAll('[data-host]')) {
      button.setAttribute('aria-pressed', button.dataset.host === os);
    }
    for (const name of Object.keys(hosts)) field('prepare-' + name).hidden = name !== os;
    field('setup-target').textContent = web ? 'PC 웹 · ' + targets[target]
      : targets[target] + (config.target === 'web' ? ' 모바일 웹' : ' 네이티브 앱');
    field('installer-source').open = false;
    field('setup-source').textContent = '';
    field('setup-download').disabled = !supported;
    field('setup-steps').hidden = !supported;
    field('setup-packages').textContent = !supported ? '이 OS에서는 실행할 수 없습니다.' :
      web ? 'Node.js · Playwright · ' + (os === 'dex' ? 'Termux Chromium' : targets[target])
      : 'Python · Appium 클라이언트' + (os === 'dex' ? ' · OpenSSH' : '')
        + (remote ? '' : ' · Node.js · Appium · ' + (android ? 'UiAutomator2 · JDK 21 · Android SDK' : 'XCUITest'));
    field('setup-note').textContent = !supported ? 'DeX에서는 Chromium만 지원합니다. 가이드를 닫고 브라우저를 변경하거나 다른 실행 OS를 선택하세요.'
      : remote ? '클라이언트 전용입니다. ' + (android ? '별도 컴퓨터' : 'Xcode가 설치된 Mac') + '에서 Appium 서버를 준비하세요.'
      : web && os === 'dex' ? 'Android용 Termux에서 브라우저 창 없이 실행합니다. 결과는 PNG 파일로 확인하세요.'
      : web ? '시나리오 작성과 내장 예시 실행은 설치 없이도 가능합니다.'
      : android ? 'SDK 약관이 표시되면 직접 검토하세요. 기기의 USB 디버깅 허용이 필요합니다.'
      : 'Xcode와 필요한 시뮬레이터를 직접 설치하고 Xcode를 한 번 실행하세요.';
    if (!supported) return;
    const { command, content } = installer(selection);
    field('setup-source').textContent = content;
    field('setup-install').textContent = command;
    field('server-step').hidden = web;
    field('setup-device').textContent = android
      ? 'Android 기기를 서버에 연결하고 USB 디버깅을 승인하거나 에뮬레이터를 켜세요. ' +
        (config.target === 'web' ? '기기의 Chrome과 호환되는 Chromedriver가 필요합니다.' : '설치한 앱의 패키지명과 시작 Activity를 확인하세요.')
      : 'Mac에서 대상 시뮬레이터를 켜거나 실기기의 개발자 모드와 WebDriverAgent 서명을 준비하세요. ' +
        (config.target === 'web' ? 'Safari 웹 검사를 허용하세요.' : '설치한 앱의 Bundle ID를 확인하세요.');
    field('setup-server-info').textContent = remote
      ? '위에서 서버의 OS를 선택해 설치와 서버 시작 절차를 확인한 뒤 다시 돌아오세요. Appium 포트를 외부에 공개하지 마세요.'
      : terminal + '에서 서버를 시작하고 창을 유지하세요. 같은 컴퓨터라면 기본 주소 http://127.0.0.1:4723을 사용하세요. 종료할 때는 Ctrl+C를 누르세요.';
    field('remote-connection').hidden = !remote;
    field('windows-ssh').hidden = !win;
    field('setup-server').parentElement.hidden = remote;
    field('setup-server').textContent = remote ? '' : command + ' server';
    field('run-step').textContent = web ? '02' : '03';
    field('setup-files').textContent = (web ? '저장 형식을 JavaScript로 선택하고 ' : '') +
      '단계를 추가한 뒤 ' + (web ? 'playwright_scenario.js' : 'appium_scenario.py') +
      '를 다운로드하세요. 설치 파일과 같은 폴더에 원래 이름으로 두고 코드를 확인한 다음 ' +
      (web || remote ? '' : '새 ') + terminal + '에서 실행하세요.';
    field('setup-run').textContent = command + ' run';
    field('setup-result').textContent = (web ? '각 단계의 성공 화면은 P_#번호.png, 실패 화면은 F_#번호.png로 ' : '스크린샷 단계에서 screenshot_번호.png로 ') +
      '사용자 홈의 Rossi-Automation/results 폴더에 저장됩니다. 같은 이름의 파일은 덮어씁니다.' +
      (os === 'dex' ? ' Termux에서 cd ~/Rossi-Automation/results 로 이동하세요.' : '');
  }

  function bind(config, download) {
    for (const button of guide.querySelectorAll('[data-copy]')) {
      button.addEventListener('click', async () => {
        const block = field(button.dataset.copy);
        try {
          await navigator.clipboard.writeText(block.textContent);
          button.textContent = '복사됨';
        } catch {
          window.getSelection().selectAllChildren(block);
          button.textContent = '선택됨';
        }
        setTimeout(() => { button.textContent = '복사'; }, 1800);
      });
    }
    protocol.addEventListener('change', () => address.dispatchEvent(new Event('input', { bubbles: true })));
    field('settings').addEventListener('input', event => {
      if (event.target.name === 'browser') updateHint(config());
    });
    host.addEventListener('change', () => {
      try { localStorage.setItem(preference, host.value); } catch { /* Session only. */ }
      updateHint(config());
      if (guide.open) setup(config());
    });
    for (const button of guide.querySelectorAll('[data-host]')) {
      button.addEventListener('click', () => {
        host.value = button.dataset.host;
        host.dispatchEvent(new Event('change'));
      });
    }
    function showGuide(install) {
      const current = config();
      field('setup-guide').hidden = !install;
      field('writing-guide').hidden = install;
      field('setup-page').setAttribute('aria-pressed', install);
      field('writing-page').setAttribute('aria-pressed', !install);
      field('web-guide').hidden = current.tool !== 'playwright';
      field('app-guide').hidden = current.tool === 'playwright';
      field('android-guide').hidden = current.platform !== 'android';
      field('ios-guide').hidden = current.platform !== 'ios';
      if (install) setup(current);
      if (!guide.open) guide.showModal();
      guide.scrollTop = 0;
    }
    for (const id of ['setup-open', 'setup-page']) field(id).addEventListener('click', () => showGuide(true));
    for (const id of ['help', 'writing-page']) field(id).addEventListener('click', () => showGuide(false));
    field('close').addEventListener('click', () => guide.close());
    field('setup-download').addEventListener('click', () => {
      const program = installer(mode(config()));
      if (program) download(program.file, program.content, 'application/octet-stream');
    });
  }

  return { activate, bind, readUrl, validStart };
})();
