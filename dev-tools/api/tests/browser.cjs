'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const { chromium, firefox, webkit } = require('playwright');

async function setup(t, engine) {
  const secret = randomBytes(18).toString('hex');
  const child = spawn(process.env.PYTHON || 'python3', ['-IB', path.join(__dirname, 'fixture.py')], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.stdin.end();
      await once(child, 'exit');
    }
  });
  child.stdin.write(secret + '\n');
  const [chunk] = await Promise.race([once(child.stdout, 'data'), once(child, 'exit').then(() => { throw Error('fixture failed'); })]);
  const { url, target } = JSON.parse(chunk);
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.CHROME_BIN } : {});
  const faults = [];
  t.after(async () => {
    await browser.close();
    assert.deepEqual(faults, []);
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, locale: 'ko-KR' });
  page.setDefaultTimeout(6500);
  page.on('pageerror', e => faults.push(e.message));
  page.on('request', req => {
    if (!req.url().startsWith(url) && !req.url().startsWith('blob:')) faults.push('unexpected request');
  });
  await page.goto(url);
  await page.fill('input[name=password]', secret);
  await page.click('.login button');
  await page.waitForSelector('#send');
  return { page, target, url };
}
async function screenshot(page, name) {
  if (process.env.SCREEN_DIR) await page.screenshot({ path: path.join(process.env.SCREEN_DIR, name + '.png'), fullPage: true });
}

async function examples(page, name) {
  assert.deepEqual(await page.evaluate(() => ApiModel.evaluate(
    [ApiModel.check('equals', '9007199254740992', '$.id'), ApiModel.check('equals', '9007199254740993', '$.id'),
      ApiModel.check('equals', '{"a":1,"b":2}', '$.o')],
    { body: '{"id":9007199254740993,"o":{"b":2,"a":1}}' },
  ).map(item => item.pass)), [false, true, true]);
  assert.equal(await page.inputValue('#name'), '주문 단건 조회');
  await screenshot(page, name + '-start');
  await page.click('#send');
  await page.waitForSelector('#metrics .review.good');
  assert.match(await page.innerText('#metrics'), /3\/3/);
  assert.match(await page.innerText('#output'), /머그컵/);
  await screenshot(page, name + '-body');
  await page.click('#metrics .review');
  assert.equal(await page.locator('#output .outcome.good').count(), 3);
  await page.click('[data-pane=checks]');
  const code = page.locator('#checks .kv > div').nth(1).locator('input').last();
  await code.fill('201');
  assert.match(await page.innerText('#metrics .review.bad'), /2\/3/);
  await code.fill('200');
  await page.click('#expand');
  assert.equal(await page.isVisible('.request'), false);
  await page.click('#expand');
  await page.getByText('주문 등록', { exact: true }).click();
  await page.click('[data-pane=body]');
  assert.equal(await page.inputValue('#body-type'), 'json');
  await page.locator('#raw').press('Control+Enter');
  await page.waitForSelector('#metrics .review.good');
  assert.match(await page.innerText('#metrics'), /201 Created/);
  await page.fill('#raw', '{"id":9007199254740993}');
  await page.click('#format');
  assert.match(await page.inputValue('#raw'), /9007199254740993/);
  await page.fill('#raw', '{');
  await page.click('#send');
  await page.getByText(/본문의 JSON 문법/).waitFor();
  await page.getByText('없는 주문 확인', { exact: true }).click();
  await page.click('#send');
  await page.waitForSelector('#metrics b.bad');
  assert.match(await page.innerText('#metrics'), /404/);
  assert.match(await page.innerText('#metrics .review.good'), /2\/2/);
  await page.click('#history');
  assert.equal(await page.locator('#requests .item').count(), 3);
  await page.click('#collections');
  await page.locator('#tabs button').first().click();
  assert.equal(await page.locator('#output .outcome.good').count(), 3);
}

