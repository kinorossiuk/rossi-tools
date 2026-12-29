'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../web/model.js');
const Share = require('../web/share.js');
const Transfer = require('../web/transfer.js');
const { row, check } = M;
const home = 'https://example.test/cbt/api/';
const first = {
  name: '장바구니 🛒', group: '주문', method: 'POST',
  url: '{{baseUrl}}/orders/{{id}}?q={{ search }}&api_key=no-share-query',
  auth: { type: 'bearer', token: '{{login}}', user: 'no-share-stale', password: 'no-share-stale' },
  headers: [row('X-Request', 'order-{{id}}'), row('X-Api-Key', 'no-share-header', false)],
  mode: 'json', body: '{"item":"한글","qty":{{id}},"login":{"password":"no-share-pass","token":"{{ref}}"}}',
  form: [row('secret', 'no-share-form')], timeout: 42,
  checks: [check('status', '201'), check('equals', '{{id}}', '$.order'), check('header', 'no-share-cookie', 'Set-Cookie')],
  response: { body: 'no-share-response' }, sentVars: [{ value: 'no-share-history' }],
};
const env = { vars: [
  row('baseUrl', 'https://qa.example.test'), row('id', '17'), row('login', 'no-share-login'),
  row('ref', 'no-share-ref'), row('secret', 'no-share-alias'), row('unused', 'no-share-unused'),
  { ...row('search', 'no-share-hidden'), secret:true },
] };

test('sharing defaults exclude all variable contents, response, history and inactive payloads', () => {
  const original = structuredClone(first);
  const data = Share.make([first], env);
  const parsed = JSON.parse(data.text);
  assert.ok(parsed.variables.every(v => !v.value));
  assert.equal(parsed.variables.length, data.omitted);
  assert.equal(parsed.requests.length, 1);
  assert.ok(!data.text.includes('no-share'));
  assert.deepEqual(first, original);
  assert.ok(parsed.requests[0].auth.token === '{{login}}');
  assert.deepEqual(parsed.requests[0].form, []);
  assert.equal(parsed.requests[0].timeout, 42);
  assert.equal(parsed.requests[0].headers[1].on, false);
  assert.equal(parsed.requests[0].checks.length, 3);
  assert.ok(!parsed.variables.some(v => v.key === 'unused'));
});

test('link and JSON preserve a collection, checks, typed variables and editable URL', () => {
  const second = { url:'{{baseUrl}}/order/{{id}}?filter=active&filter=free', checks:[check('exists', '', '$.{{field}}')] };
  const data = Share.make([first, second], env, true);
  assert.ok(!data.text.includes('no-share'));
  const link = Share.link(data.text, home);
  const u = new URL(link);
  assert.equal(u.origin + u.pathname + u.search, home);
  assert.ok(u.hash.startsWith(Share.prefix));
  const parsed = Share.fromHash(u.hash);
  assert.deepEqual(parsed, Share.parse(data.text));
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].name, first.name);
  assert.equal(parsed.items[1].params.length, 2);
  const exposed = parsed.vars.filter(v => v.value).map(v => v.key).sort();
  assert.deepEqual(exposed, ['baseUrl', 'id']);
  assert.ok(parsed.vars.find(v => v.key === 'login').secret);
  assert.ok(parsed.vars.find(v => v.key === 'ref').secret);
  const request = M.build(parsed.items[0], parsed.vars.map(v => v.value ? v : {...v,value:'test'}));
  assert.equal(JSON.parse(request.body).qty, 17);
  assert.equal(request.url, 'https://qa.example.test/orders/17?q=test&api_key=test');
  assert.ok(M.evaluate(parsed.items[1].checks, {body:'{"order":123}'}, [row('field', 'order')])[0].pass);
});

test('direct auth, secret headers, JSON and form values are replaced on every export', () => {
  for (const type of ['bearer','basic','key','none']) {
    const auth = { type, user:'no-share-user',password:'no-share-password',token:'no-share-token',place:'query' };
    for (const [mode,body] of [
      ['json','{"password":"no-share-first","password":"{{ref}}","qty":{{id}}}'],
      ['json','{"pwd":"no-share","qty":{{id}},"secret":{{ref}}}'],
      ['json','{"access_token":"no-share","nested":[{"signature":"no-share"}]}'],
      ['json','{"header":"Bearer no-share","password":"no-share"'],
      ['raw','no-share-text'],['form','no-share-inactive'],['none','no-share-inactive'],
    ]) {
      const r = { url:'https://qa.test/path?%74oken=no-share&ok=yes#no-share', auth, mode, body, method:'PUT',
        headers:[row('Authorization','Bearer no-share'), row('Cookie','no-share'), row('custom','Basic no-share')],
        form:[row('name','keep-me'), row('password','no-share')] };
      const data = Share.make([r], env, true);
      assert.ok(!data.text.includes('no-share'));
      const item = Share.parse(data.text).items[0];
      if (mode === 'form') assert.equal(item.form[0].value, 'keep-me');
      if (body.includes('{{id}}')) assert.ok(item.body.includes(': {{id}}'));
    }
  }
});

