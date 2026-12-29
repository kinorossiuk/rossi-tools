// Browser to PHP with a disposable password, no production access.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { createHash, createHmac, scryptSync, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const playwright = require('playwright');

const root = path.resolve(__dirname, '..');
const hash = text => createHash('sha256').update(text).digest('hex');
const password = 'CBT 실험용 🔑 ' + randomBytes(16).toString('hex');
const salt = randomBytes(16);
const raw = scryptSync(password, salt, 32, { N:32768, r:8, p:3, maxmem:67108864 });
const key = createHmac('sha256', raw).update('rossiuk.xyz/cbt/automation/v1').digest('hex');
async function serve(t, api = false, ai = false, sitePassword = '') {
  const prefix = api ? 'cbt-api-' : 'cbt-';
  const route = api ? '/cbt/api/' : '/cbt/automation/';
  const credential = createHmac('sha256', raw).update('rossiuk.xyz' + route + 'v1').digest('hex');
  const registration = [randomBytes(32).toString('hex'), salt.toString('hex'), credential].join(':');
  const ticket = hash(registration);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rossi-cbt-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const web = path.join(dir, 'web');
  if (sitePassword) {
    const bcrypt = data => execFileSync(process.env.PHP_BIN || 'php',
      ['-r','echo password_hash(stream_get_contents(STDIN), PASSWORD_BCRYPT, ["cost"=>11]);'],
      {input:data, encoding:'utf8'});
    fs.writeFileSync(path.join(dir,'security.php'), "<?php return ['password_hash'=>'" + bcrypt(sitePassword) + "'];",
      {mode:0o600});
    const apiKey = createHmac('sha256', raw).update('rossiuk.xyz/cbt/api/v1').digest('hex');
    fs.writeFileSync(path.join(dir,'cbt-api-login'),
      [randomBytes(32).toString('hex'), salt.toString('hex'), bcrypt(apiKey)].join(':'), {mode:0o600});
    for (const file of ['tools','static']) fs.cpSync(path.join(root,file),path.join(web,file),{recursive:true});
    for (const slug of ['automation','api']) {
      const data = fs.readFileSync(path.join(root,'tmp','tool-' + slug + '.html'));
      fs.writeFileSync(path.join(dir,'tool-' + slug + '-' + hash(data) + '.html'),data,{mode:0o600});
    }
  }
  for (const file of ['index.php', 'app', 'static/scrypt-3.0.1.js']) {
    fs.cpSync(path.join(root, file), path.join(web, file), {recursive:true});
  }
  const files = api ? ['cbt-api.html'] : ['cbt-editor.html'];
  for (const file of files) {
    const data = fs.readFileSync(path.join(root, 'tmp', file));
    fs.writeFileSync(path.join(dir, prefix + hash(data) + path.extname(file)), data, {mode:0o600});
  }
  if (ai) {
    for (const name of api ? ['ai-api'] : ['ai-tc', 'ai-automation']) {
      const data = fs.readFileSync(path.join(root, 'tmp', 'cbt-' + name + '.html'));
      fs.writeFileSync(path.join(dir, 'cbt-' + name + '-' + hash(data) + '.html'), data, {mode:0o600});
    }
  }
  fs.writeFileSync(path.join(dir, prefix + 'allow-' + ticket), ticket, {mode:0o600});
  const router = path.join(dir, 'router.php');
  fs.writeFileSync(router, `<?php
    if (str_starts_with($_SERVER['REQUEST_URI'], '/static/')) return false;
    if (preg_match('~^/tools/([a-z0-9-]+)/?$~', explode('?', $_SERVER['REQUEST_URI'])[0], $slug)) {
      $_GET['tool'] = $slug[1];
    }
    require __DIR__ . '/web/index.php';
  `);
  const php = spawn(process.env.PHP_BIN || 'php', ['-S', '127.0.0.1:0', '-t', web, router],
    { env:{...process.env, ROSSI_TOOLS_SECURITY_DIR:dir}, stdio:['ignore','ignore','pipe'] });
  t.after(() => php.kill());
  const url = await new Promise((resolve, reject) => {
    php.once('error', reject);
    php.once('exit', () => reject(new Error('Temporary server exited')));
    php.stderr.on('data', data => {
      const match = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) resolve(match[0] + route);
    });
  });
  const res = await fetch(url, {method:'POST', headers:{ 'X-Rossi-CBT-Enroll':ticket },
    body:new URLSearchParams({registration})});
  assert.equal(res.status, 204);
  fs.renameSync(path.join(dir, prefix + 'request-' + ticket), path.join(dir, prefix + 'login'));
  return url;
}

async function checkUrls(page, example) {
  page.on('dialog', dialog => dialog.accept());
  const path = 'localhost:8080/order?next=http://test.invalid/#row';
  const url = value => page.fill('#start-url', value);
  const protocol = () => page.inputValue('#url-protocol');
  assert.equal(await protocol(), 'https://');
  await url(path);
  assert.equal(await page.textContent('#destination'), 'https://' + path);
  await page.selectOption('#url-protocol', 'http://');
  assert.ok((await page.textContent('#code')).includes('"http://' + path + '"'));
  await url(' HTTPS://example.com:8443/a?test=1#top ');
  assert.equal(await protocol(), 'https://');
  assert.equal(await page.inputValue('#start-url'), 'example.com:8443/a?test=1#top');
  await url('http://[::1]:8000/');
  assert.equal(await protocol(), 'http://');
  assert.equal(await page.textContent('#destination'), 'http://[::1]:8000/');
  for (const bad of ['', 'ftp://test.invalid', 'file:///tmp/example', 'https://http://bad.invalid',
                     'https:///bad.invalid', 'javascript:alert(1)', 'user:pass@bad.invalid', 'site.test:99999']) {
    await url(bad);
    assert.equal(await page.isDisabled('#save'), true, bad);
    assert.equal(await page.isDisabled('#download'), true, bad);
  }
  await url('HTTP://' + path);
  await page.click('#transfer');
  const project = JSON.parse(await page.inputValue('#json-text'));
  assert.deepEqual(project, { ...example, config: { ...example.config, url: 'http://' + path } });
  await page.click('#json-close');
  await page.click('#reset');
  assert.equal(await protocol(), 'https://');
  assert.equal(await page.inputValue('#start-url'), '');
  await page.click('#transfer');
  await page.fill('#json-text', JSON.stringify(project));
  await page.click('#json-load');
  assert.equal(await protocol(), 'http://');
  assert.equal(await page.inputValue('#start-url'), path);
  await page.click('[data-tool=appium]');
  assert.equal(await protocol(), 'https://');
  assert.equal(await page.inputValue('[name=serverUrl]'), 'http://127.0.0.1:4723');
  await url('mobile.test/path');
  await page.selectOption('[name=target]', 'app');
  assert.equal(await page.isVisible('#url-protocol'), false);
  assert.equal(await page.isVisible('#start-url'), false);
  await page.selectOption('[name=target]', 'web');
  assert.equal(await page.textContent('#destination'), 'https://mobile.test/path');
  await page.selectOption('[name=platform]', 'ios');
  await url('http://ios.test/');
  await page.selectOption('[name=platform]', 'android');
  assert.equal(await protocol(), 'https://');
  await page.click('[data-tool=playwright]');
  assert.equal(await protocol(), 'http://');
  assert.equal(await page.inputValue('#start-url'), path);
}

