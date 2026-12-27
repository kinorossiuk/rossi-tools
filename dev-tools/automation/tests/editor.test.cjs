const test = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { spawnSync } = require('node:child_process');
const playwright = require('playwright');
const { generate } = require('../scenario.js');
const { fixture } = require('../../preview/test-server.cjs');

const special = 'QA <img src=x> \' " \\ 😀\n테스트';
const file = data => ({ name: 'case.json', mimeType: 'application/json', buffer: Buffer.from(data) });

for (const engine of (process.env.ENGINES || 'chromium').split(',')) {
  test(engine + ' branch login, draft isolation, imports, downloads and logout', async t => {
    const serve = fixture(t);
    const preview = await serve('automation');
    const api = await serve('api');
    const browser = await playwright[engine].launch(engine === 'chromium' && process.env.CHROME_BIN
      ? { executablePath: process.env.CHROME_BIN } : {});
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (/^https?:/.test(request.url()) && ![preview.base, api.base].some(base => request.url().startsWith(base))) {
        errors.push('unexpected network request');
      }
    });
    await page.addInitScript(() => {
      window.activeBlobs = new Set();
      const create = URL.createObjectURL;
      const revoke = URL.revokeObjectURL;
      URL.createObjectURL = blob => {
        const link = create(blob);
        window.activeBlobs.add(link);
        return link;
      };
      URL.revokeObjectURL = link => { window.activeBlobs.delete(link); revoke(link); };
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    });

    const field = name => page.locator('[name="' + name + '"]');
    const click = selector => page.locator(selector).click();
    const choose = value => page.selectOption('#action', value);
    const count = async n => assert.equal(await page.locator('#steps li').count(), n);
    const download = async (selector, name) => {
      const pending = page.waitForEvent('download');
      await click(selector);
      const item = await pending;
      assert.equal(item.suggestedFilename(), name);
      return readFile(await item.path(), 'utf8');
    };
    const size = async width => {
      await page.setViewportSize({ width, height: 780 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    };
    const confirm = accept => page.once('dialog', dialog => accept ? dialog.accept() : dialog.dismiss());

    const register = async branch => {
      await field('code').fill(branch.code);
      await field('password').fill(branch.password);
      await field('confirm').fill(branch.password);
      await click('form[action=login] button');
    };
    await page.goto(preview.base);
    await size(320);
    await register(preview);
    await page.waitForSelector('#add');
    await page.goto(api.base);
    await register(api);
    await page.waitForSelector('[role=status]');
    await page.goto(preview.base);
    await size(1280);
    await click('#add');
    assert.match(await page.innerText('#error'), /선택자/);
    await click('#example');
    await count(3);
    await click('[aria-label="2번 단계 복제"]');
    await click('[aria-label="3번 단계 아래로 이동"]');
    await click('[aria-label="4번 단계 위로 이동"]');
    await count(4);
    await click('[aria-label="3번 단계 삭제"]');
    await click('[aria-label="1번 단계 수정"]');
    await page.fill('#selector', '#changed');
    assert.equal(await page.isDisabled('#download'), true);
    await click('#cancel');
    assert.match(await page.innerText('#steps'), /#order/);
    await click('[aria-label="3번 단계 수정"]');
    await page.fill('#value', special);
    await click('#add');
    await count(3);
    assert.equal(await page.locator('#steps img').count(), 0);
    await choose('wait');
    await page.fill('#seconds', 'abc');
    await click('#add');
    assert.match(await page.innerText('#error'), /대기 시간/);
    await page.fill('#seconds', '0.25');
    await click('#add');
    await count(4);
    await field('url').fill('javascript:bad');
    assert.equal(await page.isDisabled('#download'), true);
    assert.match(await page.innerText('#ready'), /HTTP/);
    await field('url').fill('https://example.test/');
    await field('browser').selectOption('firefox');
    await click('#help');
    assert.match(await page.innerText('#guide'), /playwright install firefox/);
    await page.keyboard.press('Escape');
    const height = await page.locator('.builder').evaluate(node => node.clientHeight);
    await click('#preview');
    assert.equal(await page.locator('.builder').evaluate(node => node.clientHeight), height);
    const js = await download('#download', 'playwright_scenario.js');
    assert.equal(js, await page.textContent('#code'));
    assert.match(js, /waitForTimeout\(250\)/);
    await click('#copy');
    assert.equal(await page.evaluate(() => window.copied), js);
    await field('format').selectOption('txt');
    assert.equal(await download('#download', 'playwright_scenario.txt'), js);
    const json = await download('#save', 'rossi-playwright.json');
    assert.equal(generate(JSON.parse(json)), js);
    await page.setInputFiles('#file', file('{'));
    await page.waitForSelector('#file-error:not(:empty)');
    await page.setInputFiles('#file', file(json.replace('firefox', 'invalid')));
    await page.waitForFunction(() => document.querySelector('#file-error').textContent.includes('브라우저'));
    assert.equal(js, await page.textContent('#code'));
    confirm(false);
    await click('#reset');
    await count(4);
    confirm(true);
    await click('#reset');
    await count(0);
    await page.setInputFiles('#file', file(json));
    await page.waitForSelector('#steps li');
    await count(4);
    assert.equal(await field('browser').inputValue(), 'firefox');
    await choose('type');
    await page.fill('#selector', '#unsaved');

    await click('[data-tool=appium]');
    for (const platform of ['android', 'ios']) for (const target of ['web', 'app']) {
      await field('platform').selectOption(platform);
      await field('target').selectOption(target);
      await count(0);
      await click('#example');
      await count(target === 'web' ? 3 : 4);
      assert.equal(await page.locator('#action option[value=back]').count(), platform === 'ios' && target === 'app' ? 0 : 1);
      await field('serverUrl').fill('');
      assert.equal(await page.isDisabled('#download'), true);
      await field('serverUrl').fill('http://127.0.0.1:4723');
      await choose('inputText');
      await page.selectOption('#selector-type', 'xpath');
      await page.fill('#selector', '//input');
      await page.fill('#value', special);
      await click('#add');
      await click('#preview');
      const python = await download('#download', 'appium_scenario.py');
      assert.equal(python, await page.textContent('#code'));
      assert.match(python, platform === 'android' ? /UiAutomator2Options/ : /XCUITestOptions/);
      assert.equal(python.includes('driver.get('), target === 'web');
      const parsed = spawnSync('python3', ['-IBc', 'import ast,sys; ast.parse(sys.stdin.read())'], { input: python, encoding: 'utf8' });
      assert.equal(parsed.status, 0, parsed.stderr);
    }
    for (const width of [320, 390, 560, 821, 1024]) await size(width);
    await size(390);
    await click('#sequence');
    await page.fill('#selector', 'x'.repeat(512));
    await page.fill('#value', special);
    await click('#add');
    await size(320);
    await click('#help');
    assert.match(await page.innerText('#guide'), /WebDriverAgent/);
    await click('#close');
    await field('platform').selectOption('android');
    await count(5);
    await field('target').selectOption('web');
    await count(4);
    await click('[data-tool=playwright]');
    await count(4);
    assert.equal(await page.inputValue('#selector'), '#unsaved');
    assert.equal(await page.inputValue('#action'), 'type');
    await page.waitForFunction(() => !window.activeBlobs.size);
    await page.reload();
    await count(0);
    assert.equal(await field('url').inputValue(), '');
    await click('form[action=logout] button');
    await field('password').waitFor();
    await page.goBack();
    // Firefox merges consecutive visits to the same URL and goes back to the API tab.
    if (page.url() === preview.base) await field('password').waitFor();
    else assert.equal(page.url(), api.base);
    assert.equal(await page.locator('#add').count(), 0);
    await page.goto(api.base);
    await page.waitForSelector('form[action=logout]');
    await page.goto(preview.base);
    await field('password').fill(api.password);
    await click('form[action=login] button');
    await page.waitForSelector('[role=alert]');
    await field('password').fill(preview.password);
    await click('form[action=login] button');
    await page.waitForSelector('#add');
    assert.deepEqual(errors, []);
  });
}