test('plain text bodies are opt-in and common credentials still stay out', () => {
  const text = {url:'https://qa.test', method:'POST', mode:'raw', body:'hello {{name}}'};
  assert.ok(!Share.make([text]).text.includes('hello'));
  assert.equal(Share.parse(Share.make([text], null, false, true).text).items[0].body, text.body);
  for (const body of ['secret=no-share', 'Authorization: Bearer no-share', 'cookie=no-share']) {
    assert.ok(!Share.make([{...text, body}], null, false, true).text.includes('no-share'));
  }
});

test('custom header names, hidden values and authentication aliases stay private', () => {
  const a = { url:'{{baseUrl}}/items', headers:[row('{{field}}','no-share'),row('X-Trace','{{alt}}')],
    auth:{type:'key',name:'Trace',token:'{{custom}}'} };
  const vars = [row('field','Authorization'), row('alt','Bearer no-share'), row('custom','no-share'),
    row('baseUrl','https://qa.test/v1?token=no-share')];
  const shared = Share.make([a], {vars}, true);
  assert.ok(!shared.text.includes('no-share'));
  const secret = Share.parse(shared.text).vars.find(v => v.key === 'custom');
  assert.ok(secret.secret && !secret.value);
});

test('only active inputs and checks require a value in the editor', () => {
  const r = M.normalize({url:'{{host}}/list?page={{p}}',name:'{{ignored}}',
    headers:[row('X','{{x}}',false)], mode:'json',body:'{{body}}',
    auth:{type:'none',token:'{{stale}}'},checks:[check('equals','{{expected}}','$.{{field}}')]});
  assert.deepEqual(Share.activeReferences(r).sort(), ['expected','field','host','p']);
  r.method = 'POST';
  r.auth.type = 'bearer';
  assert.deepEqual(Share.activeReferences(r).sort(), ['body','expected','field','host','p','stale']);
});

test('oversized settings fall back to a JSON file, invalid links are rejected', () => {
  const data = Share.make([{url:'https://qa.test', method:'POST', mode:'json', body:JSON.stringify({x:'가'.repeat(6400)})}]);
  assert.equal(Share.link(data.text, home), '');
  assert.equal(Share.parse(data.text).items.length, 1);
  for (const hash of ['#other', Share.prefix, Share.prefix + '!%abc', Share.prefix + 'x'.repeat(13000)]) {
    assert.throws(() => Share.fromHash(hash));
  }
  assert.throws(() => Share.parse('커'.repeat(710000)), /2MB/);
  assert.throws(() => Share.make(Array(201).fill(first)));
  for (const url of ['', 'https://name:pass@qa.test/', 'file:///tmp/test', 'javascript:bad', 'https://qa.test/\n']) {
    assert.throws(() => Share.make([{url}]));
  }
});

test('unexpected types, duplicate names and unknown operations fail before opening', () => {
  const data = Share.make([first], env);
  for (const change of [
    o => o.format = 'unknown', o => o.variables.push(o.variables[0]), o => o.variables[0].key = '#invalid',
    o => o.requests[0].url = 'file:///tmp/a', o => o.requests[0].url = 'https://user:pass@qa.test',
    o => o.requests[0].auth = null, o => o.requests[0].body = {}, o => o.requests[0].method = 'OTHER',
    o => o.requests[0].headers[0].on = 'false', o => o.requests[0].checks[0].op = 'unknown',
    o => o.requests[0].timeout = 999,
  ]) {
    const copy = JSON.parse(data.text);
    change(copy);
    assert.throws(() => Share.parse(JSON.stringify(copy)));
  }
});

test('cURL import is data only, accepts JSON and rejects file access or multiple commands', () => {
  const r = Transfer.parseCurl("curl -XPOST 'https://qa.test/items?id=7&sort=desc' \\\n -H 'X-Case: hi' --json '{\"label\":\"안녕\"}'");
  const out = M.build(M.normalize(r));
  assert.equal(out.method,'POST');
  assert.equal(JSON.parse(out.body).label, '안녕');
  assert.ok(out.headers.some(([k]) => k === 'X-Case'));
  assert.ok(out.headers.some(([k]) => k === 'Accept'));
  const back = Transfer.parseCurl(Transfer.curl(M.normalize(r)));
  assert.equal(back.body, r.body);
  assert.equal(back.url, r.url);
  for (const bad of ['curl https://qa.test -d @file', 'curl https://qa.test; echo', 'curl https://x https://y',
    'curl -X TRACE https://qa.test', 'curl "$(cmd)"', "curl 'unclosed", 'curl -H @file https://qa.test']) {
    assert.throws(() => Transfer.parseCurl(bad));
  }
});