async function checkPractice(page, screenshot) {
  // An existing scenario, unfinished form and a code preview used to hide the entry point.
  const path = await page.inputValue('#start-url');
  const steps = await page.locator('#steps li').allInnerTexts();
  await page.fill('#selector', '#still-editing');
  await page.click('#preview');
  assert.equal(await page.isVisible('#empty'), false);
  assert.equal(await page.isVisible('#example'), true);
  await page.click('#example');
  assert.equal(await page.textContent('#example'), '내 작업으로');
  assert.equal(await page.inputValue('#start-url'), 'rossi-demo.test/');
  assert.equal(await page.isVisible('#try-demo'), true);
  await page.fill('#selector', '#example-only');
  for (const width of [320, 390, 656, 740, 960, 1024, 1280]) {
    await page.setViewportSize({width, height: 520});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    for (const id of ['#mode', '#example', '#try-demo']) {
      const box = await page.locator(id).boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= 520,
        id + ' visible at ' + width);
    }
    if (width === 390 || width === 740) await screenshot('practice-' + width);
  }
  await page.setViewportSize({width:1280, height:632});
  await page.click('#example');
  assert.equal(await page.inputValue('#url-protocol'), 'http://');
  assert.equal(await page.inputValue('#start-url'), path);
  assert.deepEqual(await page.locator('#steps li').allInnerTexts(), steps);
  assert.equal(await page.inputValue('#selector'), '#still-editing');
  assert.equal(await page.textContent('#example'), '예시로 시작');
  await page.click('#example');
  assert.equal(await page.inputValue('#selector'), '#example-only');
  await page.click('[data-tool=appium]');
  assert.equal(await page.textContent('#example'), '예시로 시작');
  await page.click('#example');
  assert.equal(await page.isVisible('#try-demo'), false);
  await page.click('#example');
  assert.equal(await page.inputValue('#start-url'), 'mobile.test/path');
  await page.click('[data-tool=playwright]');
  assert.equal(await page.inputValue('#start-url'), path);
  await page.click('#example');
  await page.click('#reset');
  assert.equal(await page.inputValue('#start-url'), path);
  assert.deepEqual(await page.locator('#steps li').allInnerTexts(), steps);
}

async function checkGuide(page, screenshot) {
  const hosts = {
    dex: ['DeX', 'dex.sh'], mac: ['macOS', 'macos.command'], win: ['Windows', 'windows.cmd'],
  };
  const selectHost = os => page.click('#guide [data-host=' + os + ']');
  async function checkDownload(os, target) {
    const [name, source] = hosts[os];
    await selectHost(os);
    assert.equal(await page.inputValue('#host'), os);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#setup-download')]);
    const installer = 'Rossi-' + name + '-' + target + path.extname(source);
    assert.equal(download.suggestedFilename(), installer);
    const content = fs.readFileSync(await download.path(), 'utf8');
    const expected = fs.readFileSync(path.join(root, 'bin/cbt/setup', source), 'utf8').replace('@TARGET@', target);
    assert.equal(content, os === 'win' ? expected.replace(/\n/g, '\r\n') : expected);
    assert.ok((await page.textContent('#setup-install')).includes(installer));
    assert.ok((await page.textContent('#setup-run')).endsWith(installer + '" run'));
    assert.equal((await page.textContent('#setup-source')).replace(/\r/g, ''), expected);
    const server = target === 'android' ? os !== 'dex' : target === 'ios' && os === 'mac';
    assert.equal(await page.isVisible('#setup-server'), server);
    if (server) assert.ok((await page.textContent('#setup-server')).endsWith(installer + '" server'));
  }
  await page.selectOption('#host', 'dex');
  await page.click('#setup-open');
  await screenshot('dex-setup');
  for (const os of Object.keys(hosts)) await checkDownload(os, 'chromium');
  for (const width of [320, 390, 740, 1024, 1280]) {
    await page.setViewportSize({ width, height: 632 });
    await page.locator('#installer-source summary').click();
    assert.equal(await page.evaluate(() => {
      const g = document.getElementById('guide');
      return g.scrollWidth <= g.clientWidth;
    }), true, 'guide width ' + width);
    await page.locator('#installer-source summary').click();
  }
  await page.click('#writing-page');
  assert.equal(await page.isVisible('#web-guide'), true);
  await page.click('#close');
  await page.selectOption('#host', 'dex');
  await page.selectOption('[name=browser]', 'firefox');
  assert.equal(await page.isVisible('#host-hint'), true);
  await page.click('#setup-open');
  assert.equal(await page.isDisabled('#setup-download'), true);
  await checkDownload('mac', 'firefox');
  await page.click('#close');
  await page.selectOption('[name=browser]', 'webkit');
  await page.click('#setup-open');
  await checkDownload('win', 'webkit');
  await page.click('#close');
  await page.click('[data-tool=appium]');
  for (const target of ['android', 'ios']) {
    await page.selectOption('[name=platform]', target);
    await page.click('#setup-open');
    for (const os of Object.keys(hosts)) await checkDownload(os, target);
    await screenshot(target + '-setup');
    await page.click('#close');
  }
  await page.click('#help');
  assert.equal(await page.isVisible('#ios-guide'), true);
  assert.equal(await page.isVisible('#android-guide'), false);
  await page.click('#close');
  await page.selectOption('[name=platform]', 'android');
  await page.selectOption('[name=target]', 'app');
  await page.click('#setup-open');
  await selectHost('mac');
  assert.match(await page.textContent('#setup-device'), /Activity/);
  await page.click('#close');
}

