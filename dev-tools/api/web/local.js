// Developer-only loopback fixture. Excluded from the authenticated CBT page.
const ApiLocal = (() => {
  'use strict';
  const { $, ask, el } = ApiUI;
  const { normalize, check, row } = ApiModel;
  const paragraph = text => el('p', text);
  const caution = text => el('p', text, 'caution');
  function examples(origin) {
    const url = origin + '/api/demo/orders';
    return [
      { name: '주문 단건 조회', url: url + '?id=QA-1024',
        checks: [check('status', '200'), check('equals', 'PAID', '$.status'), check('exists', '', '$.items[0].name')] },
      { name: '주문 등록', url, method: 'POST', mode: 'json', body: JSON.stringify({ product: '머그컵', qty: 2 }, null, 2),
        checks: [check('status', '201'), check('equals', '24000', '$.total')] },
      { name: '없는 주문 확인', url: url + '?id=QA-0000',
        checks: [check('status', '404'), check('equals', 'ORDER_NOT_FOUND', '$.error')] },
    ].map(r => normalize({ ...r, headers: [row('Accept', 'application/json')] }));
  }

  async function local(path, value, signal) {
    let response;
    try {
      response = await fetch(path, {
        method: 'POST', mode: 'same-origin', redirect: 'error', signal,
        headers: { 'Content-Type': 'application/json', 'X-Rossi-API': '1' },
        body: JSON.stringify(value),
      });
    } catch {
      $('link-state').textContent = '연결 확인 필요';
      throw Error('로컬 API 도구 실행 여부를 확인하세요. 보낸 요청은 서버에서 처리되었을 수 있습니다.');
    }
    if (response.status === 401) {
      $('link-state').textContent = '로그인 필요';
      throw Error('로그인이 만료되었습니다. 새 브라우저 탭에서 이 주소를 열어 다시 로그인하세요.');
    }
    $('link-state').textContent = '로컬 연결';
    const result = await response.json().catch(() => ({}));
    if (!response.ok && !result.confirm) throw Error(result.error || '로컬 도구에서 요청을 처리할 수 없습니다.');
    return result;
  }

  const help = () => ask('API 검증 사용 가이드', [
    el('h3', '1. 예제로 응답 확인하기'),
    paragraph('왼쪽 예제에서 주문 단건 조회를 열고 전송하세요. 응답에 표시된 검증 3/3 통과를 누르면 각 항목의 기대값과 실제값이 보입니다. 없는 주문 확인은 404일 때 통과합니다.'),
    el('h3', '2. 사내망 또는 로컬 서버 연결하기'),
    paragraph('새 요청에서 메서드와 주소를 입력합니다. localhost는 이 도구를 실행한 기기입니다. DeX에서 PC로 연결하려면 PC의 사내 주소와 포트를 사용하세요. 사내 DNS와 VPN 접속은 이 기기에서 가능해야 합니다.'),
    paragraph('예를 들어 localhost:8080/health는 HTTP로 보냅니다. 다른 호스트는 HTTPS가 기본이며 HTTP 서버에는 http://를 붙이세요. 사내 CA는 실행 시 --ca 파일.pem으로 추가할 수 있습니다.'),
    el('h3', '3. 요청과 검증 작성하기'),
    paragraph('파라미터나 헤더는 한 줄씩 작성하고, 인증에서 Bearer·Basic·API Key를 선택하세요. POST는 본문에서 JSON을 선택하고 작성합니다. 검증에서 JSON 값 일치, 경로 $.status, 기대값 PAID처럼 설정하세요. 검증만 바꾸면 다시 전송하지 않고 직전 응답에 적용합니다.'),
    el('h3', '4. 저장하고 다른 환경에서 쓰기'),
    paragraph('환경 변수에 baseUrl을 입력한 뒤 주소에 {{baseUrl}}/orders를 사용하세요. 인증 값은 {{token}}처럼 참조하세요. 저장 시 암호화 보관을 선택하면 같은 브라우저에서 다시 열 수 있습니다.'),
    caution('실제 서버에 보낸 등록·수정·삭제는 취소 버튼으로 되돌릴 수 없습니다. 권한이 있는 테스트 서버와 데이터인지 확인하세요.'),
    paragraph('전송 Ctrl + Enter  ·  저장 Ctrl + S  ·  Mac에서는 Ctrl 대신 ⌘'),
  ], '닫기', null, true);

  return {
    examples, help,
    send: (data, signal) => local('send', data, signal),
    cancel: id => local('cancel', { id }).catch(() => {}),
    parseCurl: text => local('curl', { text }),
  };
})();
