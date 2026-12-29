(() => {
  'use strict';

  const { actions, actionTypes, defaults, selectorTypes, validateStep, validate, generate } = RossiScenario;
  const byId = id => document.getElementById(id);
  const mode = document.documentElement.dataset.mode;
  const offline = mode === 'offline';
  const local = mode === 'local';
  const picker = typeof RossiPicker !== 'undefined' ? RossiPicker : null;
  // Recheck a server session after logout. Offline tabs have no session to
  // check and a reload on history restore would discard every draft.
  if (!offline) window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  if (offline || local) {
    byId('mode').textContent = offline ? '오프라인 편집' : '이 컴퓨터에서 실행 중';
    byId('privacy-note').textContent = offline
      ? '시나리오는 이 브라우저에서만 편집합니다.'
      : '웹 미리보기를 요청하면 이 컴퓨터의 Chrome이 입력한 사이트에 접속합니다.';
  }
  if (offline) {
    byId('intro').textContent = '오프라인에서 시나리오를 작성하고 코드를 생성하세요.';
    if (!picker) byId('online-guide').hidden = true;
  }
  const settings = byId('settings');
  const toolButtons = document.querySelectorAll('[data-tool]');
  const steps = byId('steps');
  const drafts = new Map();
  let mobile = defaults('appium');
  let draft;
  let code = '';
  let statusTimer;

  function status(message, error = false) {
    clearTimeout(statusTimer);
    byId('status').textContent = message;
    byId('status').classList.toggle('error', error);
    if (message) statusTimer = setTimeout(() => { byId('status').textContent = ''; }, 4000);
  }

  function key(config) {
    return config.tool === 'playwright' ? config.tool : config.platform + '/' + config.target;
  }

  function targetName(config) {
    if (config.tool === 'playwright') return 'PC 웹';
    return (config.platform === 'android' ? 'Android' : 'iOS') + (config.target === 'web' ? ' 웹' : ' 앱');
  }

  function project() {
    return { version: 1, config: draft.config, steps: draft.steps };
  }

  function setOptions(select, entries) {
    select.replaceChildren(...entries.map(([value, label]) => new Option(label, value)));
  }

  function expandSettings(open) {
    settings.hidden = !open;
    byId('settings-toggle').setAttribute('aria-expanded', open);
    byId('settings-toggle').textContent = open ? '접기' : '펼치기';
  }
  byId('settings-toggle').addEventListener('click', () => expandSettings(settings.hidden));
  for (const button of document.querySelectorAll('[data-jump]')) {
    button.addEventListener('click', () => {
      const panel = byId(button.dataset.jump);
      if (panel === byId('settings-panel')) expandSettings(true);
      if (panel === byId('board')) showCode(false);
      panel.focus({ preventScroll: true });
      panel.scrollIntoView({ block: 'start' });
    });
  }

  function activate(config, replacement) {
    const id = key(config);
    if (replacement || !drafts.has(id)) {
      drafts.set(id, { config, steps: replacement || [], editing: -1, form: {} });
    }
    draft = drafts.get(id);
    const current = draft.config;
    const web = current.tool === 'playwright';
    if (!web) mobile = current;
    expandSettings(true);

    for (const button of toolButtons) button.setAttribute('aria-pressed', button.dataset.tool === current.tool);
    byId('language').textContent = web ? 'JavaScript' : 'Python';
    settings.querySelector('[name=target] option[value=web]').textContent =
      current.platform === 'android' ? '모바일 웹 (Chrome)' : '모바일 웹 (Safari)';
    byId('device-options').hidden = web;
    const iosApp = current.platform === 'ios' && current.target === 'app';
    const androidApp = current.platform === 'android' && current.target === 'app';
    byId('screen-start').hidden = offline || current.target === 'app';
    byId('device-start').hidden = !(iosApp || androidApp || ((!offline || picker) && current.platform === 'android'));
    byId('device-open').textContent = picker ? '화면 가져오기' : iosApp ? 'iOS 화면 미리보기' : offline ? 'Android 화면 미리보기' : '기기 화면 미리보기';
    byId('device-hint').textContent = picker
      ? (iosApp ? '연결한 iPhone의 Appium 세션이나 화면 파일을 사용하세요.'
        : androidApp ? 'Android 기기나 화면 파일에서 대상을 고르세요.' : '기기의 Chrome에서 테스트할 페이지를 여세요.')
      : iosApp
      ? (local ? '이 Mac의 XCUITest 세션 또는 같은 화면의 PNG와 XML을 사용하세요.' : '전체 화면 PNG와 XCUITest XML을 여세요.')
      : offline ? '전체 화면 PNG와 UIAutomator XML을 여세요.'
      : (local ? '이 컴퓨터' : '검증 서버') + '에 연결된 Android 에뮬레이터나 실기기를 선택하세요.';
    byId('screen-button-label').textContent = web ? '화면 미리보기' : '웹 미리보기';
    clearScreenHint();
    byId('device-options').open = Boolean(current.udid || current.platformVersion);
    for (const field of settings.querySelectorAll('[name]')) {
      field.parentElement.hidden = !Object.hasOwn(current, field.name);
      field.value = current[field.name] ?? '';
    }
    setOptions(byId('action'), actionTypes(current).map(type => [type, actions[type].label]));
    setOptions(byId('selector-type'), Object.entries(selectorTypes(current)));
    showForm();
    showCode(false);
    renderSteps();
    byId('file-error').textContent = '';
  }

  for (const button of toolButtons) {
    button.addEventListener('click', () => {
      if (button.dataset.tool !== draft.config.tool) activate(button.dataset.tool === 'appium' ? mobile : defaults('playwright'));
    });
  }

  settings.addEventListener('input', ({ target }) => {
    if (target.name === 'platform' || target.name === 'target') {
      const next = { ...draft.config, [target.name]: target.value };
      activate(defaults('appium', next.platform, next.target));
    } else if (target.name) {
      draft.config[target.name] = target.value;
      if (target.name === 'url') clearScreenHint();
      updateOutput();
    }
  });

  function showForm() {
    const { form, editing } = draft;
    byId('action').value = form.type || actionTypes(draft.config)[0];
    byId('selector-type').value = form.selectorType || Object.keys(selectorTypes(draft.config))[0];
    byId('selector').value = form.selector || '';
    byId('value').value = form.value || '';
    byId('seconds').value = form.seconds ?? '';
    byId('composer-mode').textContent = editing < 0 ? '단계 추가' : (editing + 1) + '번 단계 수정';
    byId('add').textContent = editing < 0 ? '＋ 단계 추가' : '수정 완료';
    byId('cancel').hidden = editing < 0;
    updateFields();
  }

  function updateFields() {
    const type = byId('action').value;
    const action = actions[type];
    const method = byId('selector-type').value;
    byId('selector-type').parentElement.hidden = !action.locator;
    byId('selector').parentElement.hidden = !action.locator;
    byId('seconds').parentElement.hidden = type !== 'wait';
    byId('action-field').classList.toggle('wide', !action.locator && type !== 'wait');
    byId('value').parentElement.hidden = !action.value;
    byId('value-label').textContent = action.value || '';
    byId('selector').placeholder = {
      locator: '#search-button', css: '#search-button', xpath: '//*[@id="search"]',
      testId: 'search-button', text: '검색', accessibility: '검색',
      id: draft.config.target === 'app' ? 'com.example.app:id/search' : 'search',
    }[method];
    const hints = {
      type: '입력란의 기존 내용을 새 값으로 교체합니다.',
      inputText: '기존 내용 뒤에 텍스트를 추가합니다.',
      screenshot: '요소가 보일 때까지 최대 5초 기다린 뒤 화면을 저장합니다.',
      assertText: '요소의 전체 문구와 기대 문구가 일치하는지 확인합니다.',
      wait: '초 단위로 입력하세요. 0.5초는 500밀리초입니다.',
      visible: '요소가 보일 때까지 최대 10초 기다립니다.',
      scrollUntilVisible: '요소가 보일 때까지 아래로 최대 10회 스크롤합니다.',
      takeScreenshot: '실행 폴더에 단계 번호가 붙은 PNG 파일을 저장합니다.',
      back: '이전 화면으로 돌아갑니다.',
    };
    byId('hint').textContent = hints[type] || {
      locator: '개발자 도구에서 복사한 CSS 선택자나 XPath를 붙여 넣으세요.',
      testId: '요소의 data-testid 속성값을 입력하세요.',
      text: '화면에 표시된 문구 전체를 입력하세요.',
    }[method] || 'Appium Inspector에서 확인한 값을 입력하세요.';
    byId('error').hidden = true;
  }

  function readForm() {
    return {
      type: byId('action').value, selectorType: byId('selector-type').value,
      selector: byId('selector').value, value: byId('value').value, seconds: byId('seconds').value,
    };
  }

  function clearScreenHint() {
    byId('screen-hint').textContent = (local ? '이 컴퓨터' : '검증 서버') + (draft.config.tool === 'playwright'
      ? '의 Chrome에서 공개 페이지의 버튼과 입력칸을 찾습니다.'
      : '의 Chrome에서 모바일 너비로 봅니다. 실제 기기 화면과 다를 수 있습니다.');
    byId('screen-hint').classList.remove('error');
  }

  byId('screen-open').addEventListener('click', () => openScreen(false));
  byId('device-open').addEventListener('click', () => picker ? picker.open(true) : openScreen(true));

  picker?.bind({
    current: () => draft.config,
    find(config) {
      return drafts.get(key(config))?.config || config;
    },
    download,
    proceed(config, reader) {
      // Real captures always go to the work draft, even during a practice run.
      if (drafts.get(key(config)) !== draft) activate(config);
      if (reader?.url) {
        const change = (name, value) => {
          const field = settings.querySelector('[name="' + name + '"]');
          field.value = value;
          field.dispatchEvent(new Event('input', { bubbles: true }));
        };
        if (config.tool === 'playwright') change('browser', reader.target);
        change('url', reader.url);
      }
      openScreen(config.tool === 'appium', reader);
    },
  });

  function openScreen(device, reader = null) {
    const url = draft.config.url?.trim();
    let address;
    try { address = new URL(url); } catch {}
    if (!device && (!/^https?:\/\//i.test(url) || !address || address.username || address.password)) {
      byId('screen-hint').textContent = '시작 URL에 계정 정보가 없는 HTTP(S) 주소를 입력하세요.';
      byId('screen-hint').classList.add('error');
      settings.querySelector('[name=url]').focus();
      return;
    }
    clearScreenHint();
    const owner = draft;
    RossiScreen.open({
      config: draft.config, editing: draft.editing, device, reader,
      apply(form, add, connected) {
        if (owner !== draft || draft.config.url?.trim() !== url) throw new Error('시작 화면을 다시 불러오세요.');
        const step = add ? validateStep(draft.config, form) : null;
        if (connected) {
          const config = draft.config;
          // An offline pair identifies an Android package, never a specific
          // device or its launch activity. Preserve manually supplied values.
          const changeApp = config.target === 'app' && config.appPackage !== connected.appPackage;
          if (((connected.udid && config.udid && config.udid !== connected.udid) || (changeApp && config.appPackage)) &&
              !window.confirm('실행 환경을 선택한 기기와 앱으로 변경할까요?')) return false;
          const fields = connected.udid ? { udid: connected.udid } : {};
          if (config.target === 'app') {
            fields.appPackage = connected.appPackage;
            if (connected.appActivity && (changeApp || !config.appActivity)) fields.appActivity = connected.appActivity;
          }
          for (const [name, entry] of Object.entries(fields)) {
            config[name] = entry;
            settings.querySelector('[name="' + name + '"]').value = entry;
          }
          updateOutput();
        }
        if (add) {
          draft.steps.push(step);
          showCode(false);
          renderSteps();
          steps.scrollTop = steps.scrollHeight;
          return draft.steps.length;
        }
        draft.form = form;
        showForm();
        return true;
      },
    });
  }

  byId('composer').addEventListener('input', () => {
    draft.form = readForm();
    updateFields();
  });

  function stopEditing() {
    draft.editing = -1;
    draft.form = draft.pending;
    delete draft.pending;
    showForm();
    renderSteps();
  }

  byId('cancel').addEventListener('click', stopEditing);
  byId('composer').addEventListener('submit', event => {
    event.preventDefault();
    let step;
    try { step = validateStep(draft.config, readForm()); }
    catch (error) {
      byId('error').textContent = error.message;
      byId('error').hidden = false;
      return;
    }
    if (draft.editing < 0) {
      draft.steps.push(step);
      draft.form = { type: step.type, selectorType: byId('selector-type').value };
      showForm();
      renderSteps();
      steps.scrollTop = steps.scrollHeight;
      status(draft.steps.length + '번 단계를 추가했습니다.');
    } else {
      draft.steps[draft.editing] = step;
      stopEditing();
      status('단계를 수정했습니다.');
    }
  });

  function renderSteps() {
    const methods = selectorTypes(draft.config);
    const rows = draft.steps.map((step, index) => {
      const row = byId('step').content.firstElementChild.cloneNode(true);
      const number = index + 1;
      row.dataset.index = index;
      row.classList.toggle('editing', draft.editing === index);
      row.querySelector('.number').textContent = String(number).padStart(2, '0');
      const edit = row.querySelector('.edit');
      edit.querySelector('strong').textContent = actions[step.type].label;
      const target = step.selector ? methods[step.selectorType] + ' · ' + step.selector : '';
      const summary = step.type === 'wait' ? step.seconds + '초' : target + (step.value ? ' → ' + step.value : '');
      edit.querySelector('span').textContent = summary;
      edit.setAttribute('aria-description', actions[step.type].label + ' ' + summary);
      edit.title = '수정';
      for (const button of row.querySelectorAll('button')) {
        const command = button.dataset.command;
        button.setAttribute('aria-label', number + '번 단계 ' + button.title);
        button.disabled = draft.editing !== -1 || (command === 'up' && index === 0)
          || (command === 'down' && index === draft.steps.length - 1);
      }
      return row;
    });
    steps.replaceChildren(...rows);
    byId('count').textContent = rows.length;
    byId('jump-count').textContent = rows.length;
    byId('empty').hidden = rows.length !== 0;
    updateOutput();
  }

  steps.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const index = Number(button.closest('li').dataset.index);
    const command = button.dataset.command;
    const list = draft.steps;
    let focus = index;
    if (command === 'edit') {
      draft.pending = draft.form;
      draft.form = { ...list[index] };
      draft.editing = index;
      showForm();
      byId('action').focus({ preventScroll: true });
      byId('composer-panel').scrollIntoView({ block: 'nearest' });
    } else if (command === 'remove') {
      list.splice(index, 1);
      focus = Math.min(index, list.length - 1);
    } else if (command === 'duplicate') {
      list.splice(index + 1, 0, { ...list[index] });
      focus++;
    } else {
      focus += command === 'up' ? -1 : 1;
      [list[index], list[focus]] = [list[focus], list[index]];
    }
    renderSteps();
    if (command !== 'edit') {
      const row = steps.children[focus];
      const next = row?.querySelector('[data-command="' + command + '"]:enabled') || row?.querySelector('.edit');
      (next || byId('action')).focus();
    }
  });

  function showCode(enabled) {
    byId('sequence').setAttribute('aria-pressed', !enabled);
    byId('preview').setAttribute('aria-pressed', enabled);
    byId('flow').hidden = enabled;
    byId('code').hidden = !enabled;
  }

  byId('sequence').addEventListener('click', () => showCode(false));
  byId('preview').addEventListener('click', () => showCode(true));
  byId('try-demo').addEventListener('click', () => RossiDemo.run(project()));

  function extension() {
    return draft.config.format || 'py';
  }

  function updateOutput() {
    status('');
    byId('file-error').textContent = '';
    const config = draft.config;
    const app = config.target === 'app';
    let demo = false;
    try { demo = !app && new URL(config.url).href === RossiScenario.demoUrl; } catch {}
    byId('start-label').textContent = app ? '앱 실행' : '웹 열기';
    byId('destination').textContent = app ? config.appPackage || config.bundleId || '앱 정보를 입력하세요'
      : demo ? '내장 예시 · 주문 조회' : config.url || '시작 URL을 입력하세요';
    byId('download-label').textContent = '.' + extension() + ' 다운로드';
    code = '';
    let message;
    if (draft.editing !== -1) message = '단계 수정을 완료하거나 취소하세요.';
    else if (!draft.steps.length) message = '단계를 추가하면 코드가 생성됩니다.';
    else {
      try { code = generate(project()); }
      catch (error) { message = error.message; }
    }
    byId('code').textContent = code || message;
    byId('ready').textContent = message || (config.tool === 'playwright'
      ? '각 단계의 성공·실패 화면을 PNG로 저장합니다.' : '스크린샷 저장 단계에서만 화면을 캡처합니다.');
    byId('ready').classList.toggle('error', !code && draft.steps.length > 0);
    for (const id of ['save', 'copy', 'download']) byId(id).disabled = !code;
    byId('try-demo').hidden = !code || config.tool !== 'playwright' || !demo;
  }

  function download(filename, content, type) {
    const link = document.createElement('a');
    link.download = filename;
    link.href = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }));
    document.body.appendChild(link);
    try { link.click(); }
    finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }
  }

  byId('download').addEventListener('click', () => {
    download(draft.config.tool + '_scenario.' + extension(), code, 'text/plain');
  });

  const jsonText = () => JSON.stringify(validate(project()), null, 2) + '\n';
  byId('save').addEventListener('click', () => {
    download('rossi-' + key(draft.config).replace('/', '-') + '.json', jsonText(), 'application/json');
    status('JSON 다운로드를 요청했습니다. 파일이 없으면 JSON 텍스트를 복사하세요.');
  });

  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || document.querySelector('dialog[open]')) return;
    if (event.key.toLowerCase() === 's' || event.code === 'KeyS') {
      event.preventDefault();
      if (event.repeat) return;
      if (code) byId('save').click();
      else {
        if (draft.editing === -1) expandSettings(true);
        byId('file-error').textContent = 'JSON을 저장할 수 없습니다. ' + byId('ready').textContent;
        byId('file-error').scrollIntoView({ block: 'nearest' });
      }
    } else if (event.key === 'Enter' && byId('composer').contains(event.target)) {
      event.preventDefault();
      if (!event.repeat) byId('composer').requestSubmit();
    }
  });

  byId('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code);
      status('코드를 복사했습니다.');
    } catch {
      showCode(true);
      byId('code').focus();
      window.getSelection().selectAllChildren(byId('code'));
      status('클립보드 접근이 차단됐습니다. 선택된 코드를 직접 복사하세요.', true);
    }
  });

  function canReplace(config, description) {
    const previous = drafts.get(key(config));
    if (!previous) return true;
    const original = defaults(config.tool, config.platform, config.target);
    const changed = Object.keys(original).some(field => previous.config[field] !== original[field]);
    return (!changed && !previous.steps.length && !Object.keys(previous.form).length)
      || window.confirm(targetName(config) + ' 작성 내용을 ' + description + ' 다른 대상의 내용은 유지됩니다.');
  }

  function importJson(text) {
    const imported = validate(JSON.parse(text.replace(/^\uFEFF/, '')));
    if (!canReplace(imported.config, '불러온 시나리오로 바꿀까요?')) return false;
    activate(imported.config, imported.steps);
    status(targetName(imported.config) + ' 시나리오를 불러왔습니다.');
    return true;
  }
  function importError(error) {
    return error instanceof SyntaxError ? 'JSON 형식을 확인하세요.' : error.message;
  }

  const transfer = byId('json-dialog'), text = byId('json-text'), notice = byId('json-status');
  function transferNotice(message, error = false) {
    notice.textContent = message;
    notice.classList.toggle('error', error);
  }
  byId('transfer').addEventListener('click', () => {
    text.value = code ? jsonText() : '';
    transferNotice(code ? '현재 대상의 설정과 실행 순서가 들어 있습니다.' : '기존 시나리오를 붙여넣어 열 수 있습니다.');
    transfer.showModal();
    text.focus();
    text.select();
  });
  byId('json-close').addEventListener('click', () => transfer.close());
  transfer.addEventListener('close', () => {
    if (!transfer.open) text.value = notice.textContent = '';
  });
  text.addEventListener('input', () => transferNotice(''));
  byId('json-copy').addEventListener('click', async () => {
    if (!text.value.trim()) return transferNotice('복사할 내용이 없습니다.', true);
    try {
      await navigator.clipboard.writeText(text.value);
      transferNotice('텍스트를 복사했습니다.');
    } catch {
      if (!transfer.open) return;
      text.focus();
      text.select();
      transferNotice('선택된 텍스트를 Ctrl+C 또는 길게 눌러 복사하세요.', true);
    }
  });
  byId('json-load').addEventListener('click', () => {
    try { if (importJson(text.value)) transfer.close(); }
    catch (error) { transferNotice(importError(error), true); }
  });

  byId('open').addEventListener('click', () => {
    byId('file-error').textContent = '';
    byId('file').click();
  });
  byId('file').addEventListener('change', async event => {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = '';
    try {
      importJson(await file.text());
    } catch (error) {
      byId('file-error').textContent = importError(error);
    }
  });

  byId('reset').addEventListener('click', () => {
    const config = draft.config;
    if (canReplace(config, '초기화할까요?')) {
      activate(defaults(config.tool, config.platform, config.target), []);
    }
  });

  function exampleSteps(config) {
    let example;
    if (config.target === 'app') {
      if (config.platform === 'android') {
        config.appPackage = 'com.example.shop';
        config.appActivity = '.MainActivity';
      } else config.bundleId = 'com.example.shop';
      example = [
        { type: 'inputText', selectorType: 'accessibility', selector: '주문번호', value: 'QA-1024' },
        { type: 'tapOn', selectorType: 'accessibility', selector: '조회' },
        { type: 'visible', selectorType: 'accessibility', selector: '주문 상세' },
        { type: 'takeScreenshot' },
      ];
    } else {
      config.url = RossiScenario.demoUrl;
      example = config.tool === 'playwright' ? [
        { type: 'type', selectorType: 'locator', selector: '#order', value: 'QA-1024' },
        { type: 'click', selectorType: 'testId', selector: 'lookup' },
        { type: 'assertText', selectorType: 'locator', selector: '#status', value: RossiScenario.demoSuccess },
      ] : [
        { type: 'visible', selectorType: 'css', selector: 'h1' },
        { type: 'visible', selectorType: 'text', selector: '주문 조회' },
        { type: 'takeScreenshot' },
      ];
    }
    return example;
  }

  // Use the selected platform and reviewed example only. Never copy a user's
  // device ID, application identifiers, selectors, input values or URLs.
  const ai = byId('ai-dialog'), needs = byId('ai-needs'), prompt = byId('ai-prompt');
  const copyPrompt = byId('ai-copy'), info = byId('ai-info');
  function sampleProject() {
    const { tool, platform, target } = draft.config;
    const config = defaults(tool, platform, target);
    return { version: 1, config, steps: exampleSteps(config) };
  }
  function preparePrompt() {
    const sample = sampleProject();
    const types = actionTypes(sample.config).map(type => {
      const fields = actions[type];
      return type + (fields.locator ? ' + selectorType, selector' : '')
        + (fields.value ? ' + value' : type === 'wait' ? ' + seconds' : '');
    });
    info.textContent = targetName(sample.config) + ' 예시 형식을 사용합니다. 현재 작업 내용은 포함하지 않습니다.';
    copyPrompt.disabled = !needs.value.trim();
    prompt.value = copyPrompt.disabled ? '' : [
      '아래 요구사항을 ROSSI 시나리오 JSON으로 작성해 줘. 코드 블록과 설명 없이 JSON만 반환해.',
      '예시의 도구와 플랫폼을 유지하고, 비밀값은 포함하지 마.',
      '사용 가능한 동작과 필드', types.join('\n'),
      'selectorType 허용값', Object.keys(selectorTypes(sample.config)).join(', '),
      '구조 예시', JSON.stringify(sample, null, 2), '요구사항', needs.value.trim(),
    ].join('\n');
  }
  byId('ai-draft').onclick = () => { preparePrompt(); ai.showModal(); };
  byId('ai-close').onclick = () => ai.close();
  needs.oninput = preparePrompt;
  copyPrompt.onclick = async () => {
    try {
      await navigator.clipboard.writeText(prompt.value);
      info.textContent = '복사했습니다. AI에서 받은 JSON은 결과 가져오기로 여세요.';
    } catch {
      prompt.select();
      info.textContent = '선택된 내용을 직접 복사하세요.';
    }
  };
  function reviewResult(value) {
    ai.close();
    text.value = value;
    transferNotice('JSON을 확인한 뒤 편집기로 여세요. 실행 전에 주소와 단계를 검토하세요.');
    transfer.showModal();
    text.focus();
  }
  byId('ai-sample').onclick = () => reviewResult(JSON.stringify(sampleProject(), null, 2));
  byId('ai-result').onclick = () => reviewResult('');

  byId('example').addEventListener('click', () => {
    const config = { ...draft.config };
    if (!canReplace(config, '예시로 바꿀까요?')) return;
    const example = exampleSteps(config);
    activate(config, example);
    status(config.target === 'app' ? '예시 앱 정보와 선택자를 실제 앱에 맞게 변경하세요.'
      : config.tool === 'playwright' ? '예시 실행을 눌러 이 창에서 주문 조회를 시험해 보세요.' : '예시를 불러왔습니다. 단계 이름을 눌러 수정해 보세요.');
  });

  byId('help').addEventListener('click', () => {
    const { tool, browser, platform } = draft.config;
    const web = tool === 'playwright';
    byId('web-guide').hidden = !web;
    byId('app-guide').hidden = web;
    byId('web-commands').textContent = 'npm install playwright\nnpx playwright install ' + browser + '\nnode playwright_scenario.js';
    byId('android-guide').hidden = platform !== 'android';
    byId('ios-guide').hidden = platform !== 'ios';
    byId('app-commands').textContent = 'python -m pip install Appium-Python-Client\nnpm install -g appium\nappium driver install '
      + (platform === 'android' ? 'uiautomator2' : 'xcuitest') + '\nappium --address 127.0.0.1';
    byId('guide').showModal();
  });
  byId('close').addEventListener('click', () => byId('guide').close());

  activate(defaults('playwright'));
})();
