// Browser to PHP with a disposable password, no production access.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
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
async function serve(t, api = false) {
  const prefix = api ? 'cbt-api-' : 'cbt-';
  const route = api ? '/cbt/api/' : '/cbt/automation/';
  const credential = createHmac('sha256', raw).update('rossiuk.xyz' + route + 'v1').digest('hex');
  const registration = [randomBytes(32).toString('hex'), salt.toString('hex'), credential].join(':');
  const ticket = hash(registration);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rossi-cbt-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const web = path.join(dir, 'web');
  for (const file of ['index.php', 'app', 'static/scrypt-3.0.1.js']) {
    fs.cpSync(path.join(root, file), path.join(web, file), {recursive:true});
  }
  const files = api ? ['cbt-api.html', 'Rossi-API.zip'] : ['cbt-editor.html'];
  for (const file of files) {
    const data = fs.readFileSync(path.join(root, 'tmp', file));
    fs.writeFileSync(path.join(dir, prefix + hash(data) + path.extname(file)), data, {mode:0o600});
  }
  fs.writeFileSync(path.join(dir, prefix + 'allow-' + ticket), ticket, {mode:0o600});
  const router = path.join(dir, 'router.php');
  fs.writeFileSync(router, `<?php
    if (str_starts_with($_SERVER['REQUEST_URI'], '/static/')) return false;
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

for (const engine of (process.env.ENGINES || 'chromium').split(',')) {
  test(engine + ' API CBT login, authenticated ZIP, guides and logout', {timeout:60000}, async t => {
    const url = await serve(t, true);
    const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
      ? {executablePath: process.env.CHROME_BIN} : {});
    t.after(() => browser.close());
    const ctx = await browser.newContext({viewport:{width:1280,height:632}, locale:'ko-KR'});
    const page = await ctx.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', () => errors.push('pageerror'));
    page.on('request', req => {
      if (new URL(req.url()).origin !== new URL(url).origin) errors.push('external request');
      if (req.method() === 'POST' && new URLSearchParams(req.postData()).has('password')) errors.push('password');
    });
    await page.goto(url);
    assert.equal(await page.locator('#download').count(), 0);
    await page.fill('#password', password);
    await page.click('#cbt-login button');
    await page.waitForSelector('#download');
    assert.match(await page.innerText('#ttl'), /24시간/);
    const session = (await ctx.cookies(url)).find(c => c.name === 'ROSSIAPICBTSESSID');
    assert.ok(session.httpOnly && session.path === '/cbt/api/' && session.sameSite === 'Strict');
    for (const [width, height, guide] of [[1280,632,'windows'], [780,630,'mac'], [360,730,'dex']]) {
      await page.setViewportSize({width,height});
      await page.click('[data-guide=' + guide + ']');
      assert.ok(await page.isVisible('#' + guide));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.CBT_SHOTS && engine === 'chromium') {
        fs.mkdirSync(process.env.CBT_SHOTS, {recursive:true});
        await page.screenshot({fullPage:true, path:path.join(process.env.CBT_SHOTS, 'api-' + guide + '.png')});
      }
    }
    const download = page.waitForEvent('download');
    await page.click('#download');
    const file = await download;
    assert.equal(file.suggestedFilename(), 'Rossi-API.zip');
    assert.ok(fs.readFileSync(await file.path()).equals(fs.readFileSync(path.join(root, 'tmp/Rossi-API.zip'))));
    await page.click('header form button');
    await page.waitForSelector('#cbt-login');
    assert.equal(await page.locator('#download').count(), 0);
    assert.deepEqual(errors, []);
  });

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
