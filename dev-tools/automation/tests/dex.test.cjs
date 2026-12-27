'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const playwright = require('playwright');
const { parseHierarchy } = require('../android.cjs');
const { generate } = require('../scenario.js');

const xml = `<hierarchy rotation="0">
  <android.widget.FrameLayout package="com.shop" bounds="[0,0][600,1000]">
    <android.widget.EditText package="com.shop" resource-id="com.shop:id/order" text="private" bounds="[50,100][550,200]"/>
    <node package="com.shop" password="true" bounds="[0,0][600,90]">
      <node package="com.shop" text="secret" bounds="[0,10][600,70]"/>
    </node>
    <node package="com.shop" text="조회" clickable="true" bounds="[60,350][540,470]"/>
    <node package="com.shop" text="안 보임" displayed="false" bounds="[60,500][540,620]"/>
    <node package="com.shop" text="중복" bounds="[60,650][540,700]"/>
    <node package="com.shop" text="중복" bounds="[60,700][540,750]"/>
  </android.widget.FrameLayout>
</hierarchy>`;

test('UIAutomator dump and Appium native nodes exclude hidden, secure and ambiguous values', () => {
  const items = parseHierarchy(xml, 'com.shop');
  assert.deepEqual(items.map(i => [i.kind, i.selectorType, i.selector]), [
    ['input', 'id', 'com.shop:id/order'], ['click', 'text', '조회'],
  ]);
  assert.doesNotMatch(JSON.stringify(items), /private|secret|안 보임|중복/);
});

async function openEditor(t, engine) {
  const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
    ? { executablePath: process.env.CHROME_BIN } : {});
  t.after(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1280, height: 632 }, offline: true, hasTouch: true, isMobile: engine === 'chromium',
  });
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (/^https?:/.test(r.url())) errors.push(r.method()); });
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 150)); });
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined });
  });
  await page.goto(pathToFileURL(process.env.ROSSI_OFFLINE_HTML).href);
  await page.waitForSelector('#add');
  return page;
}

