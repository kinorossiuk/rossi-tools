(() => {
  'use strict';
  const M = ApiModel;
  const vault = ApiLibrary;
  const { $, el, container, button, input, label, toast, showError, ask, table } = ApiUI;
  const browser = document.body.dataset.mode === 'browser';
  const transport = browser ? ApiBrowser : ApiLocal;
  const examples = browser ? [] : transport.examples(location.origin).map((request, i) => ({ request, id: 'demo-' + i }));
  const tabs = [], history = [];
  const temporary = { requests: [], environments: [] };
  let stored = { requests: [], environments: [] };
  let tab, currentEnv = '', showingHistory = false, displayed = '';
  const environments = () => [...stored.environments, ...temporary.environments];
  const variables = () => environments().find(e => e.id === currentEnv)?.vars || [];
  const requests = () => [...stored.requests, ...temporary.requests];
  const shortName = r => r.name.trim() || '새 요청';
  const caution = text => el('p', text, 'caution');
  const paragraph = text => el('p', text);
  const pressed = (node, active) => node.setAttribute('aria-pressed', String(active));
  const verb = method => {
    const badge = el('span', method, 'verb');
    badge.dataset.verb = method;
    return badge;
  };

  function menu(open) {
    document.body.classList.toggle('nav-open', open);
    $('shade').hidden = !open;
    $('menu').setAttribute('aria-expanded', String(open));
    if (open) $('new').focus();
  }
  $('menu').onclick = () => menu(true);
  $('shade').onclick = () => menu(false);
  function expand(open) {
    $('studio').classList.toggle('expanded', open);
    pressed($('expand'), open);
    const title = open ? '요청 편집기로 돌아가기' : '응답 크게 보기';
    $('expand').title = title;
    $('expand').setAttribute('aria-label', title);
  }
  $('expand').onclick = () => expand(!$('studio').classList.contains('expanded'));

  function renderTabs() {
    $('tabs').replaceChildren();
    for (const t of tabs) {
      const name = shortName(t.request);
      const b = button('', () => select(t), t.dirty ? 'modified' : '');
      b.append(verb(t.request.method), el('span', name + (t.job ? ' · 전송 중' : ''), 'label'));
      b.title = name;
      pressed(b, t === tab);
      const close = button('×', () => closeTab(t), 'icon', name + ' 닫기');
      close.disabled = !!t.job;
      $('tabs').append(container(t === tab ? 'tab current' : 'tab', b, close));
    }
    $('tabs').querySelector('.current')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }
  function openRequest(request = {}, source = '', dirty = false, envId = currentEnv) {
    const old = source && tabs.find(t => t.source === source);
    if (old) return select(old);
    const t = { request: M.normalize(request), source, envId, dirty, pane: 'params', view: 'pretty', results: [] };
    if (browser && source && tabs.length === 1 && !tab.source && !tab.dirty && !tab.job && !tab.request.url) tabs.pop();
    tabs.push(t);
    select(t);
  }
  async function closeTab(t) {
    if (t.job) return;
    if (t.dirty && !await ask('변경 내용 버리기', [paragraph(shortName(t.request) + '에서 저장하지 않은 변경 사항이 사라집니다.')], '탭 닫기')) return;
    const i = tabs.indexOf(t);
    tabs.splice(i, 1);
    if (!tabs.length) openRequest();
    else if (t === tab) select(tabs[Math.min(i, tabs.length - 1)]);
    else renderTabs();
  }
  function select(t) {
    tab = t;
    if (browser) {
      currentEnv = environments().some(e => e.id === t.envId) ? t.envId : '';
      renderEnvs();
    }
    menu(false);
    expand(false);
    const r = t.request;
    for (const field of ['method', 'name', 'url', 'timeout']) $(field).value = r[field];
    for (const key of Object.keys(r.auth)) $('auth-' + key).value = r.auth[key];
    $('body-type').value = r.mode;
    $('raw').value = r.body;
    renderTabs();
    sidebar();
    renderAuth();
    renderBody();
    for (const kind of ['params', 'headers', 'checks', 'form']) renderRows(kind);
    pane(t.pane);
    badges();
    renderResponse();
  }
  $('new').onclick = $('new-tab').onclick = () => { openRequest(); $('url').focus(); };

  function pane(key) {
    tab.pane = key;
    for (const b of document.querySelectorAll('[data-pane]')) {
      const selected = b.dataset.pane === key;
      pressed(b, selected);
      $(b.dataset.pane).hidden = !selected;
    }
    $('request-detail').scrollTop = 0;
  }
  for (const b of document.querySelectorAll('[data-pane]')) b.onclick = () => pane(b.dataset.pane);
  function bindings(r, env) {
    const names = ApiShare.activeReferences(r);
    const ready = new Set(M.active(env).filter(v => v.value !== '').map(v => v.key));
    return { names, missing: names.filter(key => !ready.has(key)) };
  }
  function badges() {
    const r = tab.request;
    const counts = { params: M.active(r.params).length, headers: M.active(r.headers).length,
      auth: r.auth.type !== 'none' ? 1 : 0, body: r.mode !== 'none' && !M.noBody(r.method) ? 1 : 0,
      checks: M.active(r.checks).length };
    for (const [id, count] of Object.entries(counts)) {
      document.querySelector('[data-pane=' + id + '] small').textContent = count || '';
    }
    if (browser) {
      const { names, missing } = bindings(r, variables());
      const node = $('bindings');
      node.hidden = !names.length;
      node.classList.toggle('incomplete', !!missing.length);
      const fields = missing.length ? missing : names;
      node.textContent = (missing.length ? '변수 값 입력' : '변수 수정') + '  ·  ' + fields.slice(0, 4).join(', ') +
        (fields.length > 4 ? ' 외 ' + (fields.length - 4) + '개' : '');
    }
  }
  function changed(kind) {
    if (!tab.dirty || ['name', 'method'].includes(kind)) {
      tab.dirty = true;
      renderTabs();
    }
    badges();
    if (kind === 'checks') {
      if (tab.response) {
        tab.results = M.evaluate(tab.request.checks, tab.response, tab.sentVars);
        renderResponse();
      }
    } else if (kind !== 'name') {
      if (tab.job) tab.job.edited = true;
      if (tab.response || tab.problem) {
        tab.response = tab.problem = null;
        renderResponse();
      }
    }
  }
  function renderRows(kind) {
    const r = tab.request;
    table($(kind), kind, r[kind], () => {
      if (kind === 'params') $('url').value = r.url = M.joinURL(r.url, r.params);
      changed(kind);
    });
  }
  function renderAuth() {
    const a = tab.request.auth;
    for (const key of ['user', 'password', 'name', 'place', 'token']) {
      const show = key === 'token' ? ['bearer', 'key'].includes(a.type)
        : a.type === (['user', 'password'].includes(key) ? 'basic' : 'key');
      $('auth-' + key).parentElement.hidden = !show;
    }
  }
  function renderBody() {
    const r = tab.request;
    const disabled = M.noBody(r.method);
    $('method').dataset.verb = r.method;
    $('body-type').disabled = disabled;
    $('format').hidden = disabled || r.mode !== 'json';
    $('raw').hidden = disabled || !['json', 'raw'].includes(r.mode);
    $('form').hidden = disabled || r.mode !== 'form';
    $('body-hint').textContent = disabled ? r.method + ' 요청에는 본문을 보내지 않습니다.'
      : r.mode === 'none' ? '형식을 선택해 본문을 추가하세요.' : 'Content-Type은 형식에 따라 자동으로 설정됩니다.';
  }
  for (const key of M.methods) $('method').add(new Option(key, key));
  for (const id of ['name', 'method', 'url', 'timeout']) {
    $(id).oninput = () => {
      const r = tab.request;
      r[id] = id === 'timeout' ? Number($(id).value) : $(id).value;
      if (id === 'url') {
        r.params = [...M.splitURL(r.url), ...r.params.filter(p => !p.on)];
        renderRows('params');
      }
      if (id === 'method') renderBody();
      changed(id);
    };
  }
  for (const key of Object.keys(M.normalize().auth)) {
    $('auth-' + key).oninput = e => {
      tab.request.auth[key] = e.target.value;
      if (key === 'type') renderAuth();
      changed('auth');
    };
  }
  $('body-type').oninput = () => {
    tab.request.mode = $('body-type').value;
    renderBody();
    changed('body');
  };
  $('raw').oninput = () => {
    tab.request.body = $('raw').value;
    changed('body');
  };
  $('format').onclick = () => {
    try {
      $('raw').value = ApiUI.format($('raw').value);
      $('raw').oninput();
    } catch { toast('JSON 문법을 확인하세요. 값 자리에 변수가 있으면 정리할 수 없습니다.', true); }
  };


  function view(key) {
    tab.view = key;
    for (const b of document.querySelectorAll('[data-result]')) pressed(b, b.dataset.result === key);
    displayed = ApiUI.output(key, tab.response, tab.results);
  }
  for (const b of document.querySelectorAll('[data-result]')) b.onclick = () => view(b.dataset.result);
  $('copy').onclick = () => ApiUI.copy(displayed).catch(showError);
  $('response-download').onclick = () => {
    const body = tab.response.body;
    let ext = 'txt';
    try { JSON.parse(body); ext = 'json'; } catch {}
    ApiUI.download('response-' + tab.response.status + '.' + ext, body);
  };
  function renderResponse() {
    const { response, job, results, problem } = tab;
    $('quick-actions').hidden = !browser || !!(response || job || problem);
    $('abort').hidden = !job;
    $('send').hidden = !!job;
    $('empty').hidden = !!response;
    $('result').hidden = !response;
    const metrics = $('metrics');
    metrics.replaceChildren();
    $('respondent').hidden = !response;
    if (!response) {
      displayed = '';
      $('output').replaceChildren();
      const sample = tab.source.startsWith('demo-') && !tab.dirty;
      $('empty').classList.toggle('problem', !!problem);
      $('empty-title').textContent = problem ? '요청을 확인하세요' : job ? '응답을 기다리고 있습니다'
        : sample ? '전송을 눌러 첫 응답을 확인하세요' : '요청을 보내면 응답이 여기에 표시됩니다';
      $('empty-detail').textContent = problem || (job ? '전송을 취소해도 서버에서는 처리될 수 있습니다.'
        : sample ? '이 기기에서만 실행하는 예제입니다. 실제 주문 데이터는 바뀌지 않습니다.'
          : '전송 단축키  Ctrl + Enter  ·  Mac은 ⌘ + Enter');
      return;
    }
    $('respondent').textContent = $('respondent').title = tab.destination;
    const { status, reason, ms, bytes } = response;
    const size = bytes < 1024 ? bytes + ' B' : bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB'
      : (bytes / 1048576).toFixed(2) + ' MB';
    metrics.append(el('b', status + ' ' + reason.slice(0, 45), status >= 400 ? 'bad' : status >= 300 ? '' : 'good'),
      el('span', ms + ' ms'), el('span', size));
    if (results.length) {
      const passed = results.filter(x => x.pass).length;
      const good = passed === results.length;
      const text = '검증 ' + passed + '/' + results.length + (good ? ' 통과' : ' · 실패 ' + (results.length - passed));
      metrics.append(button(text, () => view('checks'), 'review ' + (good ? 'good' : 'bad')));
    }
    if (tab.edited) metrics.append(el('span', '편집 전 응답', 'danger'));
    view(tab.view);
  }

  async function send() {
    const t = tab;
    if (t.job || $('modal').open) return;
    const env = structuredClone(variables());
    const envId = currentEnv;
    const envName = environments().find(e => e.id === envId)?.name;
    const request = structuredClone(t.request);
    const job = { controller: new AbortController(), id: M.uid() };
    t.job = job;
    t.problem = t.response = null;
    t.edited = false;
    renderResponse();
    renderTabs();
    try {
      if (browser) {
        const { missing } = bindings(request, env);
        if (missing.length) throw Error('주소 아래의 변수 값 입력에서 ' + missing.slice(0, 4).join(', ') + ' 값을 채워 주세요.');
      }
      const data = { ...M.build(request, env), id: job.id };
      const origin = new URL(data.url).origin;
      const destination = (envName && request.url.includes('{{') ? envName + ' · ' : '') + origin;
      let result = await transport.send(data, job.controller.signal);
      if (result.confirm) {
        const origin = result.confirm;
        const warning = origin.startsWith('http:') ? 'HTTP 통신은 암호화되지 않습니다. 비밀번호나 토큰을 전송하기 전에 확인하세요.'
          : '회사에서 허용한 대상인지 확인하세요.';
        const allow = await ask('처음 연결하는 서버', [
          el('strong', request.method + '   ' + origin),
          paragraph(browser ? '이 브라우저에서 위 주소로 직접 보냅니다. 이 창에서 같은 서버와 포트로 다시 보낼 때는 묻지 않습니다.'
            : '이 기기에서 위 주소로 요청을 보냅니다. 로그인 세션이 끝날 때까지 같은 서버와 포트에 대한 전송을 허용합니다.'),
          caution(warning),
        ], '허용하고 전송');
        if (!allow || job.cancelled) {
          t.problem = '연결을 승인하지 않아 요청을 보내지 않았습니다.';
          return;
        }
        result = await transport.send({ ...data, approve: origin }, job.controller.signal);
      }
      if (job.cancelled) return;
      t.sentVars = env;
      t.destination = destination;
      t.response = result;
      t.results = M.evaluate(t.request.checks, result, env);
      t.edited = !!job.edited;
      t.view = 'pretty';
      history.unshift({ request, envId, destination, status: result.status, time: new Date().toLocaleTimeString('ko-KR') });
      history.splice(30);
      if (showingHistory) sidebar();
    } catch (error) {
      if (!job.cancelled) t.problem = error.message;
    } finally {
      if (job.cancelled) t.problem = '전송을 취소했습니다. 이미 보낸 요청은 서버에서 처리될 수 있습니다.';
      t.job = null;
      renderTabs();
      if (t === tab) {
        renderResponse();
        if (matchMedia('(max-width:760px)').matches) document.querySelector('.response').scrollIntoView({ block: 'nearest' });
      }
    }
  }
  function stop(job) {
    if (!job || job.cancelled) return;
    job.cancelled = true;
    job.controller.abort();
    transport.cancel?.(job.id);
  }
  $('send').onclick = send;
  $('abort').onclick = () => stop(tab.job);

  function sidebar() {
    const filter = $('search').value.trim().toLowerCase();
    const list = $('requests');
    const hidden = new Set([...list.querySelectorAll('details:not([open])')].map(d => d.dataset.group));
    list.replaceChildren();
    pressed($('collections'), !showingHistory);
    pressed($('history'), showingHistory);
    $('vault-label').textContent = vault.open() ? '보관함 잠그기' : '암호화 보관함';
    let hasVault = vault.open();
    try { hasVault ||= vault.exists(); }
    catch { /* The editor also works when persistent storage is blocked. */ }
    $('vault-change').hidden = !hasVault;
    $('export').disabled = !requests().length;
    function section(name, items, type) {
      const matches = items.filter(({ request: r }) => [r.name, r.method, r.url, name].join(' ').toLowerCase().includes(filter));
      if (!matches.length) return;
      const group = el('details');
      group.dataset.group = name;
      group.open = !!filter || !hidden.has(name);
      const title = el('summary', name);
      title.append(el('small', matches.length));
      group.append(title);
      for (const entry of matches) {
        const { id, request: r } = entry;
        const open = button('', () => openRequest(r, id, false, entry.envId ?? ''));
        const text = container('item-title', el('span', r.name));
        if (type === 'history') {
          text.append(el('small', entry.status + '  ·  ' + entry.time), el('small', entry.destination));
          open.title = entry.destination;
        }
        if (type === 'collection' && temporary.requests.includes(entry)) text.append(el('small', '이 창에만 저장됨'));
        open.append(verb(r.method), text);
        const item = container(id && tab.source === id ? 'item current' : 'item', open);
        if (type === 'collection') item.append(button('×', () => removeRequest(entry).catch(showError), 'icon', r.name + ' 삭제'));
        group.append(item);
      }
      list.append(group);
    }
    if (showingHistory) {
      section('이 창에서 보낸 요청', history, 'history');
      if (history.length) list.append(button('기록 지우기', () => { history.length = 0; sidebar(); }));
      else list.append(el('p', '전송한 요청이 이 창에만 최대 30개 남습니다.', 'empty-text'));
    } else {
      if (!browser) section('바로 쓰는 예제', examples, 'example');
      const groups = new Map();
      for (const item of requests()) {
        const name = item.request.group;
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(item);
      }
      for (const [name, entries] of groups) section(name, entries, 'collection');
      if (hasVault && !vault.open()) list.append(button('보관함 열기', () => access().catch(showError)));
    }
    if (!list.children.length) list.append(el('p', browser && !filter
      ? '자주 쓰는 API를 저장하면 여기에서 다시 열 수 있습니다.' : '일치하는 요청이 없습니다.', 'empty-text'));
  }
  $('search').oninput = sidebar;
  $('collections').onclick = () => { showingHistory = false; sidebar(); };
  $('history').onclick = () => { showingHistory = true; sidebar(); };


  function renderEnvs() {
    const selector = $('env');
    selector.replaceChildren(new Option('환경 없음', ''));
    for (const env of environments()) selector.add(new Option(env.name, env.id));
    selector.add(new Option('＋ 새 환경', 'create'));
    selector.value = currentEnv;
  }
  function switchEnv(id) {
    if (browser && currentEnv !== id) {
      tab.envId = id;
      if (tab.source) {
        tab.dirty = true;
        renderTabs();
      }
    }
    currentEnv = id;
    renderEnvs();
    for (const t of tabs) {
      if (browser && t !== tab && t.envId !== id) continue;
      if (t.job) t.job.edited = true;
      if (t.response) t.edited = true;
    }
    if (browser) badges();
    renderResponse();
  }
  async function access(change = false) {
    if (!change && vault.open()) return true;
    const opening = !change && vault.exists();
    const current = input('현재 보관함 비밀번호', '', 'password');
    const password = input(change ? '새 보관함 비밀번호' : '보관함 비밀번호', '', 'password');
    const confirm = input('비밀번호 확인', '', 'password');
    const body = [];
    if (change) {
      body.push(paragraph('이 브라우저에 저장한 요청과 환경을 새 비밀번호로 다시 암호화하고 보관함을 엽니다. 로그인 비밀번호는 그대로 유지됩니다.'),
        label('현재 보관함 비밀번호', current));
    } else {
      body.push(paragraph(opening ? '저장한 요청과 환경을 이 창에서 복호화합니다.'
        : '이 브라우저에 저장할 때 사용할 별도 비밀번호를 정하세요. 비밀번호를 잊거나 사이트 데이터를 삭제하면 복구할 수 없습니다.'));
    }
    body.push(label(opening ? '보관함 비밀번호' : '새 보관함 비밀번호 (' + vault.passwordRange + ')', password));
    if (!opening) body.push(label('비밀번호 확인', confirm));
    const title = change ? '보관함 비밀번호 변경' : opening ? '보관함 열기' : '암호화 보관함 만들기';
    const ok = await ask(title, body, change ? '변경하기' : opening ? '열기' : '만들기', async () => {
      if (opening) {
        stored = await vault.unlock(password.value);
      } else {
        if (change && !current.value) throw Error('현재 보관함 비밀번호를 입력하세요.');
        vault.validatePassword(password.value);
        if (password.value !== confirm.value) throw Error('두 비밀번호가 일치하지 않습니다.');
        if (change) stored = await vault.changePassword(current.value, password.value);
        else await vault.write(stored, password.value);
      }
    });
    current.value = password.value = confirm.value = '';
    if (ok) {
      renderEnvs();
      sidebar();
      if (change) toast('보관함 비밀번호를 변경했습니다.');
    }
    return ok;
  }
  $('vault-change').onclick = () => access(true).catch(showError);
  $('vault').onclick = async () => {
    if (!vault.open()) return access().catch(showError);
    if (tabs.some(t => t.job)) return toast('전송이 끝나면 잠글 수 있습니다.', true);
    if (await ask('보관함 잠그기', [paragraph('모든 탭과 이번 창의 임시 요청, 환경, 기록을 지웁니다. 암호화해 저장한 내용은 유지됩니다.')], '잠그기')) {
      vault.lock();
      location.reload();
    }
  };
  window.addEventListener('storage', e => {
    if (e.key !== vault.slot && e.key !== null) return;
    if (vault.open()) {
      toast('다른 창에서 보관함이 바뀌었습니다. 임시 작업을 확인하고 이 창을 새로고침하세요.', true);
    } else sidebar();
  });
  window.addEventListener('pagehide', () => {
    vault.lock();
    for (const t of tabs) stop(t.job);
  });
  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });

  async function storeItems(kind, entries, encrypted, removeId) {
    const old = stored[kind].filter(entry => entry.id !== removeId);
    const temp = temporary[kind].filter(entry => entry.id !== removeId);
    if (encrypted || old.length !== stored[kind].length) {
      const next = { ...stored, [kind]: encrypted ? [...old, ...entries] : old };
      await vault.write(next);
      stored = next;
    }
    temporary[kind] = encrypted ? temp : [...temp, ...entries];
    sidebar();
    renderEnvs();
  }
  function saveBox(selected, fixed) {
    const field = input('암호화해서 저장', selected, 'checkbox');
    field.disabled = fixed;
    return { field, box: label('이 브라우저의 보관함에 암호화해서 저장', field) };
  }

  async function save() {
    const t = tab;
    const old = requests().find(item => item.id === t.source);
    const permanent = old && stored.requests.includes(old);
    const name = input('저장할 요청 이름', shortName(t.request));
    name.maxLength = 120;
    const group = input('컬렉션 이름', t.request.group);
    group.maxLength = 100;
    const { field, box } = saveBox(true, permanent);
    const activeTemp = browser && temporary.environments.find(env => env.id === currentEnv);
    const saveEnv = input('임시 환경 함께 저장', false, 'checkbox');
    const duplicate = input('사본으로 저장', false, 'checkbox');
    const details = [label('요청 이름', name), label('컬렉션', group), box];
    if (activeTemp) {
      const choice = label('임시 환경 ‘' + activeTemp.name + '’의 변수 값도 암호화해 저장', saveEnv);
      field.onchange = () => { choice.hidden = !field.checked; };
      details.push(choice);
    }
    if (old) details.push(label('사본으로 저장', duplicate));
    details.push(paragraph('직접 입력한 인증 정보와 본문도 저장합니다. 요청에서 사용한 변수는 선택한 환경의 값을 참조합니다. 임시 환경은 창을 닫으면 사라집니다.'));
    const accepted = await ask('요청 저장', details, '저장', () => {
      if (!name.value.trim() || !group.value.trim()) throw Error('이름과 컬렉션을 입력하세요.');
    });
    if (!accepted || (field.checked && !await access())) return;
    const previous = old && !duplicate.checked ? old.id : null;
    const id = previous || M.uid();
    const request = M.normalize({ ...t.request, name: name.value, group: group.value });
    if (request.auth.type !== 'basic') request.auth.user = request.auth.password = '';
    if (!['key', 'bearer'].includes(request.auth.type)) request.auth.token = '';
    const item = { id, request, envId: currentEnv };
    if (field.checked && activeTemp && saveEnv.checked) {
      const next = { requests: [...stored.requests.filter(e => e.id !== previous), item],
        environments: [...stored.environments, activeTemp] };
      await vault.write(next);
      stored = next;
      temporary.requests = temporary.requests.filter(e => e.id !== previous);
      temporary.environments = temporary.environments.filter(e => e !== activeTemp);
    } else await storeItems('requests', [item], field.checked, previous);
    t.request = structuredClone(request);
    t.source = id;
    t.dirty = false;
    showingHistory = false;
    $('search').value = '';
    select(t);
    toast(field.checked ? '요청을 암호화해 저장했습니다.' : '이 창의 컬렉션에 추가했습니다.');
  }
  $('save').onclick = () => save().catch(showError);
  async function removeRequest(entry) {
    if (!await ask('요청 삭제', [paragraph(entry.request.name + ' 요청을 컬렉션에서 삭제합니다. 열려 있는 탭은 유지됩니다.')], '삭제')) return;
    await storeItems('requests', [], false, entry.id);
    for (const t of tabs) {
      if (t.source === entry.id) {
        t.source = '';
        t.dirty = true;
      }
    }
    renderTabs();
  }

  async function editEnvironment(id) {
    const old = environments().find(x => x.id === id);
    const permanent = old && stored.environments.includes(old);
    const name = input('환경 이름', old?.name);
    name.placeholder = '예) 사내 QA';
    name.maxLength = 60;
    const needed = browser ? ApiShare.activeReferences(tab.request) : [];
    const vars = structuredClone(old?.vars || (needed.length ? [] : [M.row('baseUrl'), { ...M.row('token'), secret: true }]));
    for (const key of needed) {
      if (!vars.some(v => v.key === key)) vars.push({ ...M.row(key), secret: ApiShare.isSensitive(key) });
    }
    const host = container('');
    table(host, 'env', vars, () => {});
    const { field, box } = saveBox(permanent || (browser && !old), permanent);
    const content = [label('환경 이름', name), paragraph('주소에는 {{baseUrl}}/orders, 인증에는 {{token}}처럼 입력하세요.'), host, box,
      paragraph('저장하지 않은 환경은 이 창에서만 사용합니다. 숨긴 값도 요청과 응답에 포함될 수 있습니다.')];
    let action = 'save';
    if (old) content.push(container('rowline',
      button('새 환경 만들기', () => { action = 'new'; $('modal').close(); }, 'secondary'),
      button('환경 삭제', () => { action = 'delete'; $('modal').close(); }, 'danger')));
    const accepted = await ask(old ? '환경 변수 편집' : '환경 추가', content, '적용', () => {
      if (!name.value.trim()) throw Error('환경 이름을 입력하세요.');
      const names = new Set();
      for (const item of M.active(vars)) {
        if (!/^[\w.-]{1,128}$/.test(item.key) || names.has(item.key)) throw Error('변수 이름은 중복 없이 영문, 숫자, 밑줄, 점, 하이픈으로 128자까지 입력하세요.');
        names.add(item.key);
      }
    });
    if (action === 'new') return editEnvironment('');
    if (action === 'delete') {
      if (!await ask('환경 삭제', [paragraph(old.name + ' 환경과 변수를 삭제합니다.')], '삭제')) return;
      await storeItems('environments', [], false, id);
      for (const t of tabs) {
        if (t.envId === id) {
          t.envId = '';
          if (t.job) t.job.edited = true;
          if (t.response) t.edited = true;
        }
      }
      switchEnv('');
      return;
    }
    if (!accepted || (field.checked && !await access())) return;
    const env = { id: id || M.uid(), name: name.value.trim(), vars: M.active(vars) };
    await storeItems('environments', [env], field.checked, id);
    switchEnv(env.id);
    toast(field.checked ? '환경을 암호화해 저장하고 적용했습니다.' : '이 창에 환경을 적용했습니다.');
  }
  $('environments').onclick = () => editEnvironment(currentEnv).catch(showError);
  $('env').onchange = () => {
    const id = $('env').value;
    if (id !== 'create') return switchEnv(id);
    $('env').value = currentEnv;
    editEnvironment('').catch(showError);
  };


  async function acceptShare(bundle) {
    const choice = await ApiPortable.review(bundle);
    if (!choice || (choice.permanent && !await access())) return;
    const envId = bundle.vars.length ? M.uid() : '';
    const entries = bundle.items.map(request => ({ id: M.uid(), request, envId }));
    const env = { id: envId, name: ('공유 · ' + entries[0].request.name).slice(0, 60), vars: bundle.vars };
    const destination = choice.permanent ? stored : temporary;
    const next = {
      requests: [...destination.requests, ...entries],
      environments: envId ? [...destination.environments, env] : destination.environments,
    };
    // Import the whole batch atomically into a fresh environment. Never substitute
    // variables from an unrelated request already open in the recipient's browser.
    if (choice.permanent) {
      await vault.write(next);
      stored = next;
    } else Object.assign(temporary, next);
    transport.clearApprovals();
    showingHistory = false;
    $('search').value = '';
    openRequest(entries[0].request, entries[0].id, false, envId);
    toast(entries.length + '개 요청을 ' + (choice.permanent ? '보관함에 저장했습니다.' : '이 창에 추가했습니다.'));
  }

  async function importData(initial = '') {
    const file = input('컬렉션 JSON 파일', '', 'file');
    file.accept = '.json,.txt';
    const text = el('textarea');
    text.rows = 8;
    text.value = initial;
    text.placeholder = "curl 'http://localhost:8080/health'";
    text.spellcheck = false;
    text.setAttribute('aria-label', browser ? '공유 링크, cURL 또는 JSON' : 'cURL 또는 Postman JSON');
    const { field, box } = saveBox(false, false);
    const shareURL = browser ? location.origin + location.pathname + ApiShare.prefix : '';
    const shared = () => browser && (text.value.trim().startsWith(shareURL) ||
      /"format"\s*:\s*"rossi-api\/v1"/.test(text.value));
    text.oninput = () => { box.hidden = shared(); };
    let fileIndex = 0;
    file.onchange = async () => {
      const index = ++fileIndex;
      const item = file.files[0];
      if (!item) return;
      text.value = '';
      if (item.size > 2 * 1024 * 1024) {
        file.value = '';
        $('dialog-error').textContent = '2MB 이내 파일을 선택하세요.';
        return;
      }
      try {
        const content = await item.text();
        if (index !== fileIndex) return;
        text.value = content;
        text.oninput();
        $('dialog-error').textContent = '';
      } catch { $('dialog-error').textContent = '파일을 읽을 수 없습니다.'; }
    };
    let result;
    const accepted = await ask('요청 가져오기', [
      paragraph((browser ? 'ROSSI 공유 링크나 JSON, ' : '') + 'cURL 한 개 또는 Postman 컬렉션 v2.1 JSON을 붙여넣거나 파일을 여세요. 가져올 때 요청을 보내거나 스크립트를 실행하지 않습니다.'),
      text, file, box, paragraph('Postman 변수와 테스트 스크립트는 제외됩니다. 암호화 저장을 켜면 가져온 요청과 인증 정보가 보관함에 저장됩니다.'),
    ], '가져오기', async () => {
      const source = text.value.trim();
      if (!source || new TextEncoder().encode(source).length > 2 * 1024 * 1024) throw Error('2MB 이내의 요청을 입력하세요.');
      if (browser && source.startsWith(shareURL)) result = ApiShare.fromHash(source.slice(source.indexOf('#')));
      else if (/^curl\s/.test(source)) result = { items: [await transport.parseCurl(source)], skipped: 0 };
      else if (browser && shared()) result = ApiShare.parse(source);
      else result = ApiTransfer.postman(source);
    });
    if (!accepted) return;
    if (result.vars) return acceptShare(result);
    if (field.checked && !await access()) return;
    if (browser) transport.clearApprovals();
    const entries = result.items.map(request => ({ id: M.uid(), request: M.normalize(request), envId: '' }));
    showingHistory = false;
    $('search').value = '';
    await storeItems('requests', entries, field.checked);
    openRequest(entries[0].request, entries[0].id, false, '');
    const destination = field.checked ? '암호화 보관함에 ' : '이 창에 ';
    const warning = result.items[0].notice || (result.skipped ? '지원하지 않는 요청 ' + result.skipped + '개 제외' : '');
    toast(destination + entries.length + '개를 불러왔습니다. ' + warning, !!warning);
  }
  $('import').onclick = () => importData().catch(showError);
  if (browser) {
    // Only explicitly entered requirements go into the prompt. Never read the
    // active request, history, response, headers, vault or environment here.
    const example = JSON.stringify({
      info: { name: '주문 API' },
      item: [{ name: '주문 조회', request: { method: 'GET', url: 'https://example.test/orders/{{orderId}}' } }],
    }, null, 2);
    const needs = el('textarea');
    needs.id = 'ai-needs';
    needs.rows = 3;
    needs.maxLength = 6000;
    needs.placeholder = '예) 주문 번호를 변수로 받아 GET /orders/{id}를 호출하고 싶어.';
    needs.spellcheck = false;
    const prompt = el('textarea');
    prompt.id = 'ai-prompt';
    prompt.rows = 5;
    prompt.readOnly = true;
    const copy = button('프롬프트 복사', async () => {
      try { await ApiUI.copy(prompt.value); copy.textContent = '복사 완료'; }
      catch (error) { prompt.select(); $('dialog-error').textContent = error.message; }
    }, 'secondary');
    needs.oninput = () => {
      copy.textContent = '프롬프트 복사';
      copy.disabled = !needs.value.trim();
      prompt.value = copy.disabled ? '' : [
        '아래 요구사항을 Postman 컬렉션 v2.1 JSON으로 작성해 줘. 설명이나 코드 블록 없이 JSON만 반환해.',
        '스크립트와 비밀값은 제외하고 변수는 {{name}} 형식으로 작성해. URL은 문자열로 작성해.',
        '구조 예시', example, '요구사항', needs.value.trim(),
      ].join('\n');
    };
    $('ai-draft').hidden = false;
    $('ai-draft').onclick = async () => {
      needs.oninput();
      const sample = input('예시 JSON으로 가져오기 연습', false, 'checkbox');
      const next = await ask('AI 요청 초안', [
        paragraph('프롬프트를 복사해 원하는 AI에 입력한 뒤, 받은 JSON을 다음 화면에 붙여넣으세요.'),
        caution('AI에 자동 전송하지 않습니다. 회사 내부 주소와 인증 정보는 변수로 바꿔 주세요.'),
        label('요청할 내용', needs), label('전달할 프롬프트', prompt), copy,
        label('예시 JSON으로 가져오기 연습', sample),
      ], '결과 가져오기');
      if (next) importData(sample.checked ? example : '').catch(showError);
    };
  }
  const exportWarning = '환경 변수 값은 넣지 않습니다. 인증 정보와 일반적인 비밀 필드는 가리지만 URL, 본문, 사용자 정의 필드에 민감한 정보가 남을 수 있습니다. 내용을 반드시 확인하세요.';
  async function previewExport(collection) {
    const text = el('textarea');
    text.value = collection ? ApiTransfer.collection(requests().map(x => x.request)) : ApiTransfer.curl(tab.request);
    text.rows = 10;
    text.readOnly = true;
    text.setAttribute('aria-label', '내보낼 내용');
    if (collection) {
      await ask('Postman 컬렉션 내보내기', [
        paragraph('현재 보이는 보관함과 임시 컬렉션의 요청을 v2.1 JSON 파일로 저장합니다. 예제, 환경, 검증 규칙, 응답은 제외합니다.'),
        caution(exportWarning), text,
      ], '파일 저장', () => ApiUI.download('rossi-api.postman_collection.json', text.value));
    } else {
      await ask('cURL 보기', [paragraph('POSIX 셸용 템플릿입니다. {{변수}}와 가려진 값을 교체한 뒤 사용하세요.'), caution(exportWarning), text],
        '복사', () => ApiUI.copy(text.value));
    }
  }
  $('export').onclick = () => previewExport(true).catch(showError);
  $('curl-copy').onclick = () => previewExport(false).catch(showError);
  $('help').onclick = () => transport.help();

  const splitter = $('splitter');
  function resize(height) {
    if (matchMedia('(max-width:760px)').matches) return;
    const studio = $('studio');
    const px = Math.max(220, Math.min(studio.clientHeight - 180, height));
    studio.style.setProperty('--request-height', 100 * px / studio.clientHeight + '%');
  }
  splitter.onpointerdown = e => splitter.setPointerCapture(e.pointerId);
  splitter.onpointermove = e => {
    if (splitter.hasPointerCapture(e.pointerId)) resize(e.clientY - document.querySelector('.request').getBoundingClientRect().top);
  };
  splitter.onkeydown = e => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      resize(document.querySelector('.request').offsetHeight + (e.key === 'ArrowDown' ? 28 : -28));
    }
  };
  document.addEventListener('keydown', e => {
    if (e.isComposing || $('modal').open) return;
    if (e.key === 'Escape') {
      menu(false);
      expand(false);
    }
    if (!e.ctrlKey && !e.metaKey) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) send();
    } else if (e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (!e.repeat) $('save').click();
    }
  });

  renderEnvs();
  if (browser) {
    transport.start();
    $('share').hidden = false;
    $('share').onclick = () => ApiPortable.share(tab, requests(), environments().find(e => e.id === currentEnv)).catch(showError);
    $('quick-import').onclick = $('import').onclick;
    $('bindings').onclick = $('quick-vars').onclick = $('environments').onclick;
    const compact = matchMedia('(max-width:550px)');
    const urlHint = $('url').placeholder;
    const hint = () => { $('url').placeholder = compact.matches ? 'API 주소 입력' : urlHint; };
    compact.addEventListener('change', hint);
    hint();
    openRequest();
    if (!matchMedia('(pointer:coarse)').matches) $('url').focus();
    ApiPortable.receive(acceptShare);
  } else openRequest(examples[0].request, examples[0].id);
})();
