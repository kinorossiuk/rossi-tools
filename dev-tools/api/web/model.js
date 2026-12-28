const ApiModel = (() => {
  'use strict';
  const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
  const tests = {
    status: '상태 코드 일치', time: '응답 시간 이하 (ms)', exists: 'JSON 필드 존재',
    equals: 'JSON 값 일치', includes: '본문에 문구 포함', header: '헤더 값 일치',
  };
  const string = v => typeof v === 'string' ? v : '';
  const row = (key = '', value = '', on = true) => ({ key, value, on });
  const rows = items => (Array.isArray(items) ? items : []).slice(0, 500).map(it => Array.isArray(it)
    ? row(string(it[0]), string(it[1])) : row(string(it?.key), string(it?.value), it?.on !== false));
  const check = (op = 'status', value = '', key = '') => ({ op, key, value, on: true });
  const active = items => items.filter(r => r.on && (r.key || r.value || r.op));
  const uid = () => crypto.randomUUID();
  const noBody = m => ['GET', 'HEAD'].includes(m);

  function splitURL(url) {
    const simple = url.split('#')[0];
    const i = simple.indexOf('?');
    return i < 0 ? [] : [...new URLSearchParams(simple.slice(i + 1))].map(([k, v]) => row(k, v));
  }

  function joinURL(url, pairs) {
    const base = url.split(/[?#]/)[0];
    const search = new URLSearchParams(active(pairs).map(p => [p.key, p.value])).toString()
      .replace(/%7B%7B([\w.-]+)%7D%7D/gi, '{{$1}}');
    return base + (search ? '?' + search : '');
  }

  function normalize(source = {}) {
    const auth = source.auth || {};
    const url = string(source.url);
    return {
      name: string(source.name).trim().slice(0, 120) || '새 요청',
      group: string(source.group).trim().slice(0, 100) || '내 요청',
      method: methods.includes(source.method) ? source.method : 'GET', url,
      params: Array.isArray(source.params) ? rows(source.params) : splitURL(url),
      headers: rows(source.headers), form: rows(source.form),
      body: string(source.body), mode: ['json', 'raw', 'form'].includes(source.mode) ? source.mode : 'none',
      auth: { type: ['bearer', 'basic', 'key'].includes(auth.type) ? auth.type : 'none',
        token: string(auth.token), user: string(auth.user), password: string(auth.password),
        name: string(auth.name) || 'X-API-Key', place: auth.place === 'query' ? 'query' : 'header' },
      checks: (Array.isArray(source.checks) ? source.checks : []).filter(c => Object.hasOwn(tests, c?.op))
        .slice(0, 100).map(c => ({ ...check(c.op, string(c.value), string(c.key)), on: c.on !== false })),
      timeout: Number.isInteger(source.timeout) ? source.timeout : 15,
    };
  }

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

  function fill(text, variables, encode = false) {
    const dictionary = new Map(active(variables).map(item => [item.key.trim(), item.value]));
    return text.replace(/\{\{([^{}]+)\}\}/g, (_, name) => {
      const key = name.trim();
      if (!dictionary.has(key)) throw Error('환경 변수 {{' + key + '}}에 값을 지정하세요.');
      return encode ? encodeURIComponent(dictionary.get(key)) : dictionary.get(key);
    });
  }

  // Interpolate strings as string data. A bare variable must be one JSON
  // value, so a quote or comma in a variable cannot add extra fields.
  function jsonBody(text, variables) {
    let quoted = false;
    const body = text.replace(/\\[\s\S]|"|\{\{[^{}]+\}\}/g, part => {
      if (part === '"') quoted = !quoted;
      if (!part.startsWith('{{')) return part;
      const raw = fill(part, variables);
      if (quoted) return JSON.stringify(raw).slice(1, -1);
      try { JSON.parse(raw); } catch { throw Error(part + '에 유효한 JSON 값을 입력하세요.'); }
      return raw;
    });
    try { JSON.parse(body); } catch { throw Error('본문의 JSON 문법과 환경 변수를 확인하세요.'); }
    return body;
  }

  function withProtocol(target) {
    if (/^[a-z][\w+.-]*:\/\//i.test(target) || target.startsWith('{{')) return target;
    const local = /^(?:localhost|127\.[\d.]+|0\.0\.0\.0|\[::1\])(?=[:/?#]|$)/i.test(target);
    return (local ? 'http://' : 'https://') + target;
  }

  function build(r, variables = []) {
    const value = text => fill(text, variables);
    const query = r.url.indexOf('?');
    let target = (query === -1 ? value(r.url) : value(r.url.slice(0, query)) + fill(r.url.slice(query), variables, true)).trim();
    if (!target || /[\0-\x1f\\]/.test(target) || /^(?:https?:\/\/)?[a-z][\w+.-]*:(?!\d+(?:[/?#]|$)|\/\/)/i.test(target)) {
      throw Error('요청 URL을 확인하세요.');
    }
    target = withProtocol(target);
    let url;
    try { url = new URL(target); } catch { throw Error('올바른 요청 URL을 입력하세요.'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname ||
        /^(?:https?:\/\/)(?:[\\/]|\w+:\/\/)/i.test(target)) throw Error('계정 정보가 없는 HTTP(S) 주소를 입력하세요.');
    url.hash = '';
    const headers = active(r.headers).map(h => [value(h.key).trim(), value(h.value)]);
    const has = key => headers.some(([k]) => k.toLowerCase() === key.toLowerCase());
    if (headers.some(([k]) => !k)) throw Error('헤더 이름을 입력하세요.');
    const a = r.auth;
    if (a.type !== 'none') {
      const name = a.type === 'key' ? value(a.name).trim() : 'Authorization';
      if (!name) throw Error('API 키 이름을 입력하세요.');
      let credential = value(a.type === 'basic' ? a.password : a.token);
      if (!credential) throw Error('인증 값을 입력하세요.');
      if (a.type === 'basic') {
        const user = value(a.user);
        if (!user || user.includes(':') || user.length + credential.length > 16000) throw Error('Basic 사용자 이름과 비밀번호를 확인하세요.');
        credential = 'Basic ' + btoa(String.fromCharCode(...new TextEncoder().encode(user + ':' + credential)));
      } else if (a.type === 'bearer') credential = 'Bearer ' + credential;
      if (a.type === 'key' && a.place === 'query') {
        if (url.searchParams.has(name)) throw Error('파라미터에 같은 인증 키가 있습니다.');
        url.searchParams.set(name, credential);
      } else {
        if (has(name)) throw Error('인증 탭과 헤더에 같은 항목이 있습니다.');
        headers.push([name, credential]);
      }
    }
    let body = '';
    if (!noBody(r.method) && r.mode !== 'none') {
      if (r.mode === 'form') {
        body = new URLSearchParams(active(r.form).map(p => [value(p.key), value(p.value)])).toString();
      } else {
        body = r.mode === 'json' ? jsonBody(r.body, variables) : value(r.body);
      }
      if (!has('content-type')) headers.push(['Content-Type', {
        json: 'application/json', raw: 'text/plain; charset=utf-8', form: 'application/x-www-form-urlencoded',
      }[r.mode]]);
    }
    if (!Number.isInteger(r.timeout) || r.timeout < 1 || r.timeout > 120) throw Error('제한 시간은 1~120초로 설정하세요.');
    return { url: url.href, method: r.method, headers, body, timeout: r.timeout };
  }

  function lookup(root, path) {
    const key = path.trim().replace(/^\$(?=\.|\[|$)/, '').replace(/^\./, '').replace(/\[(\d+)\]/g, '.$1').replace(/^\./, '');
    if (!path.trim() || (key && key.split('.').some(s => !s || /[\[\]]/.test(s)))) throw Error('JSON 경로를 확인하세요.');
    let current = root;
    for (const part of key ? key.split('.') : []) {
      if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) return undefined;
      current = current[part];
    }
    return current;
  }

  function parseForChecks(text) {
    return JSON.parse(text, (_, value, context) => {
      if (typeof value !== 'number' || Math.abs(value) <= Number.MAX_SAFE_INTEGER) return value;
      const source = context?.source;
      if (!source || !/^-?\d+$/.test(source) || source.length > 1000) throw new RangeError();
      return BigInt(source);
    });
  }
  function sameValue(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && sameValue(a[k], b[k]));
  }
  function evaluate(checks, response, variables = []) {
    let parsed, parseError;
    const enabled = active(checks);
    if (enabled.some(c => c.op === 'exists' || c.op === 'equals')) {
      try { parsed = parseForChecks(response.body); }
      catch (error) {
        parseError = error instanceof RangeError ? '정확하게 비교할 수 없는 큰 숫자나 너무 깊은 JSON입니다.'
          : '응답 본문이 JSON 형식이 아닙니다.';
      }
    }
    return enabled.map(item => {
      const { op, key } = item;
      const label = tests[op] + (key ? ' · ' + key : '');
      try {
        const expected = fill(item.value, variables);
        if (!expected && op !== 'exists') throw Error('기대값을 입력하세요.');
        let actual, pass;
        if (op === 'status') {
          actual = String(response.status);
          pass = actual === expected.trim();
        } else if (op === 'time') {
          actual = response.ms + ' ms';
          pass = Number.isFinite(Number(expected)) && Number(expected) > 0 && response.ms <= Number(expected);
        } else if (op === 'includes') {
          pass = response.body.includes(expected);
          actual = pass ? '문구 있음' : '문구 없음';
        } else if (op === 'header') {
          const matches = response.headers.filter(([k]) => k.toLowerCase() === key.trim().toLowerCase()).map(h => h[1]);
          pass = matches.includes(expected);
          actual = matches.length ? matches.join(', ') : undefined;
        } else {
          if (parseError) throw Error(parseError);
          const found = lookup(parsed, key);
          actual = typeof found === 'bigint' ? found.toString()
            : JSON.stringify(found, (_, v) => typeof v === 'bigint' ? v.toString() : v);
          let wanted;
          try { wanted = parseForChecks(expected); }
          catch (error) {
            if (error instanceof RangeError) throw Error('기대값의 숫자 크기나 JSON 깊이를 확인하세요.');
            wanted = expected;
          }
          pass = found !== undefined && (op === 'exists' || sameValue(found, wanted));
        }
        return { pass, label, detail: (op === 'exists' ? '' : '기대 ' + expected.slice(0, 120) + ' · ') +
          '실제 ' + (actual ?? '없음').slice(0, 160) };
      } catch (error) { return { pass: false, label, detail: error.message }; }
    });
  }

  return { methods, tests, uid, row, rows, active, check, noBody, splitURL, joinURL, normalize, examples, fill, withProtocol, build, evaluate };
})();
if (typeof module !== 'undefined') module.exports = ApiModel;
