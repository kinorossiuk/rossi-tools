const ApiPortable = (() => {
  'use strict';
  const { $, ask, button, el, input, label, container, toast } = ApiUI;
  const home = location.origin + location.pathname;
  function preview(name) {
    const node = el('textarea');
    node.rows = 9;
    node.readOnly = true;
    node.spellcheck = false;
    node.setAttribute('aria-label', name);
    return node;
  }

  async function share(tab, entries, environment) {
    const current = tab.request;
    const members = entries.filter(e => e.request.group === current.group && e.id !== tab.source).map(e => e.request);
    const scope = el('select');
    scope.id = 'share-scope';
    scope.add(new Option('현재 요청만', 'one'));
    if (members.length) scope.add(new Option('현재 요청과 ' + current.group + ' 컬렉션 · ' + (members.length + 1) + '개', 'group'));
    const values = input('일반 변수 값 포함', false, 'checkbox');
    const raw = input('텍스트 본문 포함', false, 'checkbox');
    const rawBox = label('텍스트 본문 포함 · 민감한 값이 없는지 먼저 확인하세요.', raw);
    const text = preview('공유할 설정 미리보기');
    const summary = el('p', '', 'share-summary');
    const link = input('공유 링크', '');
    link.readOnly = true;
    link.onfocus = () => link.select();
    const copy = button('링크 복사', async () => {
      try { await ApiUI.copy(link.value); copy.textContent = '복사 완료'; }
      catch { link.focus(); $('dialog-error').textContent = '위 링크를 선택해 복사하세요.'; }
    }, 'primary');
    const file = button('JSON 파일 저장', () => ApiUI.download('rossi-api.json', text.value), 'secondary');
    const actions = container('share-actions', copy, file);
    function refresh() {
      const requests = scope.value === 'group' ? [current, ...members] : [current];
      rawBox.hidden = !requests.some(r => !ApiModel.noBody(r.method) && r.mode === 'raw' && r.body);
      const data = ApiShare.make(requests, environment, values.checked, raw.checked);
      const url = ApiShare.link(data.text, home);
      link.value = url;
      link.placeholder = '링크가 너무 깁니다. JSON 파일로 공유하세요.';
      copy.disabled = !url;
      copy.textContent = '링크 복사';
      text.value = data.text;
      summary.textContent = '요청 ' + requests.length + '개 · 가린 값 ' + data.masked + '개 · 빈 변수 ' + data.omitted + '개';
      $('dialog-error').textContent = '';
    }
    refresh();
    scope.onchange = values.onchange = raw.onchange = event => {
      if (event.target === scope) raw.checked = values.checked = false;
      try { refresh(); file.disabled = false; }
      catch (error) {
        copy.disabled = file.disabled = true;
        text.value = link.value = summary.textContent = '';
        $('dialog-error').textContent = error.message;
      }
    };
    const fields = [label('공유 범위', scope)];
    if (environment) fields.push(label('사용 중인 일반 변수 값 포함 · ' + environment.name, values));
    fields.push(rawBox, el('p', '검증 조건과 변수 이름을 포함하며 응답, 인증값과 숨김 변수 값은 제외합니다.'),
      el('p', '링크와 파일은 암호화되지 않습니다. URL·본문·사용자 정의 필드를 확인하세요.', 'caution'),
      summary, text, label('공유 링크 · 편집기 열기는 CBT 로그인 필요', link), actions);
    await ask('API 설정 공유', fields, '닫기', null, true);
  }

  async function review(bundle) {
    const list = el('div', undefined, 'share-list');
    const shown = bundle.items.slice(0, 8);
    for (const r of shown) {
      const verb = el('b', r.method, 'verb');
      verb.dataset.verb = r.method;
      list.append(container('shared-item', verb, el('span', r.name + ' · ' + r.url)));
    }
    if (shown.length < bundle.items.length) list.append(el('p', '외 ' + (bundle.items.length - shown.length) + '개'));
    const details = el('details');
    const text = preview('가져올 설정');
    text.value = JSON.stringify({ requests: bundle.items, variables: bundle.vars }, null, 2);
    details.append(el('summary', '전체 설정 검토'), text);
    const permanent = input('공유 설정 암호화 저장', false, 'checkbox');
    const approved = await ask('공유받은 API 열기', [
      el('p', '요청 ' + bundle.items.length + '개와 변수 ' + bundle.vars.length + '개를 새 사본으로 엽니다. 기존 요청은 덮어쓰지 않습니다.'),
      list, details, el('p', '가져오기만으로는 전송되지 않습니다. 변수 값을 채우기 전에 대상 서버와 요청 내용을 확인하세요.', 'caution'),
      label('이 브라우저의 보관함에 암호화해서 저장', permanent),
    ], '가져오기');
    return approved ? { permanent: permanent.checked } : null;
  }

  function receive(accept) {
    const read = async () => {
      if (!location.hash.startsWith(ApiShare.prefix)) return;
      const hash = location.hash;
      history.replaceState(null, '', location.pathname + location.search);
      try {
        const bundle = ApiShare.fromHash(hash);
        await accept(bundle);
      } catch (error) { toast(error.message, true); }
    };
    window.addEventListener('hashchange', read);
    read();
  }

  function help() {
    return ask('브라우저에서 API 검증하기', [
      el('h3', '1. 실제 API 요청 보내기'),
      el('p', '메서드와 주소를 입력하거나 cURL·Postman 컬렉션을 가져오세요. 헤더, 인증, JSON 본문을 추가하고 전송을 누르세요. 처음 연결하는 서버는 주소와 포트를 확인합니다.'),
      el('h3', '2. 검증 조건 만들기'),
      el('p', '검증 탭에서 상태 코드 200, JSON 값 일치와 경로 $.status 같은 조건을 추가할 수 있습니다. 조건만 바꾸면 마지막 응답을 다시 검사합니다.'),
      el('h3', '3. 저장한 요청 다시 쓰기'),
      el('p', '주소에 {{baseUrl}}/orders/{{id}}를 쓰고 환경 변수에서 baseUrl과 id를 설정하세요. 환경과 요청을 각각 암호화해 저장하면 다음 방문에 보관함을 열어 다시 사용할 수 있습니다. 응답과 최근 기록은 저장하지 않습니다.'),
      el('p', '보관함 비밀번호는 ' + ApiLibrary.passwordRange + '입니다. 왼쪽 아래 보관함 비밀번호 변경에서 현재 비밀번호를 입력하면 저장한 요청과 환경을 유지한 채 바꿀 수 있습니다.'),
      el('h3', '4. 팀원과 설정 공유하기'),
      el('p', '공유에서 미리보기를 검토하고 링크나 JSON 파일을 전달하세요. 링크는 주소의 # 뒤에 설정을 담습니다. 받는 사람은 공유된 변수와 인증을 확인한 뒤 직접 전송합니다.'),
      el('h3', '연결이 되지 않을 때'),
      el('p', '요청은 이 브라우저에서 직접 나갑니다. 대상 API가 ' + location.origin + ' 출처와 필요한 메서드·헤더를 CORS에서 허용해야 합니다. 브라우저가 허용한 응답 헤더만 표시되며 쿠키는 전송하지 않습니다.'),
      el('p', 'localhost는 현재 기기입니다. 사내망·VPN 연결과 로컬 네트워크 접근 권한, HTTPS 인증서를 확인하세요. HTTP 연결은 브라우저가 제한할 수 있습니다.'),
      el('p', '등록·변경·삭제 요청은 오류나 취소 후에도 처리될 수 있습니다. 재전송 전에 결과를 확인하세요.', 'caution'),
      el('p', '전송 Ctrl + Enter  ·  저장 Ctrl + S  ·  Mac은 Ctrl 대신 ⌘'),
    ], '닫기', null, true);
  }
  return { share, review, receive, help };
})();
