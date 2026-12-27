'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const playwright = require('playwright');
const { fixture } = require('../../preview/test-server.cjs');
const { capture } = require('../capture.cjs');
const { publicTarget } = require('../public-page.cjs');
const { parseHierarchy, captureDevice } = require('../android.cjs');

const html = '<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width">' +
  '<style>body{margin:6% auto;max-width:720px;font:24px system-ui}button,input{font:inherit;padding:18px;max-width:95%;box-sizing:border-box}h1{font-size:36px}</style>' +
  '<h1>주문 조회</h1><input id="order" placeholder="주문 번호" value="do-not-copy">' +
  '<button data-testid="lookup" onclick="document.title=1"><span>조회</span></button>' +
  '<button id="first" data-testid="shared">첫 번째</button><a href="#" id="second" data-testid="shared">두 번째</a>' +
  '<p style="margin-top:1200px">주문 완료</p>';
const read = async () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: html });
const render = (url, mobile, opts) => capture(url, mobile, { ...opts, read });

test('only explicit authenticated screen requests reach the renderer', async t => {
  const serve = fixture(t);
  let calls = 0;
  const a = await serve('automation', undefined, async () => { calls++; return { items: [] }; });
  const b = await serve('api');
  assert.equal((await a.post('screen', {})).status, 401);
  assert.equal((await b.post('screen', {})).status, 404);
  const cookie = (await a.setup()).headers.get('set-cookie').split(';')[0];
  assert.equal((await a.post('screen', {}, { cookie, origin: 'null' })).status, 403);
  assert.equal((await a.post('screen', { source: 'invalid' }, { cookie })).status, 400);
  assert.equal(calls, 0);
  const response = await a.post('screen', { url: 'https://example.com/' }, { cookie });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal(calls, 1);
  await a.post('logout', {}, { cookie });
  assert.equal((await a.post('screen', {}, { cookie })).status, 401);
});

test('preview rejects private destinations and does not copy input contents', async () => {
  for (const url of ['file:///tmp/test', 'http://localhost/', 'http://127.0.0.1/',
    'http://192.168.0.1/', 'http://[::1]/', 'https://example.com:8443/', 'https://user@example.com/']) {
    await assert.rejects(publicTarget(url));
  }
  await assert.rejects(publicTarget('https://example.com/', async () => [{ address: '10.0.0.1' }]));
  const result = await render('https://example.com/', false);
  assert.ok(!JSON.stringify(result.items).includes('do-not-copy'));
  assert.equal(result.items.find(i => i.kind === 'input').css, '#order');
  assert.equal(result.items.find(i => i.kind === 'click').testId, 'lookup');
  assert.equal(result.items.find(i => i.text === '첫 번째').css, '#first');
  assert.equal(result.items.find(i => i.text === '두 번째').css, '#second');
  assert.ok(!result.items.some(i => i.testId === 'shared'));
  assert.ok(result.items.some(i => i.y > 1080 && i.text === '주문 완료'));
});

test('Android chooses unique locators and omits typed text, password fields and other apps', async () => {
  const node = attrs => '<node package="qa" enabled="true" bounds="[5,5][205,50]" ' + attrs + '/>';
  const xml = '<hierarchy>' + node('text="A" resource-id="duplicate"') + node('text="B" resource-id="duplicate"') +
    node('class="android.widget.EditText" resource-id="qa:id/order" text="private value"') +
    node('password="true" resource-id="hidden" text="secret"') + node('content-desc="조회" clickable="true"') +
    node('text="third party"').replace('package="qa"', 'package="other"') + '</hierarchy>dumped';
  const items = parseHierarchy(xml, 'qa');
  assert.deepEqual(items.map(i => [i.selectorType, i.selector]), [
    ['text', 'A'], ['text', 'B'], ['id', 'qa:id/order'], ['accessibility', '조회'],
  ]);
  assert.ok(!JSON.stringify(items).includes('private value'));
  assert.deepEqual(parseHierarchy(xml, 'qa', true), []);
  await assert.rejects(captureDevice('offline', false, undefined, async args => {
    assert.deepEqual(args, ['devices', '-l']);
    return Buffer.from('List of devices attached\nother offline\n');
  }), /연결/);
});

