const ApiTransfer = (() => {
  'use strict';
  const M = typeof module === 'undefined' ? ApiModel : require('./model.js');
  const list = a => Array.isArray(a) ? a : [];
  const entries = rows => list(rows).map(h => M.row(h.key, h.value ?? '', !h.disabled));
  const schema = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
  const unsupported = () => { throw Error('지원하지 않는 요청'); };

  // SDK serializers may omit "raw", and also ignore it if an object lacks
  // host/path fields. Keep both forms, including percent-encoded query data.
  function fromURL(input) {
    if (typeof input === 'string') return input;
    if (input.raw) return input.raw;
    const host = Array.isArray(input.host) ? input.host.join('.') : input.host;
    if (!host) unsupported();
    const path = Array.isArray(input.path) ? input.path.join('/') : input.path;
    return (input.protocol ? input.protocol + '://' : '') + host + (input.port ? ':' + input.port : '')
      + (path !== undefined ? '/' + path : '');
  }
  function decode(s) {
    try { return decodeURIComponent(s.replaceAll('+', ' ')); } catch { return s; }
  }
  function toURL(r) {
    const matched = /^(?:(https?):\/\/)?(\[[^\]]+\]|[^:/?#]+)(?::([^/?#]+))?(\/[^?#]*)?/i.exec(r.url);
    if (!matched) throw Error('내보낼 요청 URL을 확인하세요.');
    const [, protocol, host, port, path] = matched;
    const query = r.params.filter(p => p.key || p.value).map(p => {
      const pair = M.joinURL('', [M.row(p.key, p.value)]).slice(1);
      const [key, value] = pair.split('=');
      return { key, value, disabled: !p.on };
    });
    return { raw: r.url, protocol, host: [host], port, path: path?.slice(1).split('/'), query };
  }

  function fromAuth(auth) {
    if (!auth || auth.type === 'noauth') return {};
    const params = new Map(list(auth[auth.type]).map(({ key, value }) => [key, value]));
    switch (auth.type) {
      case 'bearer': return { type: 'bearer', token: params.get('token') };
      case 'basic': return { type: 'basic', user: params.get('username'), password: params.get('password') };
      case 'apikey': return { type: 'key', name: params.get('key'), token: params.get('value'), place: params.get('in') };
      default: unsupported();
    }
  }
  function postman(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw Error('Postman 컬렉션 JSON 문법을 확인하세요.'); }
    if (!data?.info || typeof data.info.name !== 'string' || !Array.isArray(data.item)) {
      throw Error('cURL 한 개 또는 Postman v2.1 컬렉션 JSON을 입력하세요.');
    }
    const items = [];
    let skipped = 0;
    const visit = (folder, group, parentAuth, depth) => {
      if (depth > 12 || group.length > 1000) throw Error('폴더 단계 또는 이름이 너무 깁니다.');
      const auth = folder.auth ?? parentAuth;
      for (const entry of folder.item) {
        if (items.length + skipped >= 200) throw Error('한 번에 200개 이하의 요청을 가져오세요.');
        if (Array.isArray(entry?.item)) {
          visit(entry, group + ' / ' + entry.name, auth, depth + 1);
          continue;
        }
        try {
          const req = typeof entry.request === 'string' ? { method: 'GET', url: entry.request } : entry.request;
          const method = req.method.toUpperCase();
          let url = fromURL(req.url);
          if (!M.methods.includes(method) || !url || typeof url !== 'string' || typeof req.header === 'string') unsupported();
          const params = Array.isArray(req.url.query) && req.url.query.length
            ? entries(req.url.query).map(p => M.row(decode(p.key), decode(p.value), p.on)) : M.splitURL(url);
          if (req.url.query?.length) url = M.joinURL(url, params);
          const body = req.body?.disabled ? null : req.body;
          const headers = entries(req.header);
          if (headers.length > 100 || params.length > 500 || list(body?.urlencoded).length > 500) unsupported();
          let mode = 'none';
          if (body?.mode === 'raw') {
            const json = body.options?.raw?.language === 'json' ||
              headers.some(h => h.on && /^content-type$/i.test(h.key) && /json/i.test(h.value));
            mode = json ? 'json' : 'raw';
          } else if (body?.mode === 'urlencoded') mode = 'form';
          else if (body?.mode) unsupported();
          if (M.noBody(method) && mode !== 'none') unsupported();
          items.push(M.normalize({ group, name: entry.name, method, url, params, headers,
            auth: fromAuth(req.auth ?? auth), mode, body: body?.raw, form: entries(body?.urlencoded) }));
        } catch { skipped++; }
      }
    };
    visit(data, data.info.name, null, 0);
    if (!items.length) throw Error('지원하는 요청이 없습니다. raw URL, HTTP 메서드, 인증 및 본문 형식을 확인하세요.');
    return { items, skipped };
  }

  const sensitive = /(?:token|key|secret|pass(?:wd|word)?|auth|cookie|signature|session|credential|csrf)/i;
  const hide = s => !s || /^\{\{[\w.-]+\}\}$/.test(s) ? s : '{{secret}}';
  function filtered(r) {
    const clean = M.normalize(r);
    for (const row of [...clean.params, ...clean.headers, ...clean.form]) {
      if (sensitive.test(row.key)) row.value = hide(row.value);
    }
    clean.url = M.joinURL(clean.url, clean.params);
    if (clean.url) clean.url = M.withProtocol(clean.url.trim());
    if (/^(?:https?:\/\/)?[^/]*@/i.test(clean.url)) throw Error('URL에서 로그인 정보를 먼저 지우세요.');
    for (const k of ['token', 'password', 'user']) clean.auth[k] = hide(clean.auth[k]);
    if (clean.mode === 'json') {
      try {
        let redact = false;
        const json = JSON.parse(clean.body, (k, v, context) => {
          if (sensitive.test(k)) {
            redact = true;
            return hide(v);
          }
          if (typeof v === 'number' && Math.abs(v) > Number.MAX_SAFE_INTEGER) {
            if (!context?.source || !JSON.rawJSON) throw Error();
            return JSON.rawJSON(context.source);
          }
          return v;
        });
        if (redact) clean.body = JSON.stringify(json, null, 2);
      } catch { clean.body = '{{body}}'; }
    }
    if (clean.mode === 'raw' && clean.body) clean.body = '{{body}}';
    return clean;
  }
  function toAuth(a) {
    if (a.type === 'none') return { type: 'noauth' };
    const type = a.type === 'key' ? 'apikey' : a.type;
    const params = a.type === 'key' ? { key: a.name, value: a.token, in: a.place }
      : a.type === 'basic' ? { username: a.user, password: a.password } : { token: a.token };
    return { type, [type]: Object.entries(params).map(([key, value]) => ({ key, value, type: 'string' })) };
  }
  function collection(requests) {
    const groups = new Map();
    const pairs = values => values.filter(p => p.key || p.value)
      .map(p => ({ key: p.key, value: p.value, disabled: !p.on }));
    for (const source of requests) {
      const r = filtered(source);
      const request = { method: r.method, url: toURL(r),
        header: pairs(r.headers), auth: toAuth(r.auth) };
      if (!M.noBody(r.method) && r.mode !== 'none') {
        request.body = r.mode === 'form' ? { mode: 'urlencoded', urlencoded: pairs(r.form) }
          : { mode: 'raw', raw: r.body, options: { raw: { language: r.mode === 'json' ? 'json' : 'text' } } };
      }
      if (!groups.has(r.group)) groups.set(r.group, []);
      groups.get(r.group).push({ name: r.name, request });
    }
    return JSON.stringify({ info: { name: 'ROSSI API', schema },
      item: [...groups].map(([name, item]) => ({ name, item })) }, null, 2);
  }
  function curl(source) {
    const r = filtered(source);
    if (!r.url) throw Error('URL을 입력하세요.');
    const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
    const parts = ['curl --globoff -X ' + r.method];
    const headers = M.active(r.headers);
    const a = r.auth;
    if (a.type === 'basic') parts.push('-u ' + quote(a.user + ':' + a.password));
    if (a.type === 'bearer') headers.push(M.row('Authorization', 'Bearer ' + a.token));
    if (a.type === 'key') {
      if (a.place === 'header') headers.push(M.row(a.name, a.token));
      else r.url = M.joinURL(r.url, [...r.params, M.row(a.name, a.token)]);
    }
    parts.push('--url ' + quote(r.url));
    for (const { key, value } of headers) parts.push('-H ' + quote(key + ': ' + value));
    if (!M.noBody(r.method) && r.mode !== 'none') {
      if (!headers.some(h => /^content-type$/i.test(h.key))) {
        const type = { json: 'application/json', raw: 'text/plain; charset=utf-8', form: 'application/x-www-form-urlencoded' };
        parts.push('-H ' + quote('Content-Type: ' + type[r.mode]));
      }
      const body = r.mode === 'form' ? M.joinURL('', r.form).slice(1) : r.body;
      parts.push('--data-raw ' + quote(body));
    }
    return parts.join(' \\\n  ');
  }
  return { postman, collection, curl };
})();
if (typeof module !== 'undefined') module.exports = ApiTransfer;
