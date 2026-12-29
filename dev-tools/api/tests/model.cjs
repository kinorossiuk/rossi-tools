'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const M = require('../web/model.js');
const Transfer = require('../web/transfer.js');
const Vault = require('../web/library.js');
const build = (source, vars) => M.build(M.normalize({ url: 'localhost:8000/qa', ...source }), vars);
const { row, check } = M;

test('local protocol defaults and explicit absolute URLs', () => {
  for (const addr of ['localhost:9090/a', '127.0.0.1/b', '[::1]:123/c']) {
    assert.equal(build({ url: addr }).url, 'http://' + addr);
  }
  assert.equal(build({ url: 'qa.internal:8123/a#x' }).url, 'https://qa.internal:8123/a');
  assert.equal(build({ url: 'http://dev.company.test' }).url, 'http://dev.company.test/');
  for (const url of ['', 'https://a:b@qa.test/', 'file:///file', 'ftp://example.test', 'https://http://example.test', 'http://', 'localhost:70000']) {
    assert.throws(() => build({ url }));
  }
});

test('query rows allow repetition, disabled fields and unescaped variable templates', () => {
  const url = M.joinURL('{{baseUrl}}/qa?q=old', [row('q', 'a&b'), row('q', '{{value}}'), row('skip', 'no', false)]);
  assert.equal(url, '{{baseUrl}}/qa?q=a%26b&q={{value}}');
  assert.deepEqual(M.splitURL(url), [row('q', 'a&b'), row('q', '{{value}}')]);
  const vars = [row('baseUrl', 'http://localhost:8500'), row('value', '한글 +&')];
  const built = build({ url }, vars);
  assert.deepEqual(new URL(built.url).searchParams.getAll('q'), ['a&b', '한글 +&']);
  assert.throws(() => build({ url }), /환경 변수/);
});

test('Bearer, Basic and API keys', () => {
  const token = randomBytes(10).toString('hex');
  const vars = [row('token', token)];
  const auth = { type: 'bearer', token: '{{token}}' };
  assert.ok(build({ auth }, vars).headers[0][1] === 'Bearer ' + token);
  assert.throws(() => build({ auth, headers: [row('authorization', 'x')] }, vars), /같은/);
  const key = { type: 'key', name: 'api_key', token };
  assert.ok(build({ auth: key }).headers[0][1] === token);
  key.place = 'query';
  assert.ok(new URL(build({ auth: key }).url).searchParams.get('api_key') === token);
  assert.throws(() => build({ auth: key, url: 'localhost?api_key=1' }), /같은/);
  const basic = { type: 'basic', user: '사용자', password: token };
  assert.ok(build({ auth: basic }).headers[0][1] === 'Basic ' + Buffer.from('사용자:' + token).toString('base64'));
});

test('JSON variables preserve string boundaries and typed JSON without silent GET bodies', () => {
  const json = { method: 'POST', mode: 'json', body: '{"value":"{{q}}","number":{{n}}}' };
  const v = '테스트 " \n \\';
  const request = build(json, [row('q', v), row('n', '7')]);
  assert.deepEqual(JSON.parse(request.body), { value: v, number: 7 });
  assert.deepEqual(request.headers, [['Content-Type', 'application/json']]);
  assert.throws(() => build(json, [row('q', v), row('n', '1,"other":true')]), /JSON/);
  assert.throws(() => build({ method: 'POST', mode: 'json', body: 'not-json' }), /JSON/);
  assert.equal(build({ ...json, method: 'GET' }).body, '');
  const form = build({ method: 'PATCH', mode: 'form', form: [row('q', '{{q}}'), row('q', '2'), row('z', '3', false)] }, [row('q', 'x+y')]);
  assert.equal(form.body, 'q=x%2By&q=2');
  assert.equal(form.headers[0][1], 'application/x-www-form-urlencoded');
});