async function fixtureApi(t, site) {
  const requests = [];
  let preflight = 0;
  const server = require('node:http').createServer(async (req, res) => {
    if (req.url !== '/denied') res.setHeader('Access-Control-Allow-Origin', site);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-case');
    res.setHeader('Access-Control-Expose-Headers', 'x-result');
    if (req.method === 'OPTIONS') {
      preflight++;
      res.writeHead(204).end();
      return;
    }
    let body = '';
    for await (const part of req) body += part;
    requests.push({ method:req.method, path:req.url, body, headers:req.headers });
    if (req.url === '/slow') return;
    if (req.url === '/redirect') { res.writeHead(302, {Location:'/unexpected'}).end(); return; }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Result', 'visible');
    res.setHeader('X-Private', 'invisible');
    res.statusCode = req.url === '/missing' ? 404 : req.method === 'POST' ? 201 : 200;
    res.end(req.url === '/large' ? 'x'.repeat(2097153) :
      JSON.stringify({ status: '접수', method: req.method, path: req.url, content:body ? JSON.parse(body) : null }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { requests, origin: 'http://127.0.0.1:' + server.address().port, preflights: () => preflight };
}

async function testApiEditor(t, engine) {
  const url = await serve(t, true);
  const site = new URL(url).origin;
  const target = await fixtureApi(t, site);
  const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
    ? {executablePath:process.env.CHROME_BIN} : {});
  t.after(() => browser.close());
  const errors = [];
  const originalPass = randomBytes(engine === 'chromium' ? 4 : engine === 'webkit' ? 64 : 6).toString('hex');
  const vaultPass = randomBytes(6).toString('base64url');
  const privateValue = randomBytes(17).toString('hex');
  const observe = page => {
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => {
      // WebKit also reports the intentional cross-origin refusal as a page event.
      if (engine === 'webkit' && e.message.includes(new URL(target.origin).host + '/denied due to access control checks')) return;
      errors.push(e.message.slice(0, 100));
    });
    page.on('console', msg => {
      if (msg.type() === 'error' && /Content.Security.Policy|Refused to|integrity/i.test(msg.text())) errors.push('CSP violation');
    });
    page.on('request', req => {
      const addr = new URL(req.url());
      if (addr.origin === target.origin || addr.protocol === 'blob:') return;
      if (addr.origin !== site) errors.push('unexpected target');
      const body = req.postData() || '';
      if (addr.search || (req.method() === 'POST' &&
        [...new URLSearchParams(body).keys()].some(name => !['csrf', 'action', 'cbt_key'].includes(name)))) errors.push('unexpected data');
      if ([privateValue, originalPass, vaultPass, target.origin, 'rossi-api=', '주문 추가'].some(v => (req.url() + body).includes(v))) {
        errors.push('request data sent to CBT');
      }
    });
  };
  const login = async (page, address) => {
    observe(page);
    await page.goto(address);
    assert.equal(await page.locator('#send').count(), 0);
    assert.doesNotMatch(await page.innerText('body'), /실행판|설치|ZIP/);
    await page.fill('#password', password);
    await page.click('#cbt-login button');
    await page.waitForSelector('#send');
    assert.match(await page.innerText('#link-state'), /24시간/);
    const session = (await page.context().cookies(url)).find(c => c.name === 'ROSSIAPICBTSESSID');
    assert.ok(session.httpOnly && session.path === '/cbt/api/' && session.sameSite === 'Strict');
    assert.equal(await page.locator('#download, [value=download]').count(), 0);
  };
  const ctx = await browser.newContext({viewport:{width:1280,height:632}, locale:'ko-KR'});
  const page = await ctx.newPage();
  const screenshot = async name => {
    if (process.env.CBT_SHOTS && engine === 'chromium') {
      fs.mkdirSync(process.env.CBT_SHOTS, {recursive:true});
      await page.screenshot({fullPage:true, path:path.join(process.env.CBT_SHOTS, 'api-' + name + '.png')});
    }
  };
  const waitDialog = async (p, title) => p.waitForFunction(s => document.querySelector('#modal').open &&
    document.querySelector('#dialog-title').textContent === s, title);
  const submit = async p => {
    await p.click('#confirm');
    await p.waitForSelector('#modal', { state:'hidden' });
  };
  const varValue = async (p, key) => {
    const keys = await p.locator('.env-vars [aria-label="변수 이름"]').evaluateAll(nodes => nodes.map(n => n.value));
    assert.ok(keys.includes(key), 'missing variable ' + key);
    return p.locator('.env-vars [aria-label="값"]').nth(keys.indexOf(key));
  };
  await login(page, url);
  assert.equal(await page.inputValue('#url'), '');
  assert.doesNotMatch(await page.innerText('body'), /바로 쓰는 예제|실행판|설치/);
  for (const [width,height] of [[320,682], [360,730], [780,630], [1280,632]]) {
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'overflow ' + width);
    assert.ok(await page.isVisible('#share'));
    await screenshot('blank-' + width);
  }
  await page.fill('#name', '주문 추가');
  await page.selectOption('#method', 'POST');
  const template = '{{baseUrl}}/cbt/api/orders/{{id}}?lang=ko';
  await page.fill('#url', template);
  await page.click('[data-pane=headers]');
  await page.fill('#headers [aria-label="헤더 이름"]', 'X-Case');
  await page.fill('#headers [aria-label="값"]', 'qa-{{id}}');
  await page.click('[data-pane=auth]');
  await page.selectOption('#auth-type', 'bearer');
  await page.fill('#auth-token', '{{token}}');
  await page.click('[data-pane=body]');
  await page.selectOption('#body-type', 'json');
  await page.fill('#raw', '{"name":"머그컵","quantity":{{id}}}');
  await page.click('[data-pane=checks]');
  await page.click('#checks .add-line button');
  await page.fill('#checks [aria-label="기대값"]', '201');
  await page.click('#checks .add-line button');
  await page.locator('#checks select').last().selectOption('equals');
  await page.locator('#checks [aria-label="경로 또는 헤더"]').last().fill('$.content.quantity');
  await page.locator('#checks [aria-label="기대값"]').last().fill('{{id}}');
  await page.click('#send');
  await page.waitForSelector('#empty.problem');
  assert.equal(target.requests.length, 0);
  await page.click('#bindings');
  await page.fill('[aria-label="환경 이름"]', '테스트 환경');
  for (const [key,value] of [['baseUrl',target.origin],['id','17'],['token',privateValue]]) {
    await (await varValue(page, key)).fill(value);
  }
  await page.click('#confirm');
  await waitDialog(page, '암호화 보관함 만들기');
  assert.match(await page.innerText('#dialog-content'), /8~128자/);
  await page.fill('[aria-label="보관함 비밀번호"]', originalPass.slice(0, 7));
  await page.fill('[aria-label="비밀번호 확인"]', originalPass.slice(0, 7));
  await page.click('#confirm');
  await page.waitForFunction(() => document.querySelector('#dialog-error').textContent.includes('8~128자'));
  assert.equal(await page.evaluate(() => localStorage.length), 0);
  await page.fill('[aria-label="보관함 비밀번호"]', originalPass);
  await page.fill('[aria-label="비밀번호 확인"]', originalPass);
  await submit(page);
  await page.waitForFunction(() => !!document.querySelector('#env').value);
  await page.click('#send');
  await waitDialog(page, '처음 연결하는 서버');
  assert.equal(target.requests.length, 0);
  assert.ok((await page.innerText('#dialog-content')).includes(target.origin));
  await page.click('#confirm');
  await page.waitForSelector('#metrics .review.good');
  assert.equal(target.requests.length, 1);
  assert.ok(target.preflights() >= 1);
  const sent = target.requests[0];
  assert.equal(sent.method, 'POST');
  assert.equal(sent.path, '/cbt/api/orders/17?lang=ko');
  assert.equal(sent.headers.origin, site);
  assert.equal(sent.headers['x-case'], 'qa-17');
  assert.ok(sent.headers.authorization === 'Bearer ' + privateValue);
  assert.deepEqual(JSON.parse(sent.body), {name:'머그컵', quantity:17});
  assert.ok(!sent.headers.cookie && !sent.headers.referer);
  assert.match(await page.innerText('#metrics'), /2\/2 통과/);
  await screenshot('verified');
  await page.click('[data-result=headers]');
  assert.match(await page.innerText('#output'), /x-result/i);
  assert.doesNotMatch(await page.innerText('#output'), /x-private/i);
  await page.locator('#checks [aria-label="기대값"]').last().fill('98');
  await page.waitForSelector('#metrics .review.bad');
  await page.locator('#checks [aria-label="기대값"]').last().fill('{{id}}');
  await page.waitForSelector('#metrics .review.good');
  assert.equal(target.requests.length, 1);
  await page.click('#save');
  await page.fill('[aria-label="컬렉션 이름"]', '사내 QA');
  await submit(page);
  await page.waitForSelector('#requests .item');
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  assert.ok(![originalPass, privateValue, target.origin, '주문 추가'].some(v => storage.includes(v)));
  await page.reload();
  assert.equal(await page.locator('#requests .item').count(), 0);
  await page.setViewportSize({width:360,height:730});
  await page.click('#menu');
  await page.click('#vault-change');
  await waitDialog(page, '보관함 비밀번호 변경');
  await screenshot('vault-mobile');
  assert.ok(await page.evaluate(() => document.querySelector('#modal').scrollWidth <= document.querySelector('#modal').clientWidth));
  await page.fill('[aria-label="현재 보관함 비밀번호"]', 'wrong');
  await page.fill('[aria-label="새 보관함 비밀번호"]', vaultPass);
  await page.fill('[aria-label="비밀번호 확인"]', vaultPass.slice(1));
  await page.click('#confirm');
  await page.waitForFunction(() => document.querySelector('#dialog-error').textContent.includes('일치하지'));
  await page.fill('[aria-label="비밀번호 확인"]', vaultPass);
  await page.click('#confirm');
  await page.waitForFunction(() => document.querySelector('#dialog-error').textContent.includes('맞지 않거나'));
  assert.ok(await page.evaluate(() => JSON.stringify(localStorage)) === storage);
  await page.fill('[aria-label="현재 보관함 비밀번호"]', originalPass);
  await submit(page);
  await page.waitForSelector('#requests .item');
  assert.ok(await page.evaluate(() => JSON.stringify(localStorage)) !== storage);
  await page.setViewportSize({width:1280,height:632});
  await page.reload();
  await page.click('#vault');
  await page.fill('[aria-label="보관함 비밀번호"]', originalPass);
  await page.click('#confirm');
  await page.waitForFunction(() => document.querySelector('#dialog-error').textContent.includes('맞지 않거나'));
  await page.fill('[aria-label="보관함 비밀번호"]', vaultPass);
  await submit(page);
  await page.click('#requests .item button:first-child');
  assert.equal(await page.inputValue('#url'), template);
  await page.click('#bindings');
  assert.equal(await (await varValue(page, 'id')).inputValue(), '17');
  await (await varValue(page, 'id')).fill('23');
  await submit(page);
  await page.click('#send');
  await waitDialog(page, '처음 연결하는 서버');
  await page.click('#confirm');
  await page.waitForSelector('#metrics .review.good');
  assert.equal(target.requests[1].path, '/cbt/api/orders/23?lang=ko');

  await page.click('#share');
  await waitDialog(page, 'API 설정 공유');
  const preview = page.locator('[aria-label="공유할 설정 미리보기"]');
  const defaults = JSON.parse(await preview.inputValue());
  assert.ok(defaults.variables.every(v => !v.value));
  assert.equal(defaults.requests[0].checks.length, 2);
  await page.check('[aria-label="일반 변수 값 포함"]');
  const link = await page.inputValue('[aria-label="공유 링크"]');
  assert.ok(link.startsWith(url + '#rossi-api='));
  const shared = await preview.inputValue();
  assert.ok(!shared.includes(privateValue) && !shared.includes(vaultPass) && !shared.includes('접수'));
  assert.equal(JSON.parse(shared).variables.find(v => v.key === 'token').value, '');
  assert.equal(JSON.parse(shared).variables.find(v => v.key === 'id').value, '23');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByText('JSON 파일 저장', {exact:true}).click()]);
  assert.equal(download.suggestedFilename(), 'rossi-api.json');
  const buffer = fs.readFileSync(await download.path());
  assert.ok(buffer.toString('utf8') === shared);
  await screenshot('share');
  await page.click('#close');

  const recipient = await browser.newContext({viewport:{width:360,height:730}, locale:'ko-KR'});
  const other = await recipient.newPage();
  await login(other, link);
  await waitDialog(other, '공유받은 API 열기');
  assert.equal(other.url(), url);
  assert.ok(await other.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.equal(target.requests.length, 2);
  await submit(other);
  await other.waitForFunction(() => document.querySelector('#url').value.includes('{{baseUrl}}'));
  assert.equal(await other.inputValue('#url'), template);
  await other.click('#send');
  await other.waitForSelector('#empty.problem');
  assert.match(await other.innerText('#empty-detail'), /token/);
  assert.equal(target.requests.length, 2);
  await other.click('#bindings');
  assert.equal(await (await varValue(other, 'id')).inputValue(), '23');
  await (await varValue(other, 'id')).fill('42');
  await (await varValue(other, 'token')).fill('recipient-test');
  await submit(other);
  await other.click('#send');
  await waitDialog(other, '처음 연결하는 서버');
  assert.equal(target.requests.length, 2);
  await other.click('#confirm');
  await other.waitForSelector('#metrics .review.good');
  assert.equal(target.requests[2].path, '/cbt/api/orders/42?lang=ko');
  assert.ok(target.requests[2].headers.authorization === 'Bearer recipient-test');
  assert.ok(await other.evaluate(() => localStorage.length === 0));
  await recipient.close();

  await page.click('#import');
  await page.setInputFiles('input[type=file]', {name:'team.json', mimeType:'application/json', buffer});
  await page.waitForFunction(() => document.querySelector('#dialog-content textarea').value.includes('rossi-api/v1'));
  await page.click('#confirm');
  await waitDialog(page, '공유받은 API 열기');
  await submit(page);
  await page.waitForFunction(() => document.querySelectorAll('#requests .item').length === 2);
  assert.equal(await page.inputValue('#url'), template);
  await page.click('#bindings');
  assert.ok(!(await (await varValue(page, 'token')).inputValue()));
  await (await varValue(page, 'id')).fill('78');
  await (await varValue(page, 'token')).fill('second-env-only');
  await submit(page);
  await page.click('#save');
  await page.fill('[aria-label="저장할 요청 이름"]', '가져온 요청');
  assert.equal(await page.isChecked('[aria-label="임시 환경 함께 저장"]'), false);
  await page.check('[aria-label="임시 환경 함께 저장"]');
  await submit(page);
  await page.click('#share');
  await page.check('[aria-label="일반 변수 값 포함"]');
  await page.selectOption('#share-scope', 'group');
  assert.ok(!await page.isChecked('[aria-label="일반 변수 값 포함"]'));
  const group = JSON.parse(await preview.inputValue());
  assert.equal(group.requests.length, 2);
  assert.ok(group.variables.every(v => !v.value));
  assert.ok(!JSON.stringify(group).includes('second-env-only'));
  await page.click('#close');
  await page.locator('#tabs .tab:not(.current) > button:first-child').filter({hasText:'주문 추가'}).click();
  await page.click('#bindings');
  assert.ok((await (await varValue(page, 'token')).inputValue()) === privateValue);
  await page.click('#back');
  assert.equal(target.requests.length, 3);
  await page.reload();
  await page.click('#vault');
  await page.fill('[aria-label="보관함 비밀번호"]', vaultPass);
  await submit(page);
  await page.locator('#requests .item > button:first-child').filter({hasText:'가져온 요청'}).click();
  await page.click('#bindings');
  assert.equal(await (await varValue(page, 'id')).inputValue(), '78');
  assert.ok((await (await varValue(page, 'token')).inputValue()) === 'second-env-only');
  await page.click('#back');

  await page.click('#new');
  await page.click('#quick-import');
  await page.fill('#dialog-content textarea', "curl '" + target.origin + "/missing' -H 'X-Case: valid'");
  await submit(page);
  await page.waitForFunction(() => document.querySelector('#url').value.endsWith('/missing'));
  assert.equal(await page.inputValue('#env'), '');
  await page.click('#send');
  await waitDialog(page, '처음 연결하는 서버');
  assert.equal(target.requests.length, 3);
  await page.click('#confirm');
  await page.waitForSelector('#metrics b');
  assert.match(await page.innerText('#metrics'), /404/);
  await page.click('[data-pane=checks]');
  await page.click('#checks .add-line button');
  await page.fill('#checks [aria-label="기대값"]', '404');
  await page.waitForSelector('#metrics .review.good');
  assert.equal(target.requests.length, 4);
  for (const [route, expected] of [['/denied', /CORS/], ['/large', /2MB/], ['/redirect', /리디렉션/], ['/slow', /취소/]]) {
    await page.fill('#url', target.origin + route);
    await page.click('#send');
    if (route === '/slow') await page.click('#abort');
    await page.waitForSelector('#empty.problem');
    assert.match(await page.innerText('#empty-detail'), expected);
  }
  assert.ok(!target.requests.some(r => r.path === '/unexpected'));
  const peer = await ctx.newPage();
  await peer.goto(url);
  await peer.waitForSelector('#send');
  await page.click('header form button');
  await page.waitForSelector('#cbt-login');
  await peer.waitForSelector('#cbt-login');
  assert.equal(await page.locator('#send').count(), 0);
  assert.deepEqual(errors, []);
}