if (process.env.ROSSI_OFFLINE_HTML) for (const engine of (process.env.ENGINES || 'chromium').split(',')) {
  test(engine + ' offline window resizing, keyboard editing and JSON transfer without clipboard permission', async t => {
    const p = await openEditor(t, engine);
    for (const width of [320, 390, 600, 740, 760, 821, 1024, 1280]) {
      await p.setViewportSize({ width, height: 650 });
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width);
      if (width >= 740) {
        for (const id of ['#example', '#add', '#download']) {
          const box = await p.locator(id).boundingBox();
          assert.ok(box.y + box.height <= 650, width + ' ' + id);
        }
      }
    }
    await p.click('#settings-toggle');
    assert.equal(await p.isVisible('#settings'), false);
    await p.click('#settings-toggle');
    await p.fill('[name=url]', 'https://example.test/');
    await p.fill('#selector', '#주문');
    await p.dispatchEvent('#selector', 'keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
    assert.equal(await p.textContent('#count'), '0');
    await p.press('#selector', 'Control+Enter');
    assert.equal(await p.textContent('#count'), '1');
    assert.equal(await p.isVisible('#try-demo'), false);
    const [download] = await Promise.all([p.waitForEvent('download'), p.keyboard.press('Control+s')]);
    const data = await fs.readFile(await download.path(), 'utf8');
    assert.equal(JSON.parse(data).steps[0].selector, '#주문');
    await p.click('#transfer');
    assert.deepEqual(JSON.parse(await p.inputValue('#json-text')), JSON.parse(data));
    await p.click('#json-copy');
    await p.waitForFunction(() => document.querySelector('#json-status').textContent.includes('Ctrl+C'));
    assert.ok(await p.locator('#json-text').evaluate(n => n.selectionStart === 0 && n.selectionEnd === n.value.length));
    await p.fill('#json-text', '{');
    await p.click('#json-load');
    assert.match(await p.innerText('#json-status'), /JSON 형식/);
    assert.equal(await p.textContent('#count'), '1');
    await p.click('#json-close');
    await p.waitForFunction(() => !document.querySelector('#json-text').value);
    await p.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
    assert.equal(await p.textContent('#count'), '1');
    await p.reload();
    await p.click('#transfer');
    await p.fill('#json-text', '\uFEFF' + data);
    await p.click('#json-load');
    assert.equal(await p.textContent('#code'), generate(JSON.parse(data)));
    await p.setViewportSize({ width: 480, height: 580 });
    await p.tap('[data-jump=board]');
    assert.ok((await p.locator('#board').boundingBox()).y < 250);
    await p.tap('[data-jump=composer-panel]');
    assert.ok((await p.locator('#composer-panel').boundingBox()).y < 90);
  });

  test(engine + ' built-in order rehearsal runs offline, stops on failure and cannot click editor controls', async t => {
    const p = await openEditor(t, engine);
    await p.click('#example');
    await p.fill('[name=url]', 'https://rossi-demo.test');
    assert.match(await p.textContent('#code'), /page.setContent/);
    await p.click('#try-demo');
    await p.waitForFunction(() => document.querySelector('#demo-result').textContent.includes('모두 통과'));
    assert.equal(await p.inputValue('#demo-card input'), 'QA-1024');
    assert.match(await p.innerText('#demo-card'), /조회 완료/);
    assert.equal(await p.locator('#demo-steps li').count(), 3);
    await p.keyboard.press('Escape');
    await p.click('[aria-label="2번 단계 수정"]');
    await p.selectOption('#selector-type', 'locator');
    await p.fill('#selector', '#reset');
    await p.click('#add');
    await p.click('#try-demo');
    await p.waitForSelector('#demo-result.error');
    assert.match(await p.innerText('#demo-result'), /2번 단계/);
    assert.equal(await p.locator('#demo-steps li').count(), 2);
    assert.equal(await p.textContent('#count'), '3');
    await p.click('#demo-close');
    await p.click('[aria-label="2번 단계 수정"]');
    await p.fill('#selector', '//button');
    await p.click('#add');
    await p.click('#try-demo');
    await p.waitForFunction(() => document.querySelector('#demo-result').textContent.includes('모두 통과'));
    await p.click('#demo-close');
    await p.fill('[name=url]', 'https://example.test/');
    assert.equal(await p.isVisible('#try-demo'), false);
  });

  test(engine + ' imports Android files one at a time, validates package and preserves device configuration', async t => {
    const p = await openEditor(t, engine);
    const screenshot = await p.context().newPage();
    await screenshot.setViewportSize({ width: 600, height: 1000 });
    await screenshot.setContent('<button style="position:absolute;left:60px;top:350px;width:480px;height:120px">조회</button>');
    const png = { name: 'screen.png', mimeType: 'image/png', buffer: await screenshot.screenshot() };
    await screenshot.close();
    const source = data => ({ name: 'screen.xml', mimeType: 'text/xml', buffer: Buffer.from(data) });
    await p.click('[data-tool=appium]');
    await p.selectOption('[name=target]', 'app');
    await p.fill('[name=appActivity]', '.MainActivity');
    await p.click('#device-options summary');
    await p.fill('[name=udid]', 'original-device');
    await p.click('#device-open');
    assert.equal(await p.isVisible('#screen-connect'), false);
    const rejects = async (data, message) => {
      await p.setInputFiles('#screen-files', [png, source(data)]);
      await p.waitForFunction(msg => document.querySelector('#screen-message').textContent.includes(msg), message);
      assert.equal(await p.isVisible('#screen-stage'), false);
    };
    await rejects('<!DOCTYPE hierarchy>' + xml, '외부 참조');
    await rejects(xml.replace('540,470', '740,470'), '캡처 범위');
    await rejects(xml.replace('</hierarchy>', '<node package="other.app"/></hierarchy>'), '여러 앱');
    await p.setInputFiles('#screen-files', source(xml));
    await p.waitForFunction(() => document.querySelector('#screen-import').textContent === 'PNG 열기');
    await p.click('#screen-close');
    await p.click('#device-open');
    await p.setInputFiles('#screen-files', png);
    await p.waitForFunction(() => document.querySelector('#screen-import').textContent === 'XML 열기');
    await p.setInputFiles('#screen-files', source(xml));
    const target = p.locator('#screen-targets').getByRole('button', { name: '조회', exact: true });
    await target.waitFor();
    assert.equal(await p.locator('#screen-targets button').count(), 2);
    assert.doesNotMatch(await p.textContent('#screen-choice'), /private|secret|중복/);
    await p.setViewportSize({ width: 760, height: 560 });
    await p.waitForFunction(() => document.querySelector('#screen-image').clientHeight > 400);
    await target.tap();
    const size = await p.locator('#screen-image').boundingBox();
    await p.click('#screen-width');
    const enlarged = await p.locator('#screen-image').boundingBox();
    assert.ok(enlarged.width > size.width);
    assert.equal(await target.getAttribute('aria-pressed'), 'true');
    const box = await target.boundingBox();
    assert.ok(Math.abs((box.x - enlarged.x) / enlarged.width - .10) < .01);
    assert.ok(Math.abs((box.y - enlarged.y) / enlarged.height - .35) < .01);
    await p.click('#screen-zoom');
    assert.equal(await p.locator('#screen-image').evaluate(n => n.clientWidth), 600);
    await p.click('#screen-zoom');
    assert.ok(await p.locator('#screen-add').evaluate(n => n.getBoundingClientRect().bottom <= innerHeight));
    await p.click('#screen-add');
    await p.click('#screen-close');
    assert.equal(await p.inputValue('[name=appPackage]'), 'com.shop');
    assert.equal(await p.inputValue('[name=appActivity]'), '.MainActivity');
    assert.equal(await p.inputValue('[name=udid]'), 'original-device');
    assert.match(await p.textContent('#code'), /AppiumBy.XPATH.*조회/);
    assert.doesNotMatch(await p.textContent('#code'), /secret|private|image\/png/);
  });
}