async function localRequest(page, target) {
  const token = randomBytes(16).toString('hex');
  await page.click('#new');
  await page.fill('#name', '사내 주문 확인');
  await page.fill('#url', '{{baseUrl}}/orders?site=HQ');
  await page.click('#send');
  await page.getByText(/환경 변수 .*에 값을 지정/).waitFor();
  await page.click('#environments');
  await page.fill('#dialog-content input[aria-label="환경 이름"]', '사내 테스트');
  const values = page.locator('.env-vars input[aria-label="값"]');
  await values.first().fill(target);
  await values.last().fill(token);
  await page.click('#confirm');
  await page.waitForSelector('#modal', { state: 'hidden' });
  await page.locator('#params input[aria-label="값"]').fill('한 글+');
  assert.match(await page.inputValue('#url'), /%ED%95%9C\+%EA%B8%80%2B/);
  await page.click('[data-pane=auth]');
  await page.selectOption('#auth-type', 'bearer');
  await page.fill('#auth-token', '{{token}}');
  await page.selectOption('#method', 'POST');
  await page.click('[data-pane=body]');
  await page.selectOption('#body-type', 'json');
  await page.fill('#raw', '{"msg":"사내망 확인"}');
  await page.click('#format');
  await page.click('[data-pane=checks]');
  await page.click('#checks .add-line button');
  await page.locator('#checks input[aria-label="기대값"]').fill('201');
  await page.click('#send');
  await page.waitForSelector('#modal[open]');
  assert.ok((await page.innerText('#dialog-content')).includes(target));
  await page.click('#back');
  await page.waitForSelector('#empty.problem');
  await page.click('#send');
  await page.click('#confirm');
  await page.waitForSelector('#metrics .review.good');
  await page.click('[data-result=raw]');
  assert.ok((await page.innerText('#respondent')).includes('사내 테스트 · ' + target));
  const reply = JSON.parse(await page.innerText('#output'));
  assert.ok(reply.auth === 'Bearer ' + token);
  assert.equal(reply.cookie, null);
  assert.equal(reply.message, '검증 완료');
  assert.equal(reply.method, 'POST');
  assert.equal(reply.path, '/orders?site=%ED%95%9C+%EA%B8%80%2B');
  assert.equal(JSON.parse(reply.body).msg, '사내망 확인');
  assert.equal(reply.type, 'application/json');
  await page.click('[data-result=pretty]');
  assert.equal(await page.locator('#output img').count(), 0);
  await page.click('[data-result=headers]');
  assert.match(await page.innerText('#output'), /X-QA/);
  await page.click('#curl-copy');
  assert.ok(!(await page.inputValue('#dialog-content textarea')).includes(token));
  await page.click('#back');
  await page.click('#send');
  await page.waitForSelector('#metrics .review.good');
  await page.click('#environments');
  await page.check('#dialog-content .inline input');
  await page.click('#confirm');
  await page.waitForSelector('#dialog-content input[aria-label="보관함 비밀번호"]');
  const password = randomBytes(16).toString('hex');
  await page.fill('#dialog-content input[aria-label="보관함 비밀번호"]', password);
  await page.fill('#dialog-content input[aria-label="비밀번호 확인"]', password);
  await page.click('#confirm');
  await page.getByText('보관함 잠그기', { exact: true }).waitFor();
  await page.keyboard.press('Control+s');
  await page.fill('input[aria-label="컬렉션 이름"]', '내부 QA');
  await page.click('#confirm');
  await page.locator('#requests summary', { hasText: '내부 QA' }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.length), 1);
  const raw = await page.evaluate(() => JSON.stringify(localStorage));
  for (const sensitive of [token, target, '사내망 확인', password, '내부 QA']) assert.ok(!raw.includes(sensitive));
  await page.click('#vault');
  await page.click('#confirm');
  await page.getByText('보관함 열기', { exact: true }).waitFor();
  assert.equal(await page.locator('#requests summary', { hasText: '내부 QA' }).count(), 0);
  await page.click('#vault');
  await page.fill('#dialog-content input[type=password]', password);
  await page.click('#confirm');
  await page.locator('#requests .item', { hasText: '사내 주문 확인' }).click();
  assert.equal(await page.inputValue('#url'), '{{baseUrl}}/orders?site=%ED%95%9C+%EA%B8%80%2B');
  await page.selectOption('#env', { label: '사내 테스트' });
  await page.click('#send');
  await page.waitForSelector('#metrics .review.good');
  assert.ok((await page.innerText('#output')).includes(token));
  await page.click('#export');
  assert.ok(!(await page.inputValue('#dialog-content textarea')).includes(token));
  await page.click('#back');
  await page.fill('#url', '{{baseUrl}}/slow');
  await page.click('#send');
  await page.click('#abort');
  await page.getByText(/전송을 취소했습니다/).waitFor();
}