// Intercept the reader before it can reach a user's devices. The PHP page,
// login, CSP and downloaded files are real. Only device and browser data are synthetic.
async function checkPicker(t, engine) {
  const url = await serve(t);
  const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
    ? {executablePath:process.env.CHROME_BIN} : {});
  t.after(() => browser.close());
  const ctx = await browser.newContext({viewport:{width:1280,height:632}, locale:'ko-KR'});
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  const errors = [], calls = [];
  const pin = String(randomBytes(4).readUInt32BE() % 100000000).padStart(8, '0');
  const token = randomBytes(32).toString('hex');
  const session = randomBytes(10).toString('hex');
  const serial = '127.0.0.1:40000';
  let target, image;
  page.on('pageerror', e => errors.push(e.name));
  await ctx.route('**/*', async route => {
    const req = route.request();
    if (req.url() === 'http://127.0.0.1:8914/rossi-screen/v1') {
      const headers = { 'Access-Control-Allow-Origin': new URL(url).origin,
        'Access-Control-Allow-Methods':'POST', 'Access-Control-Allow-Headers':'Content-Type, X-Rossi-Screen' };
      if (req.method() === 'OPTIONS') return route.fulfill({status:204,headers});
      const body = req.postDataJSON();
      const op = body.op;
      const fields = await req.allHeaders();
      if (req.method() !== 'POST' || fields.cookie || fields.referer ||
          fields['x-rossi-screen'] !== (op === 'pair' ? pin : token)) errors.push('reader isolation');
      calls.push(op);
      if (op === 'pair') target = body.target;
      if (op === 'ios' && body.session !== session) errors.push('iOS session');
      if (op === 'android' && body.serial !== (target === 'dex' ? serial : 'usb-device')) errors.push('device');
      const replies = {
        pair: {token}, stop: {stopped:true}, open: {opened:true},
        devices: {devices:[{label:'Android',serial:target === 'dex' ? serial : 'usb-device'}]},
        android: {appPackage:'com.example', appActivity:'.Home', image:image.png,
          xml:'<hierarchy><node package="com.example" text="확인" clickable="true" resource-id="com.example:id/ok" bounds="[60,100][540,180]"/>' +
              '<node package="com.example" password="true" text="private" bounds="[60,210][540,260]"/></hierarchy>'},
        ios: {image:image.png, xml:'<AppiumAUT><XCUIElementTypeApplication x="0" y="0" width="300" height="480">' +
              '<XCUIElementTypeButton name="Search" x="30" y="50" width="240" height="40"/></XCUIElementTypeApplication></AppiumAUT>'},
        web: {image:image.jpg, items:[{title:'제출',testId:'send',css:'#send',x:60,y:100,w:480,h:80,text:'제출',kind:'click'}]},
      };
      if (!Object.hasOwn(replies, op)) errors.push('unexpected operation');
      return route.fulfill({headers, json:replies[op]});
    }
    if (new URL(req.url()).origin !== new URL(url).origin) {
      errors.push('other network');
      return route.abort();
    }
    if (image) errors.push('outbound request after login');
    return route.continue();
  });
  await page.goto(url);
  await page.waitForSelector('#cbt-login button:enabled');
  assert.equal(await page.locator('#pick-device').count(), 0);
  await page.fill('#password',password);
  await page.click('#cbt-login button');
  await page.waitForSelector('#pick-device');
  image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 960;
    const pen = canvas.getContext('2d');
    pen.fillStyle = 'white'; pen.fillRect(0,0,600,960);
    pen.fillStyle = 'royalblue'; pen.fillRect(60,100,480,80);
    return {png:canvas.toDataURL().split(',')[1],jpg:canvas.toDataURL('image/jpeg').split(',')[1]};
  });
  await page.selectOption('#host','dex');
  await page.fill('#start-url','work.test');
  await page.fill('#selector','#draft');
  await page.click('#settings-toggle');
  assert.equal(await page.isVisible('#pick-web'),false);
  await page.click('#pick-device');
  await page.click('#pick-go');
  assert.match(await page.textContent('#pick-status'),/8자리/);
  assert.match(await page.textContent('#pick-command'),/Rossi-Screen-DeX.sh/);
  const download = async name => {
    const [file] = await Promise.all([page.waitForEvent('download'),page.click('#pick-download')]);
    assert.equal(file.suggestedFilename(),name);
    assert.ok(fs.statSync(await file.path()).size > 10000);
  };
  await download('Rossi-Screen-DeX.sh');
  await page.selectOption('#pick-platform','ios');
  assert.equal(await page.isVisible('#pick-go'),false);
  assert.equal(await page.isVisible('#pick-files'),true);
  await page.keyboard.press('Escape');
  // A hidden settings panel can be expanded without losing the current work draft.
  await page.click('#settings-toggle');
  await page.selectOption('#host','win');
  await page.click('#example');
  await page.click('#pick-web');
  assert.equal(await page.inputValue('#pick-url'),'https://work.test');
  await download('Rossi-Screen.zip');
  await page.fill('#pick-url','file:///test');
  await page.click('#pick-go');
  assert.match(await page.textContent('#pick-status'),/URL/);
  await page.click('#pick-close');
  await page.click('#example');
  for (const w of [320,360,740,1024,1280]) {
    await page.setViewportSize({width:w,height:632});
    await page.evaluate(()=>window.scrollTo(0,0));
    for (const id of ['#pick-device','#pick-web']) {
      const box = await page.locator(id).boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= 632);
    }
    await page.click('#pick-device');
    await page.locator('#pick-help summary').click();
    assert.ok(await page.evaluate(() => {
      const dialog=document.getElementById('pick');
      return dialog.scrollWidth <= dialog.clientWidth;
    }));
    await page.click('#pick-close');
  }
  assert.deepEqual(calls,[]);
  for (const [os,kind] of [['dex','android'],['win','android'],['mac','ios'],['win','webkit']]) {
    const web=kind==='webkit';
    await page.selectOption('#host',os);
    await page.click(web?'#pick-web':'#pick-device');
    await page.selectOption(web?'#pick-browser':'#pick-platform',kind);
    if (web) await page.fill('#pick-url','test.example/page');
    await page.fill('#pick-code',pin);
    await page.click('#pick-go');
    await page.waitForSelector('#screen');
    assert.equal(await page.isVisible('#screen-delay'),os==='dex');
    if (os==='dex') {
      await page.waitForSelector('#screen-connect:enabled');
      await page.check('#screen-defer');
      await page.click('#screen-connect');
      assert.match(await page.textContent('#screen-message'),/초 뒤/);
      await page.click('#screen-close');
      await page.click('#pick-device');
      assert.equal(await page.isVisible('#pick-pair'),false);
      await page.click('#pick-go');
      await page.waitForSelector('#screen-connect:enabled');
      assert.equal(await page.isChecked('#screen-defer'),false);
    }
    if (kind==='ios') {
      await page.fill('#screen-session',session);
      await page.click('#screen-attach');
    } else if (!web) {
      await page.click('#screen-connect');
    }
    await page.waitForSelector('#screen-stage');
    const button = page.locator('#screen-targets button');
    assert.equal(await button.count(),1);
    await button.click();
    assert.equal(await page.inputValue('#screen-action'),web?'click':'tapOn');
    await page.click('#screen-add');
    assert.match(await page.textContent('#screen-status'),/추가했습니다/);
    await page.click('#screen-close');
    if (kind==='android') {
      assert.equal(await page.inputValue('[name=appPackage]'),'com.example');
      assert.equal(await page.inputValue('[name=udid]'),os==='dex'?'':'usb-device');
    }
    if (kind==='ios') await page.fill('[name=bundleId]','com.example.shop');
    if (web) assert.equal(await page.inputValue('#selector'),'#draft');
    const code=await page.textContent('#code');
    assert.ok(code.includes(web?'getByTestId("send")':kind==='ios'?'Search':'com.example:id/ok'));
    assert.ok(![session,pin,token,serial,'private'].some(value=>code.includes(value)));
    await page.click('#pick-stop');
    await page.waitForSelector('#pick-stop',{state:'hidden'});
  }
  assert.deepEqual(calls,['pair','devices','devices','android','stop','pair','devices','android','stop',
    'pair','ios','stop','pair','open','web','stop']);
  assert.deepEqual(errors,[]);
}

