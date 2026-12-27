'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createPreview } = require('./server.cjs');
const { credentials } = require('./credentials.cjs');
const { fixture } = require('./test-server.cjs');

async function login(response) {
  const r = await response;
  assert.equal(r.status, 303);
  const header = r.headers.get('set-cookie');
  assert.ok(header.includes('HttpOnly') && header.includes('SameSite=Strict'));
  return header.split(';')[0];
}

const get = (branch, cookie = '', route = '') => fetch(branch.base + route, { headers: { cookie } });

test('a missing sibling branch serves login only and ignores uncommitted sibling files', async t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rossi-single-branch-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet', '--initial-branch=feature/automation-tool', repo]);
  const preview = path.join(repo, 'dev-tools', 'preview');
  fs.mkdirSync(preview, { recursive: true });
  for (const file of ['server.cjs', 'service.cjs', 'pages.cjs', 'credentials.cjs', 'login.css']) {
    fs.copyFileSync(path.join(__dirname, file), path.join(preview, file));
  }
  const sibling = path.join(repo, 'dev-tools', 'api');
  fs.mkdirSync(sibling);
  fs.writeFileSync(path.join(sibling, 'editor.html'), 'uncommitted');
  fs.writeFileSync(path.join(sibling, 'editor.js'), 'uncommitted');
  const server = require(path.join(preview, 'server.cjs')).createPreview('api', { directory: path.join(repo, 'state') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  assert.match(await (await fetch(base)).text(), /action="login"/);
  assert.equal((await fetch(base + 'assets/editor.js')).status, 404);
});

test('only the two feature branches can serve a preview, never a public file tree', async t => {
  assert.throws(() => createPreview('main'));
  assert.throws(() => createPreview('../api'));
  const a = await fixture(t)('automation');
  const r = await get(a, 'ROSSITOOLSSESSID=ignored');
  assert.match(r.headers.get('cache-control'), /no-store/);
  const page = await r.text();
  assert.ok(!page.includes(a.code) && !page.includes('id="add"'));
  for (const path of ['assets/editor.js', 'assets/editor.css', 'assets/scenario.js']) {
    assert.equal((await get(a, '', path)).status, 401);
  }
  for (const path of ['editor.html', 'index.html', 'README.md', 'tests/editor.test.cjs',
    '../api/', '../.git/config', '../app/auth.php', 'automation.auth', '?tool=automation']) {
    assert.equal((await get(a, '', path)).status, 404);
  }
  assert.equal((await a.post('login', {}, { origin: 'http://localhost' })).status, 403);
  assert.equal((await a.post('login', { password: 'a'.repeat(4097) })).status, 413);
});

test('first setup is owner-only and one-use, passwords are never stored verbatim', async t => {
  const a = await fixture(t)('automation');
  assert.equal(fs.statSync(a.directory).mode & 0o777, 0o700);
  assert.equal(fs.statSync(a.file).mode & 0o777, 0o600);
  for (const values of [
    { code: '', password: a.password, confirm: a.password },
    { code: a.code, password: a.password, confirm: '' },
    { code: a.code, password: 'short', confirm: 'short' },
    { code: a.code, password: a.code, confirm: a.code },
  ]) assert.equal((await a.post('login', values)).status, 401);
  const session = await login(a.setup());
  const stored = fs.readFileSync(a.file, 'utf8');
  assert.ok(stored.startsWith('scrypt:') && !stored.includes(a.password) && !stored.includes(a.code));
  assert.equal((await a.post('login', { code: a.code, password: a.code, confirm: a.code })).status, 401);
  assert.equal((await get(a, session, 'assets/editor.js')).status, 200);
  fs.chmodSync(a.file, 0o644);
  assert.equal((await get(a, session)).status, 503);
  fs.unlinkSync(a.file);
  assert.equal((await get(a, session)).status, 503);
});

test('branch codes, passwords, cookies, failed attempts and resets are independent', async t => {
  const serve = fixture(t);
  let time = 0;
  const a = await serve('automation', () => time);
  const b = await serve('api', () => time);
  assert.ok(a.code !== b.code);
  assert.equal((await a.post('login', { code: b.code, password: b.password, confirm: b.password })).status, 401);
  const first = await login(a.setup());
  const second = await login(b.setup());
  const [key] = first.split('=');
  assert.ok(key !== second.split('=')[0] && key !== 'ROSSITOOLSSESSID');
  for (const cookie of [second, key + '=' + second.split('=')[1], 'ROSSITOOLSSESSID=' + first.split('=')[1]]) {
    assert.equal((await get(a, cookie, 'assets/scenario.js')).status, 401);
  }
  assert.match(await (await get(b, first)).text(), /name="password"/);
  assert.equal((await b.post('login', { password: a.password })).status, 401);
  for (let i = 0; i < 5; i++) assert.equal((await a.post('login', { password: b.password })).status, 401);
  assert.equal((await a.post('login', { password: a.password })).status, 429);
  assert.equal((await b.post('login', { password: b.password })).status, 303);
  time += 61000;
  const active = await login(a.post('login', { password: a.password }));
  assert.equal((await get(a, active, 'assets/editor.js')).status, 200);
  credentials('automation', a.directory).reset();
  assert.equal((await get(a, active, 'assets/editor.js')).status, 401);
  assert.equal((await a.post('login', { password: a.password })).status, 401);
  assert.match(await (await get(b, second)).text(), /action="logout"/);
});

test('logout, expiry and a server restart invalidate old sessions', async t => {
  let time = 0;
  const serve = fixture(t);
  const a = await serve('automation', () => time);
  const cookie = await login(a.setup());
  assert.equal((await a.post('logout', {}, { cookie, origin: 'null' })).status, 403);
  assert.equal((await get(a, cookie, 'assets/editor.css')).status, 200);
  assert.equal((await a.post('logout', {}, { cookie })).status, 303);
  assert.equal((await get(a, cookie, 'assets/editor.css')).status, 401);
  const active = await login(a.post('login', { password: a.password }));
  time += 3600000;
  assert.equal((await get(a, active, 'assets/editor.css')).status, 401);
  const another = await login(a.post('login', { password: a.password }));
  const other = await serve('automation');
  assert.equal((await get(other, another, 'assets/editor.css')).status, 401);
  assert.equal((await other.post('login', { password: a.password })).status, 303);
});
