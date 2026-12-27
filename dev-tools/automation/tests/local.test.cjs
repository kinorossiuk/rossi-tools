'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const playwright = require('playwright');
const { captureIOS } = require('../ios.cjs');
const { capture } = require('../capture.cjs');
const { demoUrl } = require('../scenario.js');
const { createLocal } = require('../start.cjs');

test('the built-in web example works without a network request', async () => {
  const screen = await capture(demoUrl, false, { read: async () => { throw new Error('unexpected request'); } });
  assert.ok(screen.items.some(i => i.css === 'h1' && i.text === '주문 조회'));
  assert.ok(screen.items.some(i => i.css === '#order' && i.kind === 'input'));
});

const xml = `<AppiumAUT>
  <XCUIElementTypeApplication x="0" y="0" width="300" height="500">
    <XCUIElementTypeButton x="30" y="50" width="210" height="45" name="조회"/>
    <XCUIElementTypeTextField x="30" y="160" width="210" height="45" name="order" value="private"/>
    <XCUIElementTypeSecureTextField name="secret" x="0" y="0" width="150" height="40">
      <XCUIElementTypeStaticText name="inner" x="0" y="0" width="150" height="40"/>
    </XCUIElementTypeSecureTextField>
    <XCUIElementTypeButton name="repeat" x="0" y="0" width="40" height="20"/>
    <XCUIElementTypeButton name="repeat" x="10" y="110" width="100" height="20"/>
    <XCUIElementTypeButton name="hidden" x="0" y="0" width="40" height="10" visible="false"/>
  </XCUIElementTypeApplication>
</AppiumAUT>`;

test('local iOS preview reads only the selected session source and screenshot', async () => {
  const routes = [];
  const read = async route => {
    routes.push(route);
    return route.endsWith('/source') ? xml : 'iVBORw0KGgo=';
  };
  for (const id of [null, '', 'bad/path', 'https://example.test/', '../session', 'a?b']) {
    await assert.rejects(captureIOS(id, undefined, read), /세션 ID/);
  }
  const data = await captureIOS('sample-session', undefined, read);
  assert.deepEqual(routes, ['/session/sample-session/source', '/session/sample-session/screenshot']);
  assert.deepEqual(data.items.map(i => [i.kind, i.selector]), [['click', '조회'], ['input', 'order']]);
  assert.doesNotMatch(JSON.stringify(data), /secret|inner|private|sample-session/);
  for (const source of ['<!DOCTYPE html><html/>', '<hierarchy/>', '<broken>']) {
    await assert.rejects(captureIOS('sample', undefined, async () => source), /XCUITest/);
  }
});

test('local password, session cookie and editor are separate from either branch', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rossi-local-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const server = createLocal(directory);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const base = origin + '/automation/';
  const post = (route, values, cookie = '') => fetch(base + route, {
    method: 'POST', redirect: 'manual', headers: { origin, cookie }, body: new URLSearchParams(values),
  });
  assert.equal((await fetch(origin + '/api/')).status, 404);
  assert.equal((await fetch(base + 'start.cjs')).status, 404);
  assert.equal((await post('screen', { source: 'ios' })).status, 401);
  const code = fs.readFileSync(path.join(directory, 'automation.auth'), 'utf8').trim();
  const password = randomBytes(24).toString('hex');
  const setup = await post('login', { code, password, confirm: password });
  assert.equal(setup.status, 303);
  const cookie = setup.headers.get('set-cookie').split(';')[0];
  assert.ok(cookie.startsWith('ROSSI_LOCAL_AUTOMATION='));
  const html = await (await fetch(base, { headers: { cookie } })).text();
  assert.match(html, /data-mode="local"/);
  assert.doesNotMatch(html, /5600G|8911|rossiuk\.xyz/);
  assert.equal((await post('screen', { source: 'ios', session: '../' }, cookie)).status, 400);
  assert.equal((await post('logout', {}, cookie)).status, 303);
  assert.equal((await fetch(base + 'assets/editor.js', { headers: { cookie } })).status, 401);
});

if (process.env.ROSSI_OFFLINE_HTML) for (const engine of (process.env.ENGINES || 'chromium').split(',')) {
  test(engine + ' edits, downloads and imports XCUITest screens without a server or network', async t => {
    const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
      ? { executablePath: process.env.CHROME_BIN } : {});
    t.after(() => browser.close());
    const context = await browser.newContext({ offline: true });
    const page = await context.newPage();
    page.setDefaultTimeout(5500);
    const requests = [], errors = [];
    page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.method()); });
    page.on('pageerror', err => errors.push(err.message));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
    const shot = await context.newPage();
    await shot.setViewportSize({ width: 600, height: 1000 });
    await shot.setContent('<button style="position:absolute;top:100px;left:60px;width:420px;height:90px">조회</button>');
    const png = await shot.screenshot();
    await shot.close();
    await page.goto(pathToFileURL(process.env.ROSSI_OFFLINE_HTML).href);
    await page.waitForSelector('#example');
    assert.deepEqual(errors, []);
    assert.equal(await page.locator('form.logout').count(), 0);
    assert.equal(await page.isVisible('#screen-open'), false);
    await page.click('#example');
    async function download(id) {
      const [file] = await Promise.all([page.waitForEvent('download'), page.click(id)]);
      return fs.readFileSync(await file.path(), 'utf8');
    }
    const saved = await download('#save');
    assert.equal(JSON.parse(saved).steps.length, 3);
    const script = await download('#download');
    assert.match(script, /chromium.launch/);
    assert.match(script, /page.setContent/);
    assert.doesNotMatch(script, /page.goto/);
    await page.reload();
    await page.setInputFiles('#file', { name: 'case.json', mimeType: 'application/json', buffer: Buffer.from(saved) });
    await page.waitForSelector('#steps li');
    await page.click('[data-tool=appium]');
    await page.selectOption('[name=platform]', 'ios');
    await page.selectOption('[name=target]', 'app');
    await page.fill('[name=bundleId]', 'com.example.demo');
    await page.click('#device-open');
    assert.equal(await page.isVisible('#screen-session'), false);
    const screen = { name: 'app.png', mimeType: 'image/png', buffer: png };
    const source = { name: 'app.xml', mimeType: 'text/xml', buffer: Buffer.from(xml) };
    await page.setInputFiles('#screen-files', [screen]);
    await page.waitForFunction(() => document.querySelector('#screen-message').textContent.includes('한 개씩'));
    await page.setInputFiles('#screen-files', [screen, source]);
    const target = page.getByRole('button', { name: '조회', exact: true });
    await target.waitFor();
    const box = await target.boundingBox();
    const image = await page.locator('#screen-image').boundingBox();
    assert.ok(Math.abs((box.x - image.x) / image.width - .1) < .01);
    assert.ok(Math.abs((box.y - image.y) / image.height - .1) < .01);
    await target.click();
    assert.equal(await page.inputValue('#screen-action'), 'tapOn');
    await page.click('#screen-add');
    await page.click('#screen-close');
    const python = await download('#download');
    assert.match(python, /XCUITestOptions/);
    assert.match(python, /ACCESSIBILITY_ID.*조회/);
    assert.doesNotMatch(python, /private|secret/);
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
  });
}
