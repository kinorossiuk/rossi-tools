const RossiScreen = (() => {
  'use strict';

  const { actions, actionTypes } = RossiScenario;
  const el = name => document.getElementById('screen-' + name);
  const dialog = document.getElementById('screen');
  const image = el('image'), stage = el('stage'), targets = el('targets');
  const choice = el('choice'), action = el('action'), value = el('value');
  let request, options, items, current, connected, pendingFile;

  function feedback(text, error = false) {
    el('status').textContent = text;
    el('status').classList.toggle('error', error);
  }

  function resize(mode = 'fit') {
    const original = mode === 'original';
    stage.dataset.view = mode;
    stage.classList.toggle('original', original);
    const fit = options.device && mode === 'fit' ? el('scroll').clientHeight * image.naturalWidth / image.naturalHeight : image.naturalWidth;
    stage.style.width = Math.min(image.naturalWidth, fit) + 'px';
    el('zoom').setAttribute('aria-pressed', original);
    el('zoom').textContent = original ? (options.device ? '전체 보기' : '너비 맞춤') : '원본 크기';
    el('width').setAttribute('aria-pressed', mode === 'width');
    el('width').textContent = mode === 'width' ? '전체 보기' : '너비 맞춤';
  }
  new ResizeObserver(() => {
    if (options?.device && !stage.hidden && stage.dataset.view === 'fit') resize();
  }).observe(el('scroll'));

  function changeAction() {
    const label = actions[action.value].value;
    value.parentElement.hidden = !label;
    el('label').textContent = label || '';
    value.value = action.value === 'assertText' ? current.text : '';
    feedback('');
  }

  function form() {
    if (options.device) return {
      type: action.value, selectorType: current.selectorType, selector: current.selector, value: value.value,
    };
    const web = options.config.tool === 'playwright';
    const testId = web && current.testId;
    return {
      type: action.value, selectorType: testId ? 'testId' : web ? 'locator' : 'css',
      selector: testId || current.css, value: value.value,
    };
  }

  function select(index, scroll) {
    const button = targets.children[index];
    targets.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    if (scroll) button.scrollIntoView({ block: 'center', inline: 'center' });
    current = items[index];
    choice.value = String(index);
    const web = options.config.tool === 'playwright';
    action.value = current.kind === 'input' ? (web ? 'type' : 'inputText')
      : current.kind === 'click' ? (web ? 'click' : 'tapOn') : (web ? 'screenshot' : 'visible');
    const next = form();
    el('selector').textContent = RossiScenario.selectorTypes(options.config)[next.selectorType] + ' · ' + next.selector;
    el('edit').hidden = false;
    changeAction();
  }

  function render() {
    const { naturalWidth: width, naturalHeight: height } = image;
    stage.style.width = width + 'px';
    targets.replaceChildren(...items.map((item, index) => {
      const button = document.createElement('button');
      button.setAttribute('aria-label', item.title);
      button.setAttribute('aria-pressed', 'false');
      button.title = item.title;
      button.style.left = item.x * 100 / width + '%';
      button.style.top = item.y * 100 / height + '%';
      button.style.width = item.w * 100 / width + '%';
      button.style.height = item.h * 100 / height + '%';
      button.addEventListener('click', () => select(index, false));
      return button;
    }));
    choice.replaceChildren(new Option(items.length ? '대상을 선택하세요' : '선택 가능한 대상 없음', ''),
      ...items.map((item, index) => new Option(item.title, String(index))));
    choice.options[0].disabled = true;
    choice.disabled = !items.length;
    el('info').textContent = width + ' × ' + height + ' · ' + items.length + '개 대상' +
      (height >= 4320 ? ' · 긴 페이지의 상단만 표시합니다.' : '');
    el('message').hidden = true;
    el('width').disabled = el('zoom').disabled = false;
    stage.hidden = false;
    el('scroll').scrollTo(0, 0);
    resize();
    if (!items.length) feedback('선택할 수 있는 요소가 없습니다. 다른 화면을 열거나 접근성 이름과 ID를 확인하세요.', true);
  }

  function clear() {
    request?.abort();
    request = current = connected = pendingFile = null;
    el('import').textContent = 'PNG와 XML 열기';
    items = [];
    stage.hidden = el('edit').hidden = true;
    image.removeAttribute('src');
    targets.replaceChildren();
    choice.replaceChildren();
    choice.disabled = el('width').disabled = el('zoom').disabled = true;
    el('zoom').textContent = '원본 크기';
    el('width').textContent = '너비 맞춤';
    for (const id of ['zoom', 'width']) el(id).setAttribute('aria-pressed', 'false');
    el('selector').textContent = el('info').textContent = value.value = '';
    feedback('');
  }

  function fromFile(xml, tree) {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('외부 참조가 있는 XML은 지원하지 않습니다.');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('화면 XML을 읽지 못했습니다.');
    function walk(node, level) {
      if (level > 200) throw new Error('화면 요소 구조가 너무 깊습니다.');
      tree.enter(node.localName, Object.fromEntries([...node.attributes].map(a => [a.name, a.value])));
      for (const child of node.children) walk(child, level + 1);
      tree.leave();
    }
    walk(doc.documentElement, 0);
    return tree.result();
  }

  function pngSize(header) {
    if (header.byteLength < 24 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
        header.getUint32(12) !== 0x49484452) throw new Error('PNG 캡처를 확인하세요.');
    const width = header.getUint32(16), height = header.getUint32(20);
    if (!width || !height || width > 16384 || height > 16384 || width * height > 32000000) {
      throw new Error('캡처 크기를 확인하세요. 최대 3,200만 화소까지 지원합니다.');
    }
    return { width, height };
  }

  function hierarchy(config, pkg, xml, { width, height }) {
    const android = config.platform === 'android';
    const collector = android ? RossiAndroid.collector(pkg, config.target === 'web') : RossiIOS.collector();
    const tree = fromFile(xml, collector);
    if (android) {
      if (!tree.appPackage || !/^[\w.]+$/.test(tree.appPackage)) {
        throw new Error('휴대폰 기본 화면의 앱과 Android 패키지명을 확인하세요.');
      }
      if (tree.items.some(box => box.x + box.w > width || box.y + box.h > height)) {
        throw new Error('XML의 대상이 캡처 범위를 벗어납니다. 같은 방향의 원본 전체 화면을 사용하세요.');
      }
    }
    return tree;
  }

  async function readPair(files, config) {
    const png = files.find(file => /\.png$/i.test(file.name));
    const xml = files.find(file => /\.xml$/i.test(file.name));
    if (files.length !== 2 || !png || !xml) throw new Error('같은 화면의 PNG와 XML을 한 개씩 함께 선택하세요.');
    if (png.size > 12 * 1024 * 1024 || xml.size > 6 * 1024 * 1024) throw new Error('PNG는 12MB, XML은 6MB까지 지원합니다.');
    const header = new DataView(await png.slice(0, 24).arrayBuffer());
    const size = pngSize(header);
    const tree = hierarchy(config, config.appPackage?.trim(), await xml.text(), size);
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(new Error('캡처 파일을 읽을 수 없습니다.'));
      reader.readAsDataURL(png);
    });
    return { ...tree, image: data };
  }

  async function readConnected(params, signal) {
    const { reader, config } = options;
    const op = params.source || 'web';
    const query = { op };
    if (op === 'ios') query.session = params.session;
    if (op === 'android') query.serial = params.serial;
    const data = await reader.request(query, signal);
    signal.throwIfAborted();
    const invalid = new Error('연결 도구의 화면 데이터를 확인하세요.');
    if (op === 'devices') {
      if (!Array.isArray(data?.devices) || data.devices.length > 100 ||
          data.devices.some(d => typeof d?.label !== 'string' || typeof d.serial !== 'string' ||
            !/^[a-zA-Z0-9][\w.:-]{0,190}$/.test(d.serial))) throw invalid;
      return data;
    }
    if (typeof data?.image !== 'string' || data.image.length > 16 * 1024 * 1024) throw invalid;
    if (op === 'web') {
      if (!data.image.startsWith('/9j/') || !Array.isArray(data.items) || data.items.length > 500 ||
          data.items.some(item => !item || !['click', 'input', 'check'].includes(item.kind)
            || ['x','y','w','h'].some(k => !Number.isFinite(item[k]) || item[k] < 0 || item[k] > 16384)
            || ['title','css','text'].some(k => typeof item[k] !== 'string' || item[k].length > 1024)
            || !item.css || (item.testId !== undefined && typeof item.testId !== 'string'))) throw invalid;
      return data;
    }
    if (typeof data.xml !== 'string' || data.xml.length > 6 * 1024 * 1024) throw invalid;
    const header = Uint8Array.from(atob(data.image.slice(0, 32)), c => c.charCodeAt(0));
    const size = pngSize(new DataView(header.buffer));
    if (op === 'android') {
      if (!/^[\w.]+$/.test(data.appPackage || '') || !/^[\w.$]+$/.test(data.appActivity || '')) throw invalid;
      if (config.target === 'web' && !['com.android.chrome', 'com.chrome.beta', 'org.chromium.chrome'].includes(data.appPackage)) {
        throw new Error('휴대폰의 Chrome에서 대상 웹페이지를 먼저 열어 주세요.');
      }
    }
    return { ...hierarchy(config, data.appPackage, data.xml, size), image: data.image, appActivity: data.appActivity };
  }

  async function fetchScreen(params, signal) {
    if (document.documentElement.dataset.mode === 'offline') throw new Error('화면 연결은 로컬 실행판에서 지원합니다.');
    const response = await fetch('screen', {
      method: 'POST', signal, body: new URLSearchParams(params),
    });
    if (response.status === 401) throw new Error('로그인이 만료됐습니다. JSON을 저장한 뒤 다시 로그인하세요.');
    if (!response.ok) throw new Error((await response.text()).slice(0, 180));
    return response.json();
  }

  async function load(list = false, files = null) {
    clear();
    const job = request = new AbortController();
    const { config, device, ios, reader } = options;
    const serial = el('devices').value;
    const params = ios ? { source: 'ios', session: el('session').value.trim() }
      : device ? { source: list ? 'devices' : 'android', serial, web: config.target === 'web' ? '1' : '0' }
      : { url: new URL(config.url).href, mobile: config.tool === 'appium' ? '1' : '0' };
    el('origin').textContent = ios ? 'iOS' : device ? 'Android' : new URL(params.url).host;
    el('refresh').textContent = device ? '기기 목록 새로고침' : reader ? '현재 화면 다시 가져오기' : '다시 불러오기';
    el('attach').disabled = el('refresh').disabled = el('connect').disabled = el('devices').disabled = true;
    if (list) el('devices').replaceChildren();
    el('message').hidden = false;
    el('message').textContent = list ? '연결된 기기를 찾고 있습니다…' : '화면을 불러오고 있습니다…';
    try {
      if (!list && !files && reader?.target === 'dex' && el('defer').checked) {
        for (let left = 3; left > 0; --left) {
          el('message').textContent = left + '초 뒤에 화면을 읽습니다. 휴대폰에서 대상 앱을 선택하세요.';
          await new Promise(resolve => setTimeout(resolve, 1000));
          if (request !== job || !dialog.open) return;
        }
        el('message').textContent = '휴대폰 화면을 읽고 있습니다…';
      }
      const data = files ? await readPair(files, config) : reader
        ? await readConnected(params, job.signal) : await fetchScreen(params, job.signal);
      if (request !== job) return;
      if (list) {
        const devices = data.devices;
        el('devices').replaceChildren(...devices.map(d => new Option(d.label, d.serial)));
        if (devices.some(d => d.serial === config.udid)) el('devices').value = config.udid;
        el('message').textContent = devices.length
          ? reader?.target === 'dex' ? '휴대폰 기본 화면에 앱을 열고 현재 화면 가져오기를 누르세요. 전환할 시간이 필요하면 3초 후 가져오기를 켜세요.'
          : '기기에서 원하는 화면을 열고 현재 화면 가져오기를 누르세요. 민감한 정보는 미리 닫아 주세요.'
          : '연결된 기기가 없습니다. 도구를 실행한 컴퓨터에서 Android 에뮬레이터를 열거나 USB 디버깅을 허용한 테스트 기기를 연결하세요.';
        return;
      }
      image.src = (device ? 'data:image/png;base64,' : 'data:image/jpeg;base64,') + data.image;
      await image.decode();
      if (request !== job) return;
      if (ios) {
        // XCUITest uses points, while Retina PNGs use physical pixels.
        const sx = image.naturalWidth / data.width, sy = image.naturalHeight / data.height;
        if (Math.abs(sx / sy - 1) > 0.04) throw new Error('캡처와 XML의 화면 비율이 다릅니다. 같은 방향의 전체 화면을 선택하세요.');
        for (const box of data.items) {
          box.x *= sx; box.w *= sx;
          box.y *= sy; box.h *= sy;
        }
      } else if (device) {
        connected = files ? { appPackage: data.appPackage }
          : { udid: reader?.target === 'dex' ? '' : serial, appPackage: data.appPackage, appActivity: data.appActivity };
        el('origin').textContent = data.appPackage;
      }
      // Large targets first so a nested control wins a touch inside its parent.
      items = data.items.sort((a, b) => b.w * b.h - a.w * a.h);
      render();
    } catch (error) {
      if (request !== job) return;
      image.removeAttribute('src');
      el('message').textContent = (error.name === 'Error' && error.message) ||
        (files ? 'PNG와 XML 파일을 읽을 수 없습니다.' : '미리보기 연결을 확인한 후 다시 불러오세요.');
    } finally {
      if (request === job) {
        el('attach').disabled = el('refresh').disabled = false;
        el('connect').disabled = el('devices').disabled = !el('devices').value;
      }
    }
  }

  el('refresh').addEventListener('click', () => load(options.device));
  el('connect').addEventListener('click', () => load());
  el('attach').addEventListener('click', () => {
    if (!el('session').value.trim()) {
      el('session').focus();
      return feedback('Appium 세션 ID를 입력하세요.', true);
    }
    load();
  });
  el('import').addEventListener('click', () => el('files').click());
  el('files').addEventListener('change', () => {
    const files = Array.from(el('files').files);
    el('files').value = '';
    if (!files.length || !options?.device || options.config.target !== 'app') return;
    // Some Android pickers only return one file per visit. Keep at most one
    // pending file and discard it when the dialog closes or a new load starts.
    if (files.length === 1 && /\.(png|xml)$/i.test(files[0].name)) {
      const isPng = file => /\.png$/i.test(file.name);
      if (pendingFile && isPng(files[0]) !== isPng(pendingFile)) files.push(pendingFile);
      else {
        clear();
        el('attach').disabled = el('refresh').disabled = false;
        el('connect').disabled = el('devices').disabled = !el('devices').value;
        pendingFile = files[0];
        const next = isPng(pendingFile) ? 'XML' : 'PNG';
        el('import').textContent = next + ' 열기';
        el('message').hidden = false;
        el('message').textContent = '한 개씩 열고 있습니다. 같은 화면의 ' + next + ' 파일을 선택하세요.';
        return;
      }
    }
    load(false, files);
  });
  el('devices').addEventListener('change', () => {
    clear();
    el('origin').textContent = 'Android';
    el('message').hidden = false;
    el('message').textContent = '선택한 기기에서 현재 화면을 가져오세요.';
  });
  for (const [id, mode] of [['zoom', 'original'], ['width', 'width']]) {
    el(id).addEventListener('click', () => {
      resize(stage.dataset.view === mode ? 'fit' : mode);
      const selected = targets.querySelector('[aria-pressed=true]');
      if (selected) selected.scrollIntoView({ block: 'center', inline: 'center' });
      else el('scroll').scrollTo(0, 0);
    });
  }
  choice.addEventListener('change', () => select(Number(choice.value), true));
  action.addEventListener('change', changeAction);
  el('add').addEventListener('click', () => {
    try {
      const number = options.apply(form(), true, connected);
      if (!number) return;
      feedback(number + '번 단계에 ' + actions[action.value].label + ' 동작을 추가했습니다.');
    } catch (error) {
      feedback(error.message, true);
      if (!value.parentElement.hidden) value.focus();
    }
  });
  el('use').addEventListener('click', () => {
    try {
      if (options.apply(form(), false, connected)) {
        dialog.close();
        document.getElementById('action').focus();
      }
    } catch (error) { feedback(error.message, true); }
  });
  el('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (!dialog.open) { clear(); el('session').value = ''; options = null; }
  });
  function open(context) {
    const ios = context.device && context.config.platform === 'ios';
    const live = Boolean(context.reader) || document.documentElement.dataset.mode === 'local';
    const offline = !context.reader && document.documentElement.dataset.mode === 'offline';
    options = { ...context, ios };
    el('device').hidden = !context.device || ios || offline;
    el('delay').hidden = context.reader?.target !== 'dex';
    el('defer').checked = false;
    el('source').hidden = !context.device || context.config.target !== 'app';
    el('live').hidden = !ios || !live;
    el('live').querySelector('.hint').textContent = context.reader
      ? '이 컴퓨터의 127.0.0.1:4723에서 열어 둔 XCUITest 세션의 화면만 읽습니다.'
      : '이 Mac의 127.0.0.1:4723에서 실행 중인 XCUITest 세션을 사용합니다.';
    el('refresh').hidden = ios || offline;
    el('width').hidden = !context.device;
    el('title').textContent = ios ? 'iOS 화면 미리보기' : offline ? 'Android 화면 미리보기'
      : context.device ? '기기 화면 미리보기' : '화면 미리보기';
    el('explain').textContent = ios
      ? '고유한 접근성 이름으로 선택합니다. 실행할 앱의 Bundle ID와 기기 정보는 직접 확인하세요.'
      : !context.device
      ? '화면을 눌러 대상을 고르세요. 실제 클릭·입력이나 화면 이동은 실행하지 않습니다.'
      : context.config.target === 'web'
        ? '기기의 Chrome에서 웹페이지를 먼저 열어 주세요. 고유한 문구를 선택하면 기기 ID를 적용합니다.'
        : '파일에서 선택하면 앱 패키지명만 적용됩니다. 실행 Activity와 기기 설정을 확인하세요.';
    if (context.reader) {
      el('title').textContent = ios ? 'iOS 화면에서 선택' : context.device
        ? (context.reader.target === 'dex' ? '이 휴대폰 화면에서 선택' : 'Android 화면에서 선택') : '웹페이지에서 선택';
      el('explain').textContent = ios ? '앱의 Bundle ID와 기기 설정은 직접 입력하세요. 화면이 바뀌면 다시 가져오세요.'
        : context.device ? '휴대폰에서 화면을 바꾼 뒤 다시 가져오세요. 테두리를 누르면 단계에 사용할 대상만 선택됩니다.'
        : '새 브라우저 창에서 이동하거나 스크롤한 후 현재 화면을 다시 가져오세요. 테두리를 누르면 대상만 선택됩니다.';
    }
    el('add').hidden = context.editing !== -1;
    el('use').textContent = context.editing === -1 ? '편집기로 가져오기' : (context.editing + 1) + '번 단계 수정에 사용';
    action.replaceChildren(...actionTypes(options.config).filter(type => actions[type].locator)
      .map(type => new Option(actions[type].label, type)));
    dialog.showModal();
    if (ios || offline) {
      clear();
      el('session').value = '';
      el('attach').disabled = false;
      el('origin').textContent = ios ? 'iOS' : 'Android';
      el('message').hidden = false;
      el('message').textContent = (live ? '세션 ID로 현재 화면을 가져오거나 ' : '') +
        '전체 화면 PNG와 ' + (ios ? 'XCUITest' : 'UIAutomator') +
        ' XML을 함께 또는 한 개씩 여세요. 파일은 브라우저에서만 읽습니다.';
    } else load(context.device);
  }
  return { open };
})();