async function openPage(t, engine) {
  const a = await fixture(t)('automation', undefined, render);
  const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN } : {});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1407, height: 1000 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (/Content Security Policy|Refused to/i.test(msg.text())) errors.push(msg.text().slice(0, 100)); });
  t.after(() => assert.deepEqual(errors, []));
  const cookie = (await a.setup()).headers.get('set-cookie').split(';')[0].split('=');
  await page.context().addCookies([{ name: cookie[0], value: cookie[1], url: a.base }]);
  await page.goto(a.base);
  return page;
}

const pick = (page, label) => page.locator('#screen-targets').getByRole('button', { name: label, exact: true }).click();
const shot = async (page, name) => {
  // WebKit's screenshot helper injects styles blocked by the editor CSP.
  if (process.env.SCREEN_SHOTS && !name.startsWith('webkit-')) await page.screenshot({
    path: process.env.SCREEN_SHOTS + '/' + name + '.png', caret: 'initial',
  });
};

for (const engine of (process.env.ENGINES || 'chromium').split(',')) {
  test(engine + ' selects fields, adds steps and transfers a selection into an editable draft', async t => {
    const page = await openPage(t, engine);
    await page.click('#screen-open');
    assert.match(await page.innerText('#screen-hint'), /HTTP/);
    await page.fill('[name=url]', 'https://example.com/');
    await page.click('#screen-open');
    await pick(page, '주문 번호');
    assert.equal(await page.inputValue('#screen-action'), 'type');
    await page.fill('#screen-value', 'QA-1024');
    await shot(page, engine + '-web');
    await page.click('#screen-add');
    await pick(page, '조회');
    await page.click('#screen-add');
    await pick(page, '주문 조회');
    await page.selectOption('#screen-action', 'assertText');
    assert.equal(await page.inputValue('#screen-value'), '주문 조회');
    await page.click('#screen-add');
    await page.setViewportSize({ width: 390, height: 820 });
    await shot(page, engine + '-narrow');
    await page.click('#screen-zoom');
    await page.click('#screen-zoom');
    await page.setViewportSize({ width: 320, height: 760 });
    assert.ok(await page.locator('#screen').evaluate(n => n.scrollWidth <= n.clientWidth));
    await page.click('#screen-use');
    assert.equal(await page.inputValue('#selector'), 'h1');
    assert.equal(await page.locator('#steps li').count(), 3);
    const code = await page.textContent('#code');
    assert.match(code, /locator\("#order"\)\.fill\("QA-1024"\)/);
    assert.match(code, /getByTestId\("lookup"\)\.click/);
    assert.match(code, /toHaveText\("주문 조회"\)/);
    await page.click('[data-tool=appium]');
    await page.fill('[name=url]', 'https://example.com/');
    await page.click('#screen-open');
    await pick(page, '조회');
    assert.equal(await page.inputValue('#screen-action'), 'tapOn');
    await page.click('#screen-use');
    assert.equal(await page.inputValue('#selector-type'), 'css');
    await page.selectOption('[name=target]', 'app');
    assert.equal(await page.isVisible('#screen-open'), false);
    assert.equal(await page.isVisible('#device-open'), true);
  });
}

test('opt-in Android emulator screen to Appium step', { skip: !process.env.ROSSI_TEST_EMULATOR }, async t => {
  const serial = process.env.ROSSI_TEST_EMULATOR;
  assert.match(serial, /^emulator-[0-9]+$/);
  const page = await openPage(t, 'chromium');
  await page.click('[data-tool=appium]');
  await page.selectOption('[name=target]', 'app');
  await page.click('#device-open');
  await page.selectOption('#screen-devices', serial);
  await page.click('#screen-connect');
  await page.waitForSelector('#screen-stage', { timeout: 18000 });
  await pick(page, 'Display');
  await shot(page, 'android');
  await page.click('#screen-add');
  await page.click('#screen-close');
  assert.equal(await page.inputValue('[name=appPackage]'), 'com.android.settings');
  assert.equal(await page.inputValue('[name=udid]'), serial);
  assert.match(await page.textContent('#code'), /Display/);
});