async function transfer(page) {
  await page.click('#import');
  await page.fill('#dialog-content textarea', "curl -k 'https://localhost/health'");
  await page.click('#confirm');
  await page.waitForSelector('#dialog-error:not(:empty)');
  await page.fill('#dialog-content textarea', "curl -X POST 'localhost:8181/save' -H 'Content-Type: application/json' -d '{\"q\":\"테스트\"}'");
  await page.click('#confirm');
  await page.waitForSelector('#requests .item:has-text("cURL 요청")');
  assert.equal(await page.inputValue('#method'), 'POST');
  await page.click('[data-pane=body]');
  assert.equal(await page.inputValue('#body-type'), 'json');
  assert.equal(JSON.parse(await page.inputValue('#raw')).q, '테스트');
  await page.click('#import');
  const collection = { info: { name: '두 번째' }, item: [
    { name: '조회', request: { url: { raw: 'localhost:8181/orders' }, method: 'GET' } },
    { name: '다른 요청', request: { url: 'localhost:8181/save', method: 'PATCH' } },
  ] };
  await page.locator('input[type=file]').setInputFiles({
    name: 'collection.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(collection)),
  });
  await page.waitForFunction(() => document.querySelector('#dialog-content textarea').value.length > 0);
  await page.click('#confirm');
  await page.locator('#requests .item', { hasText: '다른 요청' }).click();
  assert.equal(await page.inputValue('#method'), 'PATCH');
  assert.equal(await page.isVisible('#empty'), true);
  await page.click('#help');
  await page.waitForSelector('#dialog-content h3');
  await page.click('#confirm');
}

async function layouts(page, name) {
  await page.locator('#requests .item').first().click();
  await page.click('#send');
  await page.waitForSelector('#metrics .review.good');
  await page.click('#metrics .review');
  await page.click('[data-pane=checks]');
  for (const [width, height] of [[1280, 632], [890, 532], [740, 440], [390, 844], [320, 658]]) {
    await page.setViewportSize({ width, height });
    const overflow = await page.evaluate(() => [...document.querySelectorAll(
      'html,.top,aside,.workspace,#studio,.request,#request-detail,.request-title,.response,.response-header,#metrics',
    )].filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.id || el.className || el.tagName));
    assert.deepEqual(overflow, []);
    const path = await page.locator('#checks .kv > div').nth(2).locator('input[type=text]').first().boundingBox();
    const expected = await page.locator('#checks .kv > div').nth(2).locator('input[type=text]').last().boundingBox();
    assert.ok(path.x < expected.x && expected.width > 70, name + ' at ' + width);
    if (width === 1280 || width === 390) await screenshot(page, name + '-' + width);
  }
  await page.click('#menu');
  await page.click('#new');
  assert.equal(await page.isVisible('#sidebar'), false);
  await page.click('[aria-label="로그아웃"]');
  await page.waitForSelector('.login');
  assert.equal(await page.locator('#send').count(), 0);
}

for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
  if (process.env.ENGINE && process.env.ENGINE !== name) continue;
  test('API editor in ' + name, { timeout: 60000 }, async t => {
    const { page, target } = await setup(t, engine);
    await examples(page, name);
    await localRequest(page, target);
    await transfer(page);
    await layouts(page, name);
  });
}
