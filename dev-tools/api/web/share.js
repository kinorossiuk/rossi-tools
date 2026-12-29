// A portable request template. Never serialize the live tab, response or vault.
const ApiShare = (() => {
  'use strict';
  const M = typeof module === 'undefined' ? ApiModel : require('./model.js');
  const format = 'rossi-api/v1';
  const prefix = '#rossi-api=';
  const maxBytes = 2 * 1024 * 1024;
  const linkLimit = 12000;
  const sensitive = /token|key|secret|pass|auth|cookie|signature|session|credential|csrf|private|(?:^|[_.-])(?:jwt|pwd|sid|sig|sign|pin)(?:$|[_.-])|비밀번호|인증키|토큰|비밀/i;
  const credential = /^\s*(?:Basic|Bearer)\s+|^\s*eyJ[\w-]+\.[\w-]+\.[\w-]+\s*$|:\/\/[^/?#]*@|[?&][^&=]*(?:key|token|secret|password|auth|signature|session|cookie)[^&=]*=/i;
  const refs = text => [...text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map(m => m[1]);
  const unique = values => Array.from(new Set(values));
  const references = r => unique(refs(JSON.stringify(r)));
  const size = text => new TextEncoder().encode(text).length;
  function activeReferences(r) {
    const a = r.auth;
    const fields = [r.url, ...M.active(r.headers), ...M.active(r.checks)];
    if (a.type === 'key') fields.push(a.name, a.token);
    if (a.type === 'bearer') fields.push(a.token);
    if (a.type === 'basic') fields.push(a.user, a.password);
    if (!M.noBody(r.method) && r.mode !== 'none') {
      fields.push(r.mode === 'form' ? M.active(r.form) : r.body);
    }
    return references(fields);
  }

  // Quote bare variables while inspecting JSON, without turning numeric inputs
  // into strings. Reserialize sensitive fields even when keys occur twice.
  function jsonTemplate(body, protect, privateKey) {
    let quoted = false;
    const bare = [];
    const marker = '__rossi_' + crypto.randomUUID() + '_';
    const safe = body.replace(/\\[\s\S]|"|\{\{\s*[\w.-]+\s*\}\}/g, part => {
      if (part === '"') quoted = !quoted;
      if (quoted || !part.startsWith('{{')) return part;
      return JSON.stringify(marker + (bare.push(part) - 1));
    });
    let modified = false;
    try {
      const json = JSON.parse(safe, (name, value, context) => {
        if (privateKey(name) || (typeof value === 'string' && credential.test(value))) {
          modified = true;
          if (typeof value === 'string' && value.startsWith(marker)) {
            protect(bare[Number(value.slice(marker.length))], 'secret');
            return value;
          }
          return protect(value, /^[\w.-]{1,128}$/.test(name) ? name : 'secret');
        }
        if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
          if (!context?.source || !JSON.rawJSON) throw Error();
          return JSON.rawJSON(context.source);
        }
        return value;
      });
      if (!modified) return body;
      return JSON.stringify(json, null, 2).replace(new RegExp('"' + marker + '(\\d+)"', 'g'), (_, i) => bare[i]);
    } catch { return protect(body, 'body'); }
  }

  function checkAddress(url) {
    const value = url.trim();
    if (!value) throw Error('요청 URL을 입력한 뒤 공유하세요.');
    if (/^(?:https?:)?\/{2,}[^/?#]*@|^[^/?#]*@/i.test(value)) throw Error('주소에서 사용자 이름과 비밀번호를 먼저 제거하세요.');
    if (/[\x00-\x1f\\]/.test(url) || /^(?!https?:)[a-z][\w+.-]*:\/\//i.test(value)) throw Error('HTTP(S) 주소를 확인하세요.');
    if (!value.includes('{{')) M.build(M.normalize({ url: value }));
  }

  function make(sources, env, includeValues = false, includeRaw = false) {
    if (sources.length < 1 || sources.length > 200) throw Error('공유할 요청을 1~200개 선택하세요.');
    const hidden = new Set();
    const environment = new Map((env?.vars || []).map(v => [v.key, v]));
    const privateKey = name => sensitive.test(name) || refs(name).some(key =>
      sensitive.test(environment.get(key)?.value || ''));
    let masked = 0;
    function protect(value, fallback) {
      if (typeof value === 'string') {
        for (const name of refs(value)) hidden.add(name);
        if (/^(?:(?:Bearer|Basic)\s+)?\{\{\s*[\w.-]+\s*\}\}$/i.test(value)) return value;
      }
      if (value === '') return '';
      hidden.add(fallback);
      masked++;
      return '{{' + fallback + '}}';
    }
    const requests = sources.map(source => {
      const r = M.normalize(source);
      checkAddress(r.url);
      if (r.headers.length > 100 || r.timeout < 1 || r.timeout > 120) throw Error('헤더는 100개까지, 제한 시간은 1~120초로 지정하세요.');
      if (M.noBody(r.method)) r.mode = 'none';
      if (r.mode !== 'form') r.form = [];
      if (!['raw', 'json'].includes(r.mode)) r.body = '';
      if (r.mode === 'raw' && r.body && (!includeRaw || sensitive.test(r.body) || credential.test(r.body)
          || /(?:basic|bearer)\s+\S+/i.test(r.body))) r.body = protect(r.body, 'body');
      if (r.mode === 'json' && r.body) r.body = jsonTemplate(r.body, protect, privateKey);
      const auth = r.auth;
      if (auth.type !== 'basic') auth.user = auth.password = '';
      if (!['bearer', 'key'].includes(auth.type)) auth.token = '';
      if (auth.type !== 'key') auth.name = 'X-API-Key';
      for (const key of ['token', 'password', 'user']) auth[key] = protect(auth[key], key);
      for (const row of [...r.headers, ...r.params, ...r.form, ...r.checks]) {
        if (privateKey(row.key) || credential.test(row.value)) {
          const name = /^[\w.-]{1,128}$/.test(row.key) ? row.key : 'secret';
          row.value = protect(row.value, name);
        }
      }
      r.url = M.joinURL(r.url, r.params);
      return r;
    });
    const names = unique(requests.flatMap(({ name, group, ...request }) => references(request)));
    if (names.some(key => key.length > 128) || names.length > 500) throw Error('변수 이름은 128자, 변수는 500개까지 공유할 수 있습니다.');
    const variables = names.map(key => {
      const entry = environment.get(key);
      const secret = hidden.has(key) || sensitive.test(key) || !!entry?.secret || credential.test(entry?.value || '');
      return { key, value: includeValues && !secret && entry ? entry.value : '', secret };
    });
    const config = { format, requests, variables };
    const text = JSON.stringify(config, null, 2);
    if (size(text) > maxBytes) throw Error('요청을 나눠서 공유하세요. 설정 파일은 2MB까지 지원합니다.');
    return { text, masked, omitted: variables.filter(v => !v.value).length };
  }

  function parse(text) {
    if (size(text) > maxBytes) throw Error('2MB 이내의 설정 파일을 선택하세요.');
    let config;
    try { config = JSON.parse(text); } catch { throw Error('공유 JSON 형식을 확인하세요.'); }
    const invalid = () => { throw Error('지원하지 않거나 손상된 ROSSI API 설정입니다.'); };
    if (config?.format !== format || !Array.isArray(config.requests) || !config.requests.length ||
        config.requests.length > 200 || !Array.isArray(config.variables) || config.variables.length > 500) invalid();
    const names = new Set();
    const vars = config.variables.map(v => {
      if (!v || typeof v.key !== 'string' || !/^[\w.-]{1,128}$/.test(v.key) || typeof v.value !== 'string' ||
          names.has(v.key)) invalid();
      names.add(v.key);
      return { ...M.row(v.key, v.value), secret: !!v.secret || sensitive.test(v.key) };
    });
    const items = config.requests.map(source => {
      if (!M.methods.includes(source?.method) || typeof source.url !== 'string' || !source.url.trim() ||
          !['json', 'form', 'raw', 'none'].includes(source.mode) ||
          typeof source.body !== 'string' || typeof source.name !== 'string' || typeof source.group !== 'string' ||
          !['basic', 'bearer', 'key', 'none'].includes(source.auth?.type) ||
          !['header', 'query'].includes(source.auth.place) ||
          ['name', 'user', 'password', 'token'].some(key => typeof source.auth[key] !== 'string') ||
          !Number.isInteger(source.timeout) || source.timeout < 1 || source.timeout > 120) invalid();
      checkAddress(source.url);
      for (const kind of ['params', 'form', 'headers', 'checks']) {
        if (!Array.isArray(source[kind]) || source[kind].length > (['headers', 'checks'].includes(kind) ? 100 : 500) ||
            source[kind].some(p => !p || typeof p.key !== 'string' || typeof p.value !== 'string' || typeof p.on !== 'boolean' ||
              (kind === 'checks' && !Object.hasOwn(M.tests, p.op)))) invalid();
      }
      const r = M.normalize(source);
      r.url = M.joinURL(r.url, r.params);
      return r;
    });
    return { items, vars, skipped: 0 };
  }

  // A URL fragment is a transport for reviewed, non-secret data, not encryption.
  function link(text, home) {
    const bytes = new TextEncoder().encode(JSON.stringify(JSON.parse(text)));
    if (bytes.length > linkLimit) return '';
    const payload = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    const url = home + prefix + payload;
    return url.length <= linkLimit ? url : '';
  }

  function fromHash(hash) {
    if (!hash.startsWith(prefix) || hash.length > linkLimit) throw Error('공유 링크가 잘렸거나 너무 깁니다.');
    let text;
    try {
      const raw = hash.slice(prefix.length);
      if (!/^[\w-]+$/.test(raw)) throw Error();
      const bytes = Uint8Array.from(atob(raw.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch { throw Error('공유 링크가 잘못되었습니다. JSON 파일로 가져오세요.'); }
    return parse(text);
  }
  return { format, prefix, make, parse, link, fromHash, activeReferences, isSensitive: key => sensitive.test(key) };
})();
if (typeof module !== 'undefined') module.exports = ApiShare;
