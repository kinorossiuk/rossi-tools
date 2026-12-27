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
const registration = [randomBytes(32).toString('hex'), salt.toString('hex'), key].join(':');
const ticket = hash(registration);

async function serve(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rossi-cbt-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const web = path.join(dir, 'web');
  for (const file of ['index.php', 'app', 'static/scrypt-3.0.1.js']) {
    fs.cpSync(path.join(root, file), path.join(web, file), {recursive:true});
  }
  const editor = fs.readFileSync(path.join(root, 'tmp/cbt-editor.html'));
  fs.writeFileSync(path.join(dir, 'cbt-' + hash(editor) + '.html'), editor, {mode:0o600});
  fs.writeFileSync(path.join(dir, 'cbt-allow-' + ticket), ticket, {mode:0o600});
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
      if (match) resolve(match[0] + '/cbt/automation/');
    });
  });
  const res = await fetch(url, {method:'POST', headers:{ 'X-Rossi-CBT-Enroll':ticket },
    body:new URLSearchParams({registration})});
  assert.equal(res.status, 204);
  fs.renameSync(path.join(dir, 'cbt-request-' + ticket), path.join(dir, 'cbt-login'));
  return url;
}

for (const engine of (process.env.ENGINES || 'chromium').split(',')) {
  test(engine + ' CBT password, DeX editor, demo, export and logout', {timeout:65000}, async t => {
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
    await screenshot('editor');
    for (const width of [320,390,740,760,1024,1280]) {
      await page.setViewportSize({width,height:632});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    }
    await page.click('#example');
    await page.click('#try-demo');
    await page.waitForFunction(() => document.querySelector('#demo-result').textContent.includes('모두 통과'));
    assert.equal(await page.locator('#demo-steps li').count(), 3);
    await screenshot('demo');
    await page.click('#demo-close');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save')]);
    const scenario = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));
    assert.equal(scenario.steps.length, 3);
    assert.equal(await page.isVisible('#screen-start'), false);
    await page.click('[data-tool=appium]');
    await page.selectOption('[name=target]', 'app');
    await page.click('#device-open');
    assert.equal(await page.isVisible('#screen-connect'), false);
    await page.keyboard.press('Escape');
    const other = await ctx.newPage();
    other.setDefaultTimeout(10000);
    await other.goto(url);
    await other.waitForSelector('#composer');
    await page.click('.logout button');
    await page.waitForSelector('#cbt-login');
    await other.waitForSelector('#cbt-login');
    await page.goBack();
    await page.waitForSelector('#cbt-login');
    assert.equal(await page.locator('#composer').count(), 0);
    assert.deepEqual(errors, []);
  });
}