async function productionTools(t, engine) {
  const sitePassword = randomBytes(18).toString('hex');
  const base = new URL(await serve(t, false, false, sitePassword)).origin;
  const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
    ? {executablePath:process.env.CHROME_BIN} : {});
  t.after(() => browser.close());
  const errors = [];
  async function context() {
    const ctx = await browser.newContext({viewport:{width:1366,height:850}, locale:'ko-KR'});
    ctx.setDefaultTimeout(13000);
    ctx.on('page', p => {
      p.on('pageerror', e => errors.push(e.message));
      p.on('console', m => {
        if (m.type() === 'error' && /Security Policy|Refused to|integrity/i.test(m.text())) errors.push('CSP');
      });
    });
    await ctx.route('**/*', r => {
      const req = r.request(), addr = new URL(req.url()), post = req.postData() || '';
      if (addr.origin !== base || addr.hash || /(?:rossi-api=|example\.test)/.test(post) ||
          (post && new URLSearchParams(post).get('password') === password)) {
        errors.push('unexpected request');
        return r.abort();
      }
      return r.continue();
    });
    return ctx;
  }
  const ctx = await context(), home = await ctx.newPage();
  const shot = async (page, label) => {
    if (process.env.CBT_SHOTS && engine === 'chromium') {
      fs.mkdirSync(process.env.CBT_SHOTS, {recursive:true});
      await page.screenshot({path:path.join(process.env.CBT_SHOTS,'tools-' + label + '.png')});
    }
  };
  async function login(page) {
    await page.waitForSelector('.access-page #password');
    assert.equal(await page.locator('.tool-menu,#cbt-login,#send,#composer').count(), 0);
    await page.fill('#password', sitePassword);
    await page.click('button.primary');
  }
  async function unlock(page, slug) {
    await page.waitForSelector('#cbt-login button:enabled');
    assert.equal(new URL(page.url()).pathname, '/tools/' + slug + '/');
    assert.equal(await page.locator('#composer,#send').count(), 0);
    assert.match(await page.innerText('h1'), slug === 'api' ? /API 검증/ : /자동화 작성/);
    await shot(page, slug + '-login');
    await page.fill('#password', password);
    await page.click('#cbt-login button');
    await page.waitForSelector(slug === 'api' ? '#send' : '#composer');
    assert.ok(await page.locator('[value=tool-logout]').count());
  }
  await home.goto(base);
  await login(home);
  await home.waitForSelector('.tool-menu');
  assert.equal(await home.locator('.tool-options a').count(), 2);
  assert.equal(await home.locator('.tool-card').count(), 7);
  assert.equal(await home.locator('a[href*="/cbt/"]').count(), 0);
  for (const width of [320,360,390,470,480,600,740,1024,1061,1280,1366]) {
    await home.setViewportSize({width, height:width === 600 ? 360 : 820});
    await home.click('.tool-menu summary');
    const inside = await home.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const menu = box('.tool-options');
      return menu.x >= 0 && menu.right <= innerWidth && menu.bottom <= innerHeight &&
        Math.abs(box('.brand').y + box('.brand').height / 2 - box('.tool-menu').y - box('.tool-menu').height / 2) < 4 &&
        Math.abs(box('.logout-form').y - box('.tool-menu').y) < 6 &&
        document.documentElement.scrollWidth <= innerWidth;
    });
    assert.ok(inside, 'topbar layout ' + width);
    if ([320,390,600,1366].includes(width)) await shot(home, 'menu-' + width);
    await home.keyboard.press('Escape');
    assert.equal(await home.locator('.tool-menu').getAttribute('open'), null);
  }
  const choose = async slug => {
    await home.click('.tool-menu summary');
    const [p] = await Promise.all([ctx.waitForEvent('page'),home.click('.tool-options a[href="/tools/' + slug + '/"]')]);
    await unlock(p, slug);
    assert.equal(await p.evaluate(() => !!window.opener), false);
    return p;
  };
  const auto = await choose('automation');
  await auto.click('#example');
  assert.equal(await auto.locator('#steps li').count(), 3);
  assert.equal(await auto.isVisible('#pick-device'), true);
  await shot(auto, 'automation');
  const api = await choose('api');
  await api.fill('#url','https://example.test/orders/123');
  await api.click('#share');
  const link = await api.inputValue('[aria-label="공유 링크"]');
  assert.ok(link.startsWith(base + '/tools/api/#rossi-api='));
  await api.click('#close');
  await shot(api, 'api');
  // A recipient needs both passwords. The request travels as a local fragment.
  const recipient = await context(), other = await recipient.newPage();
  await other.goto(link);
  await login(other);
  await unlock(other, 'api');
  await other.waitForFunction(() => document.querySelector('#dialog-title')?.textContent === '공유받은 API 열기');
  assert.equal(other.url(), base + '/tools/api/');
  await other.click('#confirm');
  await other.waitForFunction(() => document.querySelector('#url').value.includes('orders/123'));
  await recipient.close();
  await auto.click('.logout button');
  await auto.waitForSelector('#cbt-login');
  await api.reload();
  await api.waitForSelector('#send');
  await home.goto(base + '/tools/json/');
  assert.equal(await home.isVisible('.tool-menu summary'), true);
  await home.goto(base + '/tools/json/?panel=1');
  assert.equal(await home.locator('.tool-menu').count(), 0);
  await home.goto(base + '/tools/split/');
  assert.equal(await home.locator('.tool-menu,.split-board a[href="/tools/api/"]').count(), 0);
  await home.goto(base);
  await home.click('.logout-form button');
  await home.waitForSelector('.access-page');
  await api.waitForSelector('.access-page');
  assert.equal(await api.locator('#send,#cbt-login').count(), 0);
  await login(api);
  await api.waitForSelector('#cbt-login');
  assert.equal(await api.locator('#send').count(), 0);
  assert.deepEqual(errors, []);
}