test('verification distinguishes absence, null, types, large IDs and key order', () => {
  const response = {
    body: '{"id":9007199254740993,"list":[null,{"a":1,"b":2}],"qty":"2"}', ms: 12, status: 404,
    headers: [['X-Test', 'a'], ['X-Test', 'b']],
  };
  const good = [check('status', '404'), check('time', '12'), check('exists', '', '$.list[0]'),
    check('header', 'b', 'x-test'), check('equals', '"2"', '$.qty'), check('includes', 'id'),
    check('equals', '9007199254740993', '$.id'), check('equals', '{"b":2,"a":1}', '$.list[1]')];
  const bad = [check('equals', '2', '$.qty'), check('equals', '9007199254740992', '$.id'),
    check('time', 'Infinity'), check('exists', '', '$.key'), check('exists', '', '$.constructor'),
    check('includes', ''), check('status', '200')];
  assert.ok(M.evaluate(good, response).every(x => x.pass));
  assert.ok(M.evaluate(bad, response).every(x => !x.pass));
  assert.equal(M.evaluate([{ ...good[0], on: false }], response).length, 0);
  assert.ok(!M.evaluate([check('exists', '', '$.x')], { body: '<text>' })[0].pass);
  assert.ok(M.evaluate([check('status', '{{code}}')], response, [row('code', '404')])[0].pass);
});

test('Postman folders, disabled rows, inherited auth and unsupported requests', () => {
  const data = { info: { name: 'QA' }, item: [
    { name: 'orders', auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] },
      item: [{ name: 'create', request: {
        method: 'POST', url: { raw: '{{baseUrl}}/orders?x=0', query: [{ key: 'x', value: '0', disabled: true }] },
        body: { mode: 'raw', raw: '{"count":1}', options: { raw: { language: 'json' } } },
      } }] },
    { name: 'unsupported', request: { method: 'TRACE', url: 'example.test' } },
    { name: 'file', request: { method: 'POST', url: 'example.test', body: { mode: 'file' } } },
  ] };
  const { items, skipped } = Transfer.postman(JSON.stringify(data));
  assert.equal(skipped, 2);
  assert.equal(items.length, 1);
  const r = items[0];
  assert.equal(r.auth.token, '{{token}}');
  assert.equal(r.group, 'QA / orders');
  assert.equal(r.mode, 'json');
  assert.equal(r.url, '{{baseUrl}}/orders');
  assert.equal(r.params[0].on, false);
  assert.throws(() => Transfer.postman('{}'));
});

test('export hides common credentials, keeps long IDs and never expands variables', () => {
  const secret = randomBytes(16).toString('hex');
  const r = M.normalize({ url: 'https://example.test/v1?key=' + secret, method: 'POST', mode: 'json',
    body: '{"id":9007199254740993,"password":"' + secret + '"}', headers: [row('cookie', secret), row('X-Tag', '{{env}}')],
    auth: { type: 'key', token: secret, name: 'X-Api-Key' } });
  for (const output of [Transfer.curl(r), Transfer.collection([r])]) {
    assert.ok(!output.includes(secret));
    assert.ok(output.includes('{{env}}'));
    assert.ok(output.includes('9007199254740993'));
  }
  assert.equal(Transfer.postman(Transfer.collection([r])).items[0].method, 'POST');
  assert.ok(r.auth.token === secret);
});

test('Postman SDK URL objects work with or without a raw URL', () => {
  const r = M.normalize({ url: 'localhost:8080/a/b?q=a%2Bb&name={{who}}' });
  r.params.push(row('unused', 'yes', false));
  const file = JSON.parse(Transfer.collection([r]));
  const url = file.item[0].item[0].request.url;
  assert.deepEqual(url.host, ['localhost']);
  assert.deepEqual(url.path, ['a', 'b']);
  assert.equal(url.protocol, 'http');
  assert.equal(url.port, '8080');
  assert.equal(url.query[0].value, 'a%2Bb');
  delete url.raw;
  const restored = Transfer.postman(JSON.stringify(file)).items[0];
  assert.equal(restored.url, 'http://localhost:8080/a/b?q=a%2Bb&name={{who}}');
  assert.deepEqual(restored.params, r.params);
  assert.ok(Transfer.curl(M.normalize({ url: 'dev.internal/v1' })).includes('https://dev.internal/v1'));
});

