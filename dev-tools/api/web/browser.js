// Only loaded by the authenticated browser build. No API data goes to a relay.
const ApiBrowser = (() => {
  'use strict';
  const approved = new Set();
  const ceiling = 2 * 1024 * 1024;
  const forbidden = /^(?:proxy-|sec-|(?:accept-charset|accept-encoding|access-control-request-(?:headers|method)|connection|content-length|cookie2?|date|dnt|expect|host|keep-alive|origin|referer|set-cookie|te|trailer|transfer-encoding|upgrade|user-agent|via)$)/i;
  const guidance = '브라우저가 응답을 읽지 못했습니다. 대상 서버에서 이 사이트의 CORS 허용 여부와 VPN·인증서·로컬 네트워크 권한을 확인하세요. 요청이 이미 처리됐을 수 있습니다.';
  let deadline = 0;
  let leaving = false;
  function leave() {
    if (leaving) return;
    leaving = true;
    document.documentElement.hidden = true;
    location.replace(location.pathname);
  }
  function start() {
    const badge = document.getElementById('link-state');
    deadline = Date.now() + Number(document.body.dataset.ttl) * 1000;
    function refresh() {
      const left = Math.ceil((deadline - Date.now()) / 60000);
      if (!(left > 0)) return leave();
      const label = [Math.floor(left / 60) && Math.floor(left / 60) + '시간', left % 60 && left % 60 + '분'].filter(Boolean).join(' ');
      badge.textContent = 'CBT · ' + label + ' 남음';
      badge.title = '로그인 만료 예정 ' + new Date(deadline).toLocaleString('ko-KR');
      if (left <= 5 && !badge.classList.contains('expiring')) {
        badge.classList.add('expiring');
        ApiUI.toast('CBT 로그인이 곧 만료됩니다. 변경한 요청과 변수를 저장하세요.');
      }
    }
    if (typeof BroadcastChannel === 'function') {
      const channel = new BroadcastChannel('rossi-ai-api-cbt');
      channel.onmessage = e => { if (e.data === 'logout') leave(); };
    }
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pagehide', () => { document.documentElement.hidden = true; });
    refresh();
    setInterval(refresh, 30000);
    setTimeout(leave, Math.max(0, deadline - Date.now()));
  }

  function requestHeaders(pairs) {
    const headers = new Headers();
    for (const [name, value] of pairs) {
      if (!/^[!#$%&'*+.^_|~0-9a-z-]+$/i.test(name) || /[\0\r\n]/.test(value)) {
        throw Error('헤더 이름과 값에 사용할 수 없는 문자가 있습니다.');
      }
      if (forbidden.test(name)) throw Error(name + ' 헤더는 브라우저가 관리합니다. 헤더에서 빼고 다시 시도하세요.');
      if (headers.has(name)) throw Error(name + ' 헤더가 중복되었습니다. 한 행에 입력하세요.');
      try { headers.set(name, value); }
      catch { throw Error(name + ' 헤더 값의 문자 인코딩을 확인하세요.'); }
    }
    return headers;
  }

  async function read(response) {
    const reader = response.body?.getReader();
    if (!reader) return { body: '', bytes: 0 };
    let bytes = 0;
    const chunks = [];
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > ceiling) {
          await reader.cancel().catch(() => {});
          throw new RangeError();
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const data = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    const encoding = response.headers.get('content-type')?.match(/charset\s*=\s*["']?([\w.-]+)/i)?.[1];
    let decoder;
    try { decoder = new TextDecoder(encoding); } catch { decoder = new TextDecoder(); }
    return { body: decoder.decode(data), bytes };
  }

  // Only this fixed, body-less check goes to the CBT site. It carries no target data.
  async function checkSession(signal) {
    if (Date.now() >= deadline || leaving) {
      leave();
      throw Error('로그인이 만료되었습니다.');
    }
    let response;
    try {
      response = await fetch(location.pathname, {
        method: 'HEAD', mode: 'same-origin', credentials: 'same-origin', cache: 'no-store',
        referrerPolicy: 'no-referrer', redirect: 'manual', signal,
      });
    } catch { throw Error('CBT 연결을 확인할 수 없어 API 요청을 보내지 않았습니다.'); }
    if (response.status === 403 || response.status === 429) throw Error('CBT 접근이 제한되어 요청을 보내지 않았습니다.');
    if (!response.ok || response.headers.get('X-Rossi-Workspace') !== 'api') {
      throw Error('CBT 로그인을 확인하세요. 작성 중인 요청을 저장하고 다시 로그인한 뒤 전송하세요.');
    }
  }

  async function send(data, signal) {
    const { origin, protocol } = new URL(data.url);
    if (origin === location.origin) throw Error('도구가 실행되는 사이트 대신 검증할 API 서버 주소를 입력하세요.');
    const headers = requestHeaders(data.headers);
    if (new TextEncoder().encode(data.body).length > 1024 * 1024) throw Error('요청 본문은 1MB까지 전송할 수 있습니다.');
    if (!approved.has(origin) && data.approve !== origin) return { confirm: origin };
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal.aborted) cancel();
    signal.addEventListener('abort', cancel, { once: true });
    const guard = setTimeout(cancel, 12000);
    let timer;
    try {
      await checkSession(controller.signal);
      clearTimeout(guard);
      if (controller.signal.aborted || signal.aborted) throw Error('요청을 취소했습니다.');
      approved.add(origin);
      const started = performance.now();
      timer = setTimeout(cancel, data.timeout * 1000);
      let response, result;
      try {
        response = await fetch(data.url, {
          method: data.method, headers, signal: controller.signal, mode: 'cors',
          body: data.body && !ApiModel.noBody(data.method) ? data.body : undefined,
          cache: 'no-store', credentials: 'omit', redirect: 'manual', referrerPolicy: 'no-referrer',
        });
        result = await read(response);
      } catch (error) {
        if (controller.signal.aborted) throw Error('제한 시간이 지났습니다. 서버에서 이미 처리됐을 수 있습니다.');
        if (error instanceof RangeError) throw Error('응답이 2MB를 넘어 읽기를 중단했습니다. 조회 범위를 줄여 주세요.');
        const mixed = location.protocol === 'https:' && protocol === 'http:';
        throw Error((mixed ? 'HTTPS 페이지에서 HTTP 호출이 제한될 수 있습니다. ' : '') + guidance);
      }
      if (response.type === 'opaqueredirect') throw Error('리디렉션을 따라가지 않았습니다. 최종 API 주소를 확인하세요.');
      if (!response.status) throw Error(guidance);
      return { ...result, status: response.status, reason: response.statusText,
        headers: [...response.headers], ms: Math.round(performance.now() - started) };
    } finally {
      clearTimeout(guard);
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  return { send, start, clearApprovals: () => approved.clear(),
    help: () => ApiPortable.help(), parseCurl: text => ApiTransfer.parseCurl(text) };
})();