async function aiPages(t, engine) {
  const automation = await serve(t, false, true);
  const api = await serve(t, true, true);
  const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
    ? {executablePath:process.env.CHROME_BIN} : {});
  t.after(() => browser.close());
  const ctx = await browser.newContext({locale:'ko-KR'});
  const errors = [];
  ctx.setDefaultTimeout(13000);
  await ctx.route('**/*', route => {
    const r = route.request(), url = new URL(r.url());
    if (url.protocol === 'blob:') return route.continue();
    if (![automation, api].some(base => new URL(base).origin === url.origin) ||
        !/^\/(?:cbt\/ai-(?:api|tc|automation)\/|static\/scrypt-3\.0\.1\.js)$/.test(url.pathname) ||
        url.search || (r.method() === 'POST' && [...new URLSearchParams(r.postData()).keys()]
          .some(field => !['action', 'csrf', 'cbt_key'].includes(field)))) {
      errors.push('unexpected network activity');
      return route.abort();
    }
    return route.continue();
  });
  async function open(name) {
    const page = await ctx.newPage();
    const route = '/cbt/ai-' + name + '/';
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => {
      if (m.type() === 'error' && /Security Policy|Refused to|integrity/i.test(m.text())) errors.push('CSP');
    });
    await page.goto(new URL(route, name === 'api' ? api : automation).href);
    assert.equal(await page.locator('#ai-needs,#ai-draft').count(), 0);
    assert.equal(await page.getAttribute('#cbt-login', 'action'), route);
    await page.fill('#password', password);
    await page.click('#cbt-login button');
    await page.waitForSelector(name === 'tc' ? '#ai-needs' : '#ai-draft');
    assert.match(await page.title(), /^AI /);
    const cookies = await ctx.cookies(page.url());
    assert.equal(cookies.filter(c => c.path === route && c.httpOnly && c.sameSite === 'Strict').length, 1);
    for (const width of [320,390,740,960,1280]) {
      await page.setViewportSize({width, height:width < 700 ? 800 : 720});
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' ' + width);
      if (process.env.CBT_SHOTS && engine === 'chromium' && [320,1280].includes(width)) {
        await page.screenshot({path:path.join(process.env.CBT_SHOTS, 'ai-' + name + '-' + width + '.png')});
      }
    }
    return page;
  }
  const tc = await open('tc');
  await tc.click('#sample');
  assert.equal(await tc.locator('article').count(), 2);
  assert.match(await tc.inputValue('#ai-prompt'), /주문 번호/);
  await tc.fill('article:first-child input', '수정한 제목');
  const pending = tc.waitForEvent('download');
  await tc.click('#save');
  const data = JSON.parse(fs.readFileSync(await (await pending).path(), 'utf8'));
  assert.equal(data[0].title, '수정한 제목');
  await tc.click('#ai-result');
  await tc.fill('#json', JSON.stringify([data[0], {title:'미완성'}]));
  await tc.click('#load');
  assert.match(await tc.innerText('#error'), /2번째/);
  assert.equal(await tc.locator('article').count(), 2);
  await tc.fill('#json', JSON.stringify([{...data[0], title:'<b>문자열</b>'}]));
  await tc.click('#load');
  assert.equal(await tc.inputValue('article:last-child input'), '<b>문자열</b>');
  const auto = await open('automation');
  await auto.fill('#start-url', 'private.test/hidden');
  await auto.click('#ai-draft');
  await auto.fill('#ai-needs', '주문 화면 확인');
  assert.match(await auto.inputValue('#ai-prompt'), /playwright/);
  assert.doesNotMatch(await auto.inputValue('#ai-prompt'), /private\.test/);
  await auto.click('#ai-sample');
  auto.on('dialog', d => d.accept());
  await auto.click('#json-load');
  assert.equal(await auto.locator('#steps li').count(), 3);
  await auto.click('[data-tool=appium]');
  await auto.click('#ai-draft');
  assert.match(await auto.inputValue('#ai-prompt'), /appium/);
  await auto.click('#ai-result');
  assert.equal(await auto.inputValue('#json-text'), '');
  await auto.click('#json-close');
  const request = await open('api');
  await request.fill('#url', 'https://private.test/hidden');
  await request.click('#ai-draft');
  await request.fill('#ai-needs', '주문 번호로 주문 조회');
  assert.match(await request.inputValue('#ai-prompt'), /Postman/);
  assert.doesNotMatch(await request.inputValue('#ai-prompt'), /private\.test/);
  await request.check('#dialog-content input[type=checkbox]');
  await request.click('#confirm');
  await request.waitForFunction(() => document.getElementById('dialog-title').textContent === '요청 가져오기');
  await request.click('#confirm');
  await request.waitForFunction(() => document.getElementById('url').value.includes('example.test/orders'));
  assert.equal(await request.evaluate(() => ApiLibrary.slot), 'rossi.ai-api.library.v1');
  for (const page of [tc, auto, request]) {
    await page.click('form[action^="/cbt/ai-"] button');
    await page.waitForSelector('#cbt-login');
    if (page === tc) assert.equal(await auto.isVisible('#ai-draft'), true);
  }
  assert.deepEqual(errors, []);
}