function mockStorage(t) {
  const saved = new Map();
  const mock = { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mock });
  t.after(() => {
    Vault.lock();
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  return { saved, mock };
}

test('new local vault passwords allow 8 through 128 characters', async t => {
  const { saved } = mockStorage(t);
  const data = { requests: [], environments: [] };
  for (const invalid of ['', '가'.repeat(7), '🔑'.repeat(7), '   ' + 'a'.repeat(7) + ' ', 'x'.repeat(129), '🔑'.repeat(129)]) {
    await assert.rejects(Vault.write(data, invalid), /8~128자/);
    assert.equal(saved.has(Vault.slot), false);
  }
  for (const size of [8, 9, 11, 12, 128]) {
    Vault.validatePassword('한'.repeat(size));
    Vault.validatePassword('🔑'.repeat(size));
  }
  const password = randomBytes(4).toString('hex');
  await Vault.write(data, password);
  Vault.lock();
  assert.deepEqual(await Vault.unlock(password), data);
});

test('changing a local vault password preserves requests, environments and the last good record', async t => {
  const { saved, mock } = mockStorage(t);
  const old = randomBytes(16).toString('hex'), next = randomBytes(4).toString('hex');
  const secret = randomBytes(20).toString('hex');
  const data = { requests: [{id:'one', envId:'test', request:M.normalize({url:'{{host}}/check'})}],
    environments: [{id:'test', vars:[row('host', 'https://qa.test'), { ...row('token', secret), secret:true }]}] };
  await Vault.write(data, old);
  const first = saved.get(Vault.slot);
  await assert.rejects(Vault.changePassword('incorrect', next), /비밀번호/);
  await assert.rejects(Vault.changePassword(old, next.slice(1)), /8~128자/);
  await assert.rejects(Vault.write(data, next), /기존 보관함/);
  assert.ok(saved.get(Vault.slot) === first);
  const setter = mock.setItem;
  mock.setItem = () => { throw Error(); };
  await assert.rejects(Vault.changePassword(old, next), /저장 공간/);
  assert.ok(saved.get(Vault.slot) === first && Vault.open());
  mock.setItem = setter;
  await Vault.write(data);
  const latest = saved.get(Vault.slot);
  const changing = Vault.changePassword(old, next);
  saved.set(Vault.slot, first);
  await assert.rejects(changing, /다른 창/);
  assert.ok(saved.get(Vault.slot) === first);
  saved.set(Vault.slot, latest);
  Vault.lock();
  await assert.rejects(Vault.changePassword('incorrect', next), /비밀번호/);
  assert.ok(!Vault.open() && saved.get(Vault.slot) === latest);
  const reopened = await Vault.changePassword(old, next);
  assert.ok(Vault.open() && JSON.stringify(reopened) === JSON.stringify(data));
  const updated = saved.get(Vault.slot);
  assert.ok(![secret, old, next, 'qa.test'].some(v => updated.includes(v)));
  assert.ok(JSON.parse(updated).salt !== JSON.parse(latest).salt);
  assert.ok(JSON.parse(updated).iv !== JSON.parse(latest).iv);
  await Vault.write(reopened);
  Vault.lock();
  await assert.rejects(Vault.unlock(old));
  assert.ok(JSON.stringify(await Vault.unlock(next)) === JSON.stringify(data));
  await Vault.changePassword(next, old);
  Vault.lock();
  assert.ok(JSON.stringify(await Vault.unlock(old)) === JSON.stringify(data));
});

test('encrypted storage round trip, authentication, stale tabs and storage failure', async t => {
  const { saved, mock } = mockStorage(t);
  const pw = randomBytes(24).toString('hex');
  const secret = randomBytes(24).toString('hex');
  const input = { requests: [{ request: { name: 'local', body: secret } }], environments: [] };
  assert.equal(Vault.exists(), false);
  await Vault.write(input, pw);
  const first = saved.get(Vault.slot);
  assert.ok(!first.includes(pw) && !first.includes(secret));
  await Vault.write(input);
  const latest = saved.get(Vault.slot);
  assert.ok(first !== latest);
  Vault.lock();
  await assert.rejects(Vault.unlock('incorrect'));
  assert.equal(Vault.open(), false);
  assert.ok((await Vault.unlock(pw)).requests[0].request.body === secret);
  saved.set(Vault.slot, first);
  await assert.rejects(Vault.write(input), /다른 창/);
  saved.set(Vault.slot, latest);
  mock.setItem = () => { throw Error(); };
  await assert.rejects(Vault.write(input), /저장 공간/);
  assert.ok(saved.get(Vault.slot) === latest);
});