for (const engine of (process.env.ENGINES || 'chromium').split(',')) {
  test(engine + ' production tools menu, login, unlock, sharing and logout', {timeout:110000},
    t => productionTools(t, engine));
  test(engine + ' private AI CBT pages, prompts and round trips', {timeout:100000}, t => aiPages(t, engine));
  test(engine + ' CBT screen picker, paired requests, draft isolation and device steps', {timeout:80000},
    t => checkPicker(t,engine));
  test(engine + ' API CBT browser requests, vault, link, JSON and logout', {timeout:100000}, t => testApiEditor(t, engine));

  test(engine + ' CBT password, URL, OS installers, demo, export and logout', {timeout:110000}, async t => {
    const url = await serve(t);
    const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
      ? {executablePath: process.env.CHROME_BIN} : {});
    t.after(() => browser.close());
    const ctx = await browser.newContext({viewport:{width:1280,height:632}, locale:'ko-KR'});
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', msg => {
      if (msg.type() === 'error' && /Security Policy|Refused to|integrity/i.test(msg.text())) errors.push(msg.text().slice(0,140));
    });
    let loginCount = 0;
    await ctx.route('**/*', route => {
      const request = route.request();
      if (new URL(request.url()).origin !== new URL(url).origin) {
        errors.push('Unexpected network request');
        return route.abort();
      }
      if (request.method() === 'POST') {
        const fields = new URLSearchParams(request.postData());
        if (fields.get('action') === 'login') {
          loginCount++;
          if (fields.has('password') || fields.get('cbt_key') === raw.toString('hex')
              || (loginCount === 2 && fields.get('cbt_key') !== key)) errors.push('Unexpected credential');
        }
      }
      return route.continue();
    });
    const screenshot = async label => {
      // WebKit injects a temporary inline stylesheet for screenshots, which trips the real CSP.
      if (engine !== 'webkit' && process.env.CBT_SHOTS) {
        fs.mkdirSync(process.env.CBT_SHOTS, {recursive:true});
        await page.screenshot({caret:'initial', path: path.join(process.env.CBT_SHOTS, engine + '-' + label + '.png')});
      }
    };
    await page.goto(url);
    await page.waitForSelector('#cbt-login button:enabled');
    assert.equal(await page.locator('#composer').count(), 0);
    await screenshot('login');
    await page.fill('#password', 'not-the-test-password');
    await page.press('#password', 'Enter');
    await page.waitForSelector('#error:not(:empty)');
    assert.match(await page.textContent('#error'), /남은 시도 4회/);
    await page.fill('#password', password);
    await page.click('#cbt-login button');
    await page.waitForSelector('#composer');
    assert.equal(loginCount, 2);
    assert.equal(await page.textContent('#mode'), 'CBT · 24시간 남음');
    const cookie = (await ctx.cookies(url)).find(item => item.name === 'ROSSICBTSESSID');
    const lifetime = cookie.expires - Date.now() / 1000;
    assert.ok(lifetime > 86370 && lifetime <= 86405);
    assert.ok(cookie.httpOnly && cookie.sameSite === 'Strict');
    assert.equal(await page.inputValue('#url-protocol'), 'https://');
    assert.equal(await page.inputValue('#start-url'), '');
    await screenshot('editor');
    for (const width of [320,390,740,760,1024,1280]) {
      await page.setViewportSize({width,height:632});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    await page.click('#example');
    await screenshot('practice');
    await page.click('#try-demo');
    await page.waitForFunction(() => document.querySelector('#demo-result').textContent.includes('모두 통과'));
    assert.equal(await page.locator('#demo-steps li').count(), 3);
    await screenshot('demo');
    await page.click('#demo-close');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
    const scenario = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    assert.equal(scenario.steps.length, 3);
    assert.equal(await page.isVisible('#screen-start'), false);
    await checkUrls(page, scenario);
    await checkPractice(page, screenshot);
    await checkGuide(page, screenshot);
    await page.click('#device-open');
    assert.equal(await page.isVisible('#screen-connect'), false);
    await page.keyboard.press('Escape');
    const other = await ctx.newPage();
    other.setDefaultTimeout(10000);
    await other.goto(url);
    await other.waitForSelector('#composer');
    const remaining = await other.evaluate(() => {
      const now = Date.now;
      const labels = [1, 60, 1430, 1435].map(minutes => {
        Date.now = () => now() + minutes * 60000;
        document.dispatchEvent(new Event('visibilitychange'));
        return document.getElementById('mode').textContent;
      });
      Date.now = now;
      return labels;
    });
    assert.deepEqual(remaining, ['CBT · 23시간 59분 남음', 'CBT · 23시간 남음',
      'CBT · 10분 남음', 'CBT · 5분 남음']);
    assert.equal(await other.inputValue('#host'), 'mac');
    assert.equal(await other.inputValue('#start-url'), '');
    await page.click('.logout button');
    await page.waitForSelector('#cbt-login');
    await other.waitForSelector('#cbt-login');
    await page.goBack();
    await page.waitForSelector('#cbt-login');
    assert.equal(await page.locator('#composer').count(), 0);
    assert.deepEqual(errors, []);
  });
}
