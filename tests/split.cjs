// Isolated PHP login + local tools. All external admin pages are browser fixtures.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const playwright = require('playwright');

const engine = process.env.SPLIT_BROWSER || 'chromium';
const repo = path.resolve(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rossi-split-'));
const docroot = path.join(work, 'public');
const password = randomBytes(20).toString('hex');
const layoutKey = 'rossi-tools-split-v1';
const linkKey = 'rossi-tools-work-links-v2';
let server, browser, page;

async function serve() {
  for (const entry of ['index.php', 'short-links.php', 'app', 'tools', 'static']) {
    fs.cpSync(path.join(repo, entry), path.join(docroot, entry), { recursive: true });
  }
  const hash = execFileSync(process.env.PHP_BIN || 'php',
    ['-r', 'echo password_hash(stream_get_contents(STDIN), PASSWORD_BCRYPT, ["cost" => 4]);'],
    {input: password, encoding: 'utf8'});
  fs.writeFileSync(path.join(work, 'security.php'),
    "<?php return ['password_hash' => '" + hash + "'];", {mode: 0o600});
  fs.writeFileSync(path.join(work, 'router.php'), `<?php
    $path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
    if (!preg_match('~^/tools/([a-z0-9-]+)/?$~', $path, $matches)) return false;
    $_GET['tool'] = $matches[1];
    require __DIR__ . '/public/index.php';
  `);
  server = spawn(process.env.PHP_BIN || 'php', ['-S', '127.0.0.1:0', '-t', docroot, path.join(work, 'router.php')], {
    env: { ...process.env, ROSSI_TOOLS_SECURITY_DIR: work },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('exit', code => reject(new Error('PHP exited with ' + code)));
    server.stderr.on('data', data => {
      const match = data.toString().match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) resolve(match[0]);
    });
  });
}

async function shot(label) {
  if (engine !== 'webkit' && process.env.SPLIT_SHOTS && page && !page.isClosed()) {
    fs.mkdirSync(process.env.SPLIT_SHOTS, { recursive: true });
    await page.screenshot({ caret: 'initial', path: path.join(process.env.SPLIT_SHOTS, engine + '-' + label + '.png') });
  }
}

async function checkWindowGroups(context, split, remote) {
  const openKey = 'rossi-tools-split-open-windows-v1';
  const shared = 'link:shared';
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    filters: [], links: [{ id: 'shared', name: '같은 업무 링크', url: 'https://cbt.example.test/board' }],
  })), linkKey);
  const workspace = await context.newPage();
  await workspace.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'MacIntel' }));
  await workspace.goto(split);
  const count = n => workspace.locator('button[data-count="' + n + '"]').click();
  const button = i => workspace.locator('[data-slot="' + i + '"] .window-launch');
  const sites = [];
  const names = [];
  await count(6);
  for (let i = 0; i < 6; i++) {
    const opened = context.waitForEvent('page');
    // The very same registry ID must work in multiple panes. Two pasted
    // copies of its URL would already be distinct slot objects.
    if (i < 2 || i === 5) await workspace.locator('[data-source="' + shared + '"]').click();
    else {
      await workspace.fill('#direct-url', 'https://deny.example.test/board/' + i);
      await workspace.press('#direct-url', 'Enter');
    }
    const popup = await opened;
    await popup.locator('#query').fill('draft ' + i);
    sites.push(popup);
    names.push(await popup.evaluate(() => window.name));
    await workspace.bringToFront();
  }
  assert.equal(new Set(names).size, 6);
  const layout = () => workspace.evaluate(key => JSON.parse(localStorage.getItem(key)), layoutKey);
  assert.deepEqual((await layout()).tabs[0].slots.slice(0, 2), [shared, shared]);
  assert.deepEqual((await layout()).windowOnly, [shared]);
  const loads = remote.slice();
  await workspace.evaluate(() => {
    // Model a desktop that honors only the last activation in a burst.
    // The browser still targets the real named windows.
    window.activations = [];
    let pending = false;
    for (const owner of document.querySelectorAll('body > iframe')) {
      const open = owner.contentWindow.open.bind(owner.contentWindow);
      owner.contentWindow.open = (url, name, features) => {
        if (!url) {
          if (pending) window.activations.pop();
          else setTimeout(() => { pending = false; }, 0);
          pending = true;
          window.activations.push(name);
        }
        return open(url, name, features);
      };
    }
  });
  const take = () => workspace.evaluate(() => window.activations.splice(0));
  async function show(n, target) {
    assert.equal(await button(target).textContent(), '열린 창 보기');
    await button(target).click();
    await workspace.waitForFunction(name => window.activations.at(-1) === name, names[target]);
    await workspace.bringToFront();
    const peers = names.slice(0, n).filter(name => name !== names[target]);
    assert.deepEqual(await take(), [...peers, names[target]], 'restore the group and leave the selected pane on top');
  }
  await show(6, 0);
  await workspace.setViewportSize({ width: 640, height: 900 });
  for (let n = 1; n <= 6; n++) {
    await count(n);
    await show(n, 0);
    if (n > 1) await show(n, 1);
  }
  // A second selection in the same turn must take over the first group.
  await workspace.evaluate(() => {
    const buttons = document.querySelectorAll('.window-launch');
    buttons[0].click();
    buttons[1].click();
  });
  await workspace.waitForFunction(name => window.activations.at(-1) === name, names[1]);
  assert.deepEqual(await take(), [names[0], ...names.slice(2), names[1]]);
  await workspace.bringToFront();
  // Changing the active board during a group must cancel the remaining requests.
  await workspace.evaluate(() => {
    document.querySelector('[data-slot="0"] .window-launch').click();
    document.querySelectorAll('#phase-tabs button')[1].click();
  });
  await workspace.waitForTimeout(300);
  assert.deepEqual(await take(), [names[1]]);
  assert.deepEqual(remote, loads);
  assert.equal(context.pages().length, sites.length + 2);
  console.log(engine, 'Mac window-only groups, 1–6 narrow desktop panes, selected last and phase cancellation OK');

  await workspace.setViewportSize({ width: 1440, height: 900 });
  await workspace.getByRole('tab', { name: 'sandbox' }).click();
  await workspace.bringToFront();
  await count(2);
  await take();
  assert.equal(await button(0).textContent(), '이 칸에 창 열기');
  assert.equal(await button(1).textContent(), '이 칸에 창 열기');
  const relocating = context.waitForEvent('page');
  await button(1).click();
  const replacement = await relocating;
  await replacement.locator('#query').fill('new second draft');
  names[1] = await replacement.evaluate(() => window.name);
  await workspace.bringToFront();
  await take();
  await show(2, 1);
  assert.equal(await button(0).textContent(), '이 칸에 창 열기', 'show the first window without replacing it');
  assert.deepEqual(remote, [...loads, 'cbt.example.test']);
  assert.equal(context.pages().length, sites.length + 3);
  assert.equal(await replacement.locator('#query').inputValue(), 'new second draft');
  for (const [i, site] of sites.entries()) {
    assert.equal(await site.locator('#query').inputValue(), 'draft ' + i);
    await site.close();
  }
  await workspace.bringToFront();
  await workspace.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await button(0).textContent(), '새 창으로 열기');
  assert.equal(await button(1).textContent(), '열린 창 보기');
  const hints = await workspace.evaluate(key => JSON.parse(localStorage.getItem(key)), openKey);
  assert.deepEqual(hints.map(row => [row.slot, row.link]), [[1, 'shared']]);
  await replacement.close();
  await workspace.close();
  await page.bringToFront();
  await page.evaluate(keys => keys.forEach(key => localStorage.removeItem(key)), [layoutKey, linkKey, openKey]);
  remote.length = 0;
  console.log(engine, 'same registered link, 6 to 2, relocate then show, independent windows, drafts and close hints OK');
}

async function run() {
  const base = await serve();
  const split = base + '/tools/split/';
  browser = await playwright[engine].launch(engine === 'chromium' ?
    { executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ko-KR', timezoneId: 'Asia/Seoul' });
  context.setDefaultTimeout(6000);
  const remote = [];
  const errors = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base || url.protocol === 'blob:') return route.continue();
    if (!['sandbox.example.test', 'cbt.example.test', 'deny.example.test', 'legacy.example.test'].includes(url.hostname)) {
      errors.push('Unexpected request ' + url.hostname);
      return route.abort();
    }
    remote.push(url.hostname);
    if (route.request().headers().referer) errors.push('Referrer sent to ' + url.hostname);
    return route.fulfill({
      status: 200, contentType: 'text/html; charset=utf-8',
      headers: url.hostname === 'deny.example.test' ?
        { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' } : {},
      body: `<!doctype html><html lang="ko"><title>테스트 어드민</title>
        <style>body{margin:0;background:#f6f8fc;color:#1e2d42;font:15px system-ui}
        header{padding:16px 24px;color:#fff;background:#304570}main{padding:8px 24px}
        input,button{padding:10px 12px;border:1px solid #bcc7d8;border-radius:4px}
        button{color:white;background:#304570;cursor:pointer}</style>
        <header>모의 어드민 · ${url.hostname}</header><main>
        <h2>업무 목록</h2><input id="query" aria-label="조회" placeholder="검색어">
        <button id="login" onclick="this.textContent='로그인됨'">로그인</button>
        <a id="detail" href="/detail/42" rel="noreferrer">상세</a>
        <a id="edit" href="/edit/42" rel="noreferrer">수정</a></main></html>`,
    });
  });
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', m => {
    if (m.type() === 'error' && /Content Security Policy|Refused to/i.test(m.text()) && !/deny.example.test/.test(m.text())) errors.push(m.text());
  });
  const grid = page.locator('.split-board:visible');
  const visiblePanes = () => grid.locator('.split-pane:visible').count();
  const pane = i => grid.locator('[data-slot="' + i + '"]');
  const frame = i => pane(i).frameLocator('iframe');
  const checkWindowCard = async i => {
    await pane(i).locator('.window-card').waitFor();
    assert.equal(await pane(i).locator('iframe').count(), 0);
    assert.equal(await pane(i).locator('.window-launch').isVisible(), true);
  };
  const embed = async i => {
    await checkWindowCard(i);
    await pane(i).locator('.window-embed').click();
  };
  async function checkPopup(opened, hostname, managed = true) {
    const popup = await opened;
    await popup.locator('#query').waitFor();
    assert.equal(new URL(popup.url()).hostname, hostname);
    assert.equal(await popup.evaluate(managed => {
      if (document.referrer) return false;
      if (!managed) return window.opener === null;
      if (!window.opener || window.opener === window.opener.top) return false;
      try {
        void window.opener.document;
        return false;
      } catch (error) {
        return error.name === 'SecurityError';
      }
    }, managed), true);
    await page.bringToFront();
    return popup;
  }
  const choose = key => page.locator('[data-source="' + key + '"]').click();
  const count = n => page.locator('button[data-count="' + n + '"]').click();
  const stored = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), layoutKey);
  const modes = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)).links.map(link => link.openInSplit), linkKey);
  const phase = name => page.getByRole('tab', { name, exact: true });
  const nameTab = async name => {
    await page.fill('#phase-name', name);
    await page.click('#phase-save');
    await phase(name).waitFor();
  };
  const login = await page.goto(base + '/tools/json/?panel=1');
  assert.equal(login.headers()['x-frame-options'], 'DENY');
  assert.match(login.headers()['content-security-policy'], /frame-ancestors 'none'/);
  await page.fill('#password', password);
  await page.locator('.access-main button').click();
  await page.waitForSelector('.shell');
  for (const [route, frames, ancestor] of [
    ['/', "'none'", "'none'"], ['/tools/json/', "'none'", "'none'"],
    ['/tools/nothing/?panel=1', "'none'", "'none'"],
    ['/tools/split/?panel=1', "'self' https:", "'none'"], ['/tools/json/?panel=1', "'none'", "'self'"],
    ['/tools/qr/?panel=1', "'none'", "'self'"], ['/tools/sms/?panel=1', "'none'", "'self'"],
  ]) {
    const response = await context.request.get(base + route);
    const headers = response.headers();
    assert.ok(headers['content-security-policy'].includes('frame-src ' + frames + '; frame-ancestors ' + ancestor + ';'));
    assert.equal(headers['x-frame-options'], ancestor === "'self'" ? 'SAMEORIGIN' : 'DENY');
    const formAction = ancestor === "'self'" && !route.includes('/sms/') ? "'none'" : "'self'";
    assert.ok(headers['content-security-policy'].includes('form-action ' + formAction + ';'));
  }
  console.log(engine, 'authenticated panel, workspace, unknown route and login policies OK');

  await checkWindowGroups(context, split, remote);

  // Keep an unrelated tab alive while actually closing the split workspace.
  const openKey = 'rossi-tools-split-open-windows-v1';
  const warnsOnClose = tab => tab.evaluate(() =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    filters: [], links: [{ id: 'resume', name: '재개 테스트', url: 'https://deny.example.test/board' }],
  })), linkKey);
  const working = await context.newPage();
  await working.goto(split);
  assert.equal(await warnsOnClose(working), false, 'empty workspaces close freely');
  const firstOpen = context.waitForEvent('page');
  const directSite = 'https://cbt.example.test/items?test=private';
  await working.fill('#direct-url', directSite);
  await working.locator('#direct-url').press('Enter');
  const live = await checkPopup(firstOpen, 'cbt.example.test');
  await live.locator('#detail').click();
  await live.waitForURL('**/detail/42');
  await live.locator('#query').fill('작업 중인 초안');
  await live.evaluate(() => sessionStorage.setItem('fixture', 'current'));
  await working.bringToFront();
  const linkOpen = context.waitForEvent('page');
  await working.locator('#site-list button').click();
  const linked = await checkPopup(linkOpen, 'deny.example.test');
  await working.bringToFront();
  // Same URL, independent windows. Only the one still open should move with its pane.
  await working.locator('button[data-count="3"]').click();
  await working.locator('[data-slot="2"] .pane-empty').click();
  const duplicateOpen = context.waitForEvent('page');
  await working.fill('#direct-url', directSite);
  await working.locator('#direct-url').press('Enter');
  const duplicate = await checkPopup(duplicateOpen, 'cbt.example.test');
  await duplicate.close();
  await working.bringToFront();
  await working.evaluate(() => window.dispatchEvent(new Event('focus')));
  const handle = index => working.locator('[data-slot="' + index + '"] .pane-pick');
  await handle(0).dragTo(handle(2));
  assert.deepEqual(await working.evaluate(key => JSON.parse(localStorage.getItem(key)).map(row => row.slot), openKey), [1, 2]);
  await handle(2).dragTo(handle(0));
  await working.locator('button[data-count="2"]').click();
  const savedWork = await stored();
  assert.equal(await warnsOnClose(working), true);
  if (engine === 'chromium') {
    for (const leave of [false, true]) {
      const prompt = working.waitForEvent('dialog');
      await working.close({ runBeforeUnload: true });
      const warning = await prompt;
      assert.equal(warning.type(), 'beforeunload');
      if (leave) {
        await Promise.all([working.waitForEvent('close'), warning.accept()]);
      } else {
        await warning.dismiss();
        assert.ok(!working.isClosed());
        assert.ok(await working.locator('[data-slot="0"] .pane-back').first().isEnabled());
        assert.equal(await live.locator('#query').inputValue(), '작업 중인 초안');
      }
    }
  } else await working.close();

  remote.length = 0;
  const returning = await context.newPage();
  await returning.goto(split);
  const held = returning.locator('.window-card[data-state="previous"]');
  await held.nth(1).waitFor();
  const hints = () => returning.evaluate(key => JSON.parse(localStorage.getItem(key)), openKey);
  const openRows = await hints();
  assert.equal(openRows.length, 2);
  assert.doesNotMatch(JSON.stringify(openRows), /example|private|fixture|초안|ROSSITOOLSSESSID/);
  assert.equal(await returning.locator('.pane-back:enabled').count(), 0);
  await returning.getByRole('tab', { name: 'cbt' }).click();
  await returning.getByRole('tab', { name: 'sandbox' }).click();
  await returning.reload();
  await held.nth(1).waitFor();
  assert.deepEqual(await stored(), savedWork);
  assert.deepEqual(await hints(), openRows, 'reopening does not extend the retention period');
  assert.equal(context.pages().length, 4, 'no helper tab or duplicate site');
  assert.deepEqual(remote, []);
  const manualOpen = context.waitForEvent('page');
  await held.first().getByRole('button', { name: '새 창으로 열기' }).click();
  const manual = await checkPopup(manualOpen, 'cbt.example.test');
  assert.deepEqual(remote, ['cbt.example.test']);
  assert.equal(new URL(live.url()).pathname, '/detail/42');
  assert.equal(await live.locator('#query').inputValue(), '작업 중인 초안');
  assert.equal(await live.evaluate(() => sessionStorage.getItem('fixture')), 'current');
  await manual.close();
  await returning.bringToFront();
  await returning.close();
  await linked.close();
  await live.close();
  await page.bringToFront();
  await page.evaluate(keys => keys.forEach(key => localStorage.removeItem(key)), [layoutKey, linkKey, openKey]);
  remote.length = 0;
  console.log(engine, 'split tab close, retained sessions, no automatic duplicate and manual retry OK');

  // Deployment URLs can change before a site is ever registered.
  await page.goto(split);
  const address = page.locator('#direct-url');
  const directOpen = page.locator('#direct-url-form button');
  const initialUrl = 'https://sandbox.example.test/build/123?phase=qa&lang=ko#queue';
  const nextUrl = 'https://cbt.example.test/build/124?next=%2Fadmin#list';
  const registry = () => page.evaluate(key => localStorage.getItem(key), linkKey);
  const single = page.getByRole('button', { name: '1분할', exact: true });
  const checkSingle = async () => {
    assert.equal(await single.getAttribute('aria-pressed'), 'true');
    assert.equal(await grid.locator('.split-pane:visible').count(), 1);
    assert.deepEqual(await pane(0).boundingBox(), await grid.boundingBox());
    assert.equal(await grid.locator('[role=separator]:visible, .pane-zoom:visible').count(), 0);
    assert.equal(await page.locator('.pane-jumps button:visible').count(), 0);
    assert.ok(await page.isDisabled('#split-rotate') && await page.isDisabled('#split-even'));
    assert.equal(await pane(0).locator('.pane-pick').evaluate(el => el.draggable), false);
    assert.equal(await page.textContent('#source-target'), '1번 화면에 열기');
  };
  assert.deepEqual(await page.locator('.split-count button').evaluateAll(buttons =>
    buttons.map(b => Number(b.dataset.count))), [1, 2, 3, 4, 5, 6]);
  await single.click();
  await checkSingle();
  await choose('tool:json');
  await frame(0).locator('#json-input').fill('다른 칸의 입력');
  await checkSingle();
  await shot('one');
  await count(2);
  assert.equal(await frame(0).locator('#json-input').inputValue(), '다른 칸의 입력');
  assert.ok(await pane(0).locator('.pane-zoom').isVisible());
  assert.ok(await page.isEnabled('#split-rotate') && await page.isEnabled('#split-even'));
  await pane(1).locator('.pane-empty').click();
  assert.ok(await address.evaluate(el => el === document.activeElement));
  const initialLayout = await stored();
  for (const value of ['', 'not a url', 'javascript:void(0)', 'data:text/html,test', '//sandbox.example.test',
    'https://user:pass@sandbox.example.test/', 'https://']) {
    await address.fill(value);
    await address.press('Enter');
    assert.equal(await address.getAttribute('aria-invalid'), 'true');
    assert.deepEqual(await stored(), initialLayout);
  }
  await address.fill(initialUrl);
  assert.deepEqual(remote, [], 'no network traffic on paste');
  assert.equal(await page.locator('#direct-url-error').textContent(), '');
  await shot('direct-url');
  const launchDirect = context.waitForEvent('page');
  await address.press('Enter');
  const build = await checkPopup(launchDirect, 'sandbox.example.test');
  assert.equal(build.url(), initialUrl);
  await checkWindowCard(1);
  assert.equal(await pane(1).locator('.pane-name').textContent(), 'sandbox.example.test');
  assert.equal(await address.inputValue(), '');
  const firstLayout = await stored();
  assert.deepEqual(firstLayout.tabs[0].slots.slice(0, 2), ['tool:json', { type: 'url', url: initialUrl, openInSplit: false }]);
  await build.locator('#query').fill('작업 중');
  await page.bringToFront();
  await pane(1).locator('.pane-pick').click();
  assert.equal(await address.inputValue(), initialUrl);
  await directOpen.click();
  await page.bringToFront();
  assert.equal(await build.locator('#query').inputValue(), '작업 중');
  await pane(1).locator('.pane-pick').click();
  await address.fill(nextUrl);
  page.once('dialog', d => d.dismiss());
  await directOpen.click();
  assert.deepEqual(await stored(), firstLayout);
  assert.deepEqual(remote, ['sandbox.example.test']);
  page.once('dialog', d => d.accept());
  await directOpen.click();
  await build.waitForURL(nextUrl);
  await page.bringToFront();
  assert.equal(context.pages().length, 2);
  assert.deepEqual(remote, ['sandbox.example.test', 'cbt.example.test']);
  assert.equal(await frame(0).locator('#json-input').inputValue(), '다른 칸의 입력');
  assert.equal((await stored()).tabs[0].slots[1].url, nextUrl);
  assert.doesNotMatch(JSON.stringify(await stored()), /build\/123/);
  assert.equal(await registry(), null);
  assert.equal(await page.locator('#site-list button').count(), 0);
  await build.close();
  await page.bringToFront();
  const restoringBuild = context.waitForEvent('page');
  await page.reload();
  const latest = await checkPopup(restoringBuild, 'cbt.example.test');
  assert.equal(latest.url(), nextUrl);
  const backIn = i => pane(i).getByRole('button', { name: '이 창에서 뒤로 가기' });
  const backWarning = page.getByRole('alertdialog', { name: '이전 페이지로 돌아갈까요?' });
  const confirmBack = async i => {
    await backIn(i).click();
    await backWarning.getByRole('button', { name: '뒤로 가기' }).click();
    await backWarning.waitFor({ state: 'hidden' });
  };
  assert.equal(await backIn(0).count(), 0, 'no popup controls on an embedded tool');
  await frame(0).locator('#json-input').fill('옆 칸에서 작성 중');
  await latest.locator('#detail').click();
  await latest.waitForURL('**/detail/42');
  await latest.locator('#edit').click();
  await latest.waitForURL('**/edit/42');
  await latest.locator('#query').fill('저장 전 초안');
  await page.bringToFront();
  // The bottom-right Back button can sit directly under the confirmation.
  await count(4);
  await pane(1).locator('.pane-pick').dragTo(pane(3).locator('.pane-empty'));
  await backIn(3).dblclick();
  assert.equal(await backWarning.isVisible(), true, 'double-click must not confirm Back');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'back-cancel');
  await page.keyboard.press('Enter');
  await backWarning.waitFor({ state: 'hidden' });
  assert.equal(await latest.locator('#query').inputValue(), '저장 전 초안');
  await pane(3).locator('.pane-pick').dragTo(pane(1).locator('.pane-empty'));
  await count(2);
  const beforeBack = await stored();
  await shot('window-back');
  await backIn(1).click();
  await backWarning.waitFor();
  assert.equal(await backWarning.locator('#back-target').textContent(), '2번 칸 · cbt.example.test');
  assert.match(await backWarning.textContent(), /저장하지 않은 내용이 사라질 수 있습니다/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'back-cancel');
  await shot('back-warning');
  for (const [width, height] of [[320, 568], [640, 320]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await backWarning.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
    await shot('back-warning-' + width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await backWarning.getByRole('button', { name: '취소' }).click();
  await pane(1).locator('.pane-zoom').click();
  for (const key of ['Escape', 'Enter']) {
    await backIn(1).press('Enter');
    await backWarning.waitFor();
    await page.keyboard.press(key);
    await backWarning.waitFor({ state: 'hidden' });
    assert.equal(await visiblePanes(), 1, 'dismissing Back keeps the pane zoomed');
    assert.equal(new URL(latest.url()).pathname, '/edit/42');
    assert.equal(await latest.locator('#query').inputValue(), '저장 전 초안');
  }
  await pane(1).locator('.pane-zoom').click();
  assert.equal(await frame(0).locator('#json-input').inputValue(), '옆 칸에서 작성 중');
  assert.deepEqual(await stored(), beforeBack);
  assert.equal(context.pages().length, 2);
  if (engine === 'chromium') {
    await latest.locator('#query').click();
    await latest.locator('#query').fill('이동 취소');
    await latest.evaluate(() => {
      window.onbeforeunload = e => { e.preventDefault(); e.returnValue = true; };
    });
    await page.bringToFront();
    const dismiss = latest.waitForEvent('dialog').then(async dialog => {
      assert.equal(dialog.type(), 'beforeunload');
      await dialog.dismiss();
    });
    await Promise.all([dismiss, confirmBack(1)]);
    await latest.evaluate(() => { window.onbeforeunload = null; });
    assert.equal(new URL(latest.url()).pathname, '/edit/42');
    assert.equal(await latest.locator('#query').inputValue(), '이동 취소');
    await page.bringToFront();
  }
  for (const expected of ['**/detail/42', nextUrl]) {
    await confirmBack(1);
    await latest.waitForURL(expected);
    await page.bringToFront();
    assert.equal(page.url(), split);
    assert.equal(await frame(0).locator('#json-input').inputValue(), '옆 칸에서 작성 중');
    assert.deepEqual(await stored(), beforeBack);
    assert.equal(context.pages().length, 2);
  }
  await confirmBack(1);
  await pane(1).getByText('이 창에 이전 페이지가 없습니다.').waitFor();
  await latest.waitForURL(nextUrl);
  await latest.locator('#query').waitFor();
  // A forward visit must not replay a previous Back request.
  await latest.evaluate(() => history.forward());
  await latest.locator('#split-return').click();
  await latest.waitForURL(nextUrl);
  await page.bringToFront();
  assert.equal(context.pages().length, 2);
  await backIn(1).click();
  await latest.close();
  await page.bringToFront();
  await backWarning.getByRole('button', { name: '뒤로 가기' }).click();
  assert.equal(context.pages().length, 1, 'stale confirmation never reopens a closed window');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(await backIn(1).isDisabled(), true);
  console.log(engine, 'Back warning, cancel, Escape, default Enter, confirmed steps and closed window OK');
  await embed(1);
  assert.equal(await backIn(1).count(), 0, 'no popup controls in inline mode');
  await frame(1).locator('#query').waitFor();
  await page.reload();
  await frame(1).locator('#query').waitFor();
  assert.equal((await stored()).tabs[0].slots[1].openInSplit, true);
  assert.equal(await registry(), null);
  await page.evaluate(key => localStorage.removeItem(key), layoutKey);
  await page.goto(base);
  remote.length = 0;
  console.log(engine, 'direct URL validation, popup reuse, replacement, reload and per-pane inline mode OK');

  // Exercise real dashboard registration, not just prepared storage.
  for (const [name, url] of [['sandbox 어드민', 'https://sandbox.example.test/board'], ['cbt 어드민', 'https://cbt.example.test/'],
    ['표시 제한', 'https://deny.example.test/'], ['이전 시스템', 'http://legacy.example.test/']]) {
    await page.click('#add-work-link');
    await page.fill('#work-link-name', name);
    await page.fill('#work-link-url', url);
    assert.equal(await page.isChecked('#work-link-inline'), false);
    assert.equal(await page.isEnabled('#work-link-inline'), url.startsWith('https:'));
    await page.click('.link-save');
  }
  assert.deepEqual(await modes(), [false, false, false, false]);
  const admin = page.locator('.work-link-card').filter({ hasText: 'sandbox 어드민' });
  assert.equal(await admin.locator('.work-link-open').getAttribute('href'), 'https://sandbox.example.test/board');
  assert.equal(await page.locator('#work-links .split-link, #work-links [href*="/tools/split/"]').count(), 0);
  assert.equal(await page.locator('#work-links .work-link-open[target="_blank"]').count(), 4);
  assert.equal(await page.locator('.topbar .split-link').count(), 1);
  await shot('dashboard');
  await page.locator('.topbar .split-link').click();
  await page.locator('#site-list button').first().waitFor();
  assert.deepEqual(remote, []);
  // Open pane 2 first. A click in the workspace can cover its live popup.
  await pane(1).locator('.pane-empty').click();
  const openingRight = context.waitForEvent('page');
  await page.locator('#site-list button').filter({ hasText: '표시 제한' }).click();
  const rightPopup = await checkPopup(openingRight, 'deny.example.test');
  const rightName = await rightPopup.evaluate(() => window.name);
  await rightPopup.locator('#query').fill('2번 입력값');
  await page.bringToFront();
  assert.deepEqual(remote, ['deny.example.test']);
  remote.length = 0;
  // Record which window was requested. Counting pages alone misses a no-op focus().
  await page.evaluate(() => {
    const owners = document.querySelectorAll('body > iframe');
    window.requests = [];
    for (const owner of owners) {
      const original = owner.contentWindow.open.bind(owner.contentWindow);
      owner.contentWindow.open = (url, name, features) => {
        window.requests.push([url, name]);
        return window.rejectSwitch ? null : original(url, name, features);
      };
    }
  });
  const takeRequests = () => page.evaluate(() => window.requests.splice(0));
  const automatic = context.waitForEvent('page');
  await page.locator('#site-list button').filter({ hasText: 'sandbox 어드민' }).click();
  const firstPopup = await checkPopup(automatic, 'sandbox.example.test');
  await checkWindowCard(0);
  const launch = pane(0).locator('.window-launch');
  const message = pane(0).locator('.pane-message');
  const switcher = await page.evaluate(() => navigator.platform.includes('Mac')) ? /브라우저의 창 메뉴/ : /Alt \+ Tab/;
  const returnToSplit = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await pane(0).locator('.window-card a').isVisible(), false);
  assert.equal(await launch.textContent(), '열린 창 보기');
  assert.match(await message.textContent(), switcher);
  await firstPopup.locator('#query').fill('창에 유지할 검색 조건');
  await firstPopup.evaluate(() => history.pushState(null, '', '/detail/42'));
  await page.bringToFront();

  const windowName = await firstPopup.evaluate(() => window.name);
  assert.match(windowName, /^rossi-[0-9a-f-]{36}$/);
  assert.notEqual(windowName, rightName);
  // Opening a new window consumes the click. Ask for the other one first.
  assert.deepEqual(await takeRequests(), [['', rightName], ['https://sandbox.example.test/board', windowName]]);
  for (const [index, first, last] of [[1, windowName, rightName], [0, rightName, windowName]]) {
    await pane(index).locator('.window-launch').click();
    await page.waitForFunction(() => window.requests.length >= 2);
    await page.bringToFront();
    assert.deepEqual(await takeRequests(), [['', first], ['', last]]);
  }
  assert.equal(await rightPopup.locator('#query').inputValue(), '2번 입력값');
  assert.equal(context.pages().length, 3);
  await phase('cbt').click();
  await returnToSplit();
  assert.deepEqual(await takeRequests(), [], 'skip windows on an inactive board');
  await phase('sandbox').click();
  await page.bringToFront();
  assert.deepEqual(await takeRequests(), [['', windowName], ['', rightName]], 'raise each window once');
  await pane(0).locator('.pane-zoom').click();
  await launch.click();
  await page.bringToFront();
  assert.deepEqual(await takeRequests(), [['', windowName]], 'skip a hidden pane');
  await pane(0).locator('.pane-zoom').click();
  await count(1);
  await checkSingle();
  await returnToSplit();
  assert.deepEqual(await takeRequests(), [], 'do not raise hidden or resized windows in a single pane');
  assert.equal(await rightPopup.locator('#query').inputValue(), '2번 입력값');
  await count(2);
  assert.equal(await launch.textContent(), '열린 창 보기');
  // Navigate the second site (which forbids framing) without reloading
  // either the first site's draft or the saved URL of the second site.
  assert.deepEqual(remote, ['sandbox.example.test']);
  await rightPopup.evaluate(() => history.pushState(null, '', '/detail/42'));
  await page.bringToFront();
  await backIn(0).click();
  assert.equal(await backWarning.locator('#back-target').textContent(), '1번 칸 · sandbox.example.test');
  await returnToSplit();
  await backWarning.getByRole('button', { name: '취소' }).click();
  assert.deepEqual(await takeRequests(), [], 'no popup is raised while deciding or cancelling');
  await confirmBack(1);
  await rightPopup.waitForURL('https://deny.example.test/');
  await page.bringToFront();
  assert.deepEqual(await takeRequests(), [['', windowName], ['', rightName]]);
  assert.equal(firstPopup.url(), 'https://sandbox.example.test/detail/42');
  assert.equal(await firstPopup.locator('#query').inputValue(), '창에 유지할 검색 조건');
  assert.equal(context.pages().length, 3);
  assert.ok(remote.slice(1).every(host => host === 'deny.example.test'));
  remote.length = 1;
  await rightPopup.close();
  await page.bringToFront();
  await launch.click();
  await page.bringToFront();
  assert.deepEqual(await takeRequests(), [['', windowName]], 'leave a closed popup closed');
  assert.deepEqual(remote, ['sandbox.example.test']);
  assert.equal(await pane(1).locator('.window-launch').textContent(), '새 창으로 열기');
  page.once('dialog', d => d.accept());
  await pane(1).locator('.pane-clear').click();
  console.log(engine, 'two window-only sites, restore peers first, skip hidden and closed windows OK');

  await launch.click();
  assert.match(await message.textContent(), /창 전환을 요청했습니다.*새 창/);
  assert.match(await message.textContent(), switcher);
  await page.bringToFront();
  await returnToSplit();
  await page.bringToFront();
  await phase('cbt').click();
  await returnToSplit(); // No window for the inactive sandbox phase.
  await phase('sandbox').click();
  await page.bringToFront();
  assert.deepEqual(await page.evaluate(() => window.requests), Array(3).fill(['', windowName]));
  assert.equal(await launch.textContent(), '열린 창 보기');
  assert.equal(context.pages().length, 2);
  assert.deepEqual(remote, ['sandbox.example.test']);
  assert.equal(await firstPopup.locator('#query').inputValue(), '창에 유지할 검색 조건');
  assert.equal(new URL(firstPopup.url()).pathname, '/detail/42');
  assert.equal(await page.locator('body > iframe').evaluateAll(owners => owners.length > 0 && owners.every(owner =>
    !owner.src && owner.hidden && owner.contentDocument.URL === 'about:blank' &&
    owner.sandbox.value === 'allow-same-origin allow-popups allow-popups-to-escape-sandbox')), true);

  // The header action must open a separate, detached page even with a live popup.
  const separate = context.waitForEvent('page');
  await pane(0).locator('.pane-window').click();
  const newPopup = await checkPopup(separate, 'sandbox.example.test', false);
  assert.equal(new URL(newPopup.url()).pathname, '/board');
  await newPopup.close();
  await page.bringToFront();
  await page.evaluate(() => { window.rejectSwitch = true; });
  await returnToSplit();
  assert.equal(await launch.textContent(), '열린 창 보기');
  await page.evaluate(() => { window.rejectSwitch = false; });
  await launch.click();
  await page.bringToFront();
  assert.match(await message.textContent(), /창 전환을 요청했습니다/);
  await page.evaluate(() => { window.rejectSwitch = true; });
  await launch.click();
  assert.match(await message.textContent(), switcher);
  assert.equal(await launch.textContent(), '새 창으로 열기');
  await returnToSplit();
  await phase('cbt').click();
  await phase('sandbox').click();
  assert.equal(await launch.textContent(), '새 창으로 열기');
  assert.equal(await firstPopup.locator('#query').inputValue(), '창에 유지할 검색 조건');
  assert.equal(context.pages().length, 2);
  assert.deepEqual(remote, ['sandbox.example.test', 'sandbox.example.test']);
  await shot('switch-limited');
  await page.evaluate(() => { window.rejectSwitch = false; });
  const retry = context.waitForEvent('page');
  await launch.click();
  const replacement = await checkPopup(retry, 'sandbox.example.test');
  assert.equal(new URL(replacement.url()).pathname, '/board');
  assert.equal(await firstPopup.locator('#query').inputValue(), '창에 유지할 검색 조건');
  await firstPopup.close();
  await replacement.close();
  await page.bringToFront();
  await returnToSplit();
  assert.match(await message.textContent(), /닫혔거나/);
  assert.equal(await launch.textContent(), '새 창으로 열기');
  assert.equal(context.pages().length, 1);
  assert.deepEqual(remote, Array(3).fill('sandbox.example.test'));
  remote.length = 0;
  console.log(engine, 'browser tab return, live popup, explicit new window, blocked switch and closed popup OK');
  // Chrome can hide the workspace inside open() without sending the hidden
  // event. A return to the workspace must not send the user back to that tab.
  await page.evaluate(() => {
    window.tabSwitches = 0;
    for (const owner of document.querySelectorAll('body > iframe')) {
      const open = owner.contentWindow.open.bind(owner.contentWindow);
      owner.contentWindow.open = (url, ...args) => {
        if (!url && window.rejectSwitch) return null;
        const popup = open(url, ...args);
        if (url) Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        else window.tabSwitches++;
        return popup;
      };
    }
  });
  const otherWindow = context.waitForEvent('page');
  await page.locator('#site-list button').filter({ hasText: 'cbt 어드민' }).click();
  const cbtPopup = await checkPopup(otherWindow, 'cbt.example.test');
  await checkWindowCard(1);
  await page.evaluate(() => { delete document.hidden; });
  await returnToSplit();
  assert.equal(await pane(1).locator('.window-launch').textContent(), '열린 탭 보기');
  assert.equal(await page.evaluate(() => window.tabSwitches), 0);
  await pane(1).locator('.window-launch').click();
  await page.bringToFront();
  await returnToSplit();
  assert.equal(await page.evaluate(() => window.tabSwitches), 1);
  await page.evaluate(() => { window.rejectSwitch = true; });
  await pane(1).locator('.window-launch').click();
  await phase('cbt').click();
  await phase('sandbox').click();
  assert.equal(await pane(1).locator('.window-launch').textContent(), '새 창으로 열기');
  await page.evaluate(() => { window.rejectSwitch = false; });
  await cbtPopup.close();
  await page.bringToFront();
  assert.deepEqual(remote, ['cbt.example.test']);
  // After a reload only the explicitly enabled link may be an iframe.
  await pane(1).locator('.pane-mode').click();
  await frame(1).locator('#query').waitFor();
  assert.deepEqual(await modes(), [false, true, false, false]);
  remote.length = 0;
  const reopened = context.waitForEvent('page');
  await page.reload();
  const restoredPopup = await checkPopup(reopened, 'sandbox.example.test');
  await checkWindowCard(0);
  await frame(1).locator('#query').waitFor();
  assert.deepEqual([...remote].sort(), ['cbt.example.test', 'sandbox.example.test']);
  await restoredPopup.close();
  const switched = context.waitForEvent('page');
  await pane(1).locator('.pane-mode').click();
  const switchedPopup = await checkPopup(switched, 'cbt.example.test');
  await switchedPopup.close();
  await page.bringToFront();
  assert.deepEqual(await modes(), [false, false, false, false]);
  page.once('dialog', d => d.accept());
  await pane(1).locator('.pane-clear').click();
  assert.equal(context.pages().length, 1);
  remote.length = 0;
  console.log(engine, 'automatic windows, phase reuse, mixed inline/window restore and switching back OK');

  // Simulate a browser that blocks automatic popups but permits a manual retry.
  await page.addInitScript(() => {
    if (window !== top) return;
    window.attempts = 0;
    function blockPopups(host) {
      const original = host.open.bind(host);
      host.open = (...args) => {
        window.attempts++;
        window.lastPopupFeatures = args[2];
        return window.allowPopup ? original(...args) : null;
      };
    }
    blockPopups(window);
    const append = Element.prototype.append;
    Element.prototype.append = function (...nodes) {
      append.apply(this, nodes);
      for (const el of nodes) {
        if (el instanceof HTMLIFrameElement && el.hidden && el.sandbox.contains('allow-popups')) {
          blockPopups(el.contentWindow);
        }
      }
    };
  });
  // A saved layout from before the default changed can include an empty exception list.
  const original = await stored();
  await page.evaluate(([key, snapshot]) => {
    localStorage.setItem(key, JSON.stringify({active: snapshot.active, tabs: snapshot.tabs, windowOnly: []}));
  }, [layoutKey, original]);
  await page.reload();
  await checkWindowCard(0);
  assert.equal(await page.evaluate(() => window.attempts), 1);
  assert.match(await pane(0).locator('.pane-message').textContent(), /팝업/);
  assert.equal(await pane(0).locator('.window-card a').isVisible(), true);
  assert.deepEqual((await stored()).tabs, original.tabs);
  assert.deepEqual(remote, []);
  await shot('default-window');
  console.log(engine, 'legacy layout attempts one window, blocked popup never falls back to iframe OK');
  await embed(0);
  await frame(0).locator('#login').press('Enter');
  assert.deepEqual(await modes(), [true, false, false, false]);
  assert.equal(await frame(0).locator('#login').textContent(), '로그인됨');
  await frame(0).locator('#query').fill('유지할 검색 조건');
  await choose('tool:json');
  await frame(1).locator('#json-input').fill('{"draft": 42}');
  await frame(1).locator('#json-format').click();
  assert.match(await frame(1).locator('#json-output').textContent(), /draft/);
  assert.equal(await frame(1).locator('.topbar').count(), 0);
  assert.deepEqual(remote, ['sandbox.example.test']);
  const names = () => page.getByRole('tab').allTextContents();
  const defaults = ['sandbox', 'cbt', '운영'];
  assert.deepEqual(await names(), defaults);
  assert.deepEqual((await stored()).tabs.map(tab => tab.count), [2, 2, 2]);
  assert.equal(await phase('sandbox').getAttribute('aria-selected'), 'true');
  await shot('two');
  console.log(engine, 'dashboard cards open only in a new tab, split sidebar and JSON interactions OK');

  const checkDraft = async () => {
    assert.equal(await frame(0).locator('#login').textContent(), '로그인됨');
    assert.equal(await frame(0).locator('#query').inputValue(), '유지할 검색 조건');
    assert.equal(await frame(1).locator('#json-input').inputValue(), '{"draft": 42}');
  };
  const box = i => pane(i).boundingBox();
  const resize = async (axis, pixels) => {
    const handle = grid.locator('[data-axis="' + axis + '"]');
    const rect = await handle.boundingBox();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + (axis.startsWith('x') ? pixels : 0), y + (axis.startsWith('y') ? pixels : 0), { steps: 6 });
    await page.mouse.up();
  };
  assert.equal(await visiblePanes(), 2);
  // Dragging an inactive tab across the active one must not visit the dragged
  // workspace, reset the active board or reload its frames.
  const beforeMoves = await stored();
  await pane(1).locator('.pane-zoom').click();
  await phase('운영').dragTo(phase('sandbox'));
  assert.deepEqual(await names(), ['운영', 'sandbox', 'cbt']);
  assert.equal((await stored()).active, 1);
  assert.equal(await phase('sandbox').getAttribute('aria-selected'), 'true');
  assert.equal(await grid.getAttribute('aria-labelledby'), await phase('sandbox').getAttribute('id'));
  assert.equal(await phase('sandbox').getAttribute('aria-controls'), await grid.getAttribute('id'));
  assert.equal(await page.locator('.split-board').count(), 1);
  assert.equal(await visiblePanes(), 1);
  await phase('sandbox').press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  assert.deepEqual(await names(), ['sandbox', '운영', 'cbt']);
  assert.equal(await phase('sandbox').evaluate(el => el === document.activeElement), true);
  await page.keyboard.press('Shift+ArrowRight');
  await phase('운영').dragTo(phase('cbt'));
  assert.deepEqual(await names(), defaults);
  const strip = page.locator('#phase-tabs');
  const first = await phase('sandbox').boundingBox();
  const second = await phase('cbt').boundingBox();
  const gap = (first.x + first.width + second.x) / 2 - (await strip.boundingBox()).x;
  await phase('운영').dragTo(strip, { targetPosition: { x: gap, y: 16 } });
  assert.deepEqual(await names(), ['sandbox', '운영', 'cbt']);
  await phase('운영').dragTo(phase('cbt'));
  assert.deepEqual(await stored(), beforeMoves);
  assert.equal(await page.locator('#phase-tabs [data-insert]').count(), 0);
  await pane(1).locator('.pane-zoom').click();
  await checkDraft();
  assert.deepEqual(remote, ['sandbox.example.test']);
  console.log(engine, 'tab drag and keyboard moves retain active board, zoom, frames and drafts OK');
  await page.click('#split-rotate');
  assert.ok((await box(1)).y > (await box(0)).y);
  await page.click('#split-rotate');
  const initialWidth = (await box(0)).width;
  await resize('x', 96);
  assert.ok((await box(0)).width > initialWidth + 85);
  await grid.locator('[data-axis=x]').press('ArrowLeft');
  assert.ok((await box(0)).width < initialWidth + 55);
  await page.click('#split-even');
  assert.ok(Math.abs((await box(0)).width - initialWidth) < 2);
  await count(3);
  assert.equal(await visiblePanes(), 3);
  await choose('tool:temporary-note');
  await frame(2).locator('#temporary-note-input').fill('임시 작성 중');
  assert.ok((await box(0)).height > 1.8 * (await box(1)).height);
  await page.click('#split-rotate');
  assert.ok((await box(0)).width > 1.8 * (await box(1)).width);
  await shot('three');
  await page.click('#split-rotate');
  await count(4);
  assert.equal(await visiblePanes(), 4);
  await choose('tool:timer');
  await frame(3).locator('#timer-minutes').fill('14');
  assert.ok((await box(0)).x < (await box(1)).x && (await box(0)).y < (await box(2)).y);
  await pane(2).locator('.pane-zoom').click();
  assert.equal(await visiblePanes(), 1);
  await pane(2).locator('.pane-zoom').click();
  assert.equal(await visiblePanes(), 4);
  await count(2);
  await count(4);
  await checkDraft();
  assert.equal(await frame(2).locator('#temporary-note-input').inputValue(), '임시 작성 중');
  assert.equal(Number(await frame(3).locator('#timer-minutes').inputValue()), 14);
  await shot('four');
  console.log(engine, '2–4 panes, orientation, resize, zoom and hidden drafts OK');

  const checkGrid = async (cols, rows, n) => {
    assert.equal(await visiblePanes(), n);
    const cells = await Promise.all(Array.from({ length: n }, (_, i) => box(i)));
    const board = await grid.boundingBox();
    assert.equal(new Set(cells.map(c => Math.round(c.x))).size, cols);
    assert.equal(new Set(cells.map(c => Math.round(c.y))).size, rows);
    for (const [i, cell] of cells.entries()) {
      assert.ok(cell.width > 0 && cell.height > 0 && cell.x >= board.x && cell.y >= board.y);
      assert.ok(cell.x + cell.width <= board.x + board.width + 1 && cell.y + cell.height <= board.y + board.height + 1);
      for (const other of cells.slice(0, i)) {
        assert.ok(cell.x >= other.x + other.width || cell.y >= other.y + other.height ||
          other.x >= cell.x + cell.width || other.y >= cell.y + cell.height, 'panes must not overlap');
      }
    }
    assert.equal(await grid.locator('[role=separator]:visible').count(), cols + rows - 2);
  };
  await count(5);
  await checkGrid(3, 2, 5);
  assert.ok((await box(0)).height > 1.9 * (await box(1)).height);
  await choose('tool:qr');
  await frame(4).locator('#qr-data').fill('5번 입력');
  await shot('five');
  await page.click('#split-rotate');
  await checkGrid(2, 3, 5);
  assert.ok((await box(0)).width > 1.9 * (await box(1)).width);
  assert.equal(await pane(0).locator('.pane-window svg').evaluate(el => getComputedStyle(el).transform), 'none');
  await grid.locator('[data-axis=y2]').press('ArrowUp');
  const fiveCuts = (await stored()).tabs[0].cuts;
  assert.ok(fiveCuts[1] < 65);
  await shot('five-stacked');
  await count(6);
  await checkGrid(3, 2, 6);
  assert.equal(await page.locator('.split-count button.stacked[data-count="5"]').count(), 1);
  assert.equal(await page.locator('.split-count button.stacked[data-count="6"]').count(), 0);
  await choose('tool:url-shortener');
  await frame(5).locator('#url-shortener-input').fill('https://example.test/six');
  await shot('six');
  const balanced = await box(1);
  await resize('x', 50);
  await resize('x2', -45);
  assert.ok((await box(1)).width < balanced.width - 80);
  await grid.locator('[data-axis=x2]').press('Home');
  assert.ok(Math.abs((await box(1)).width - balanced.width) < 2);
  await page.click('#split-rotate');
  await checkGrid(2, 3, 6);
  await resize('y2', -40);
  await resize('y', 24);
  await grid.locator('[data-axis=x]').press('ArrowRight');
  const sixLayout = (await stored()).tabs[0];
  assert.equal(sixLayout.x, 55);
  assert.ok(sixLayout.cuts[0] > 35 && sixLayout.cuts[1] < 63);
  await shot('six-stacked');
  await pane(5).locator('.pane-zoom').click();
  assert.equal(await visiblePanes(), 1);
  await pane(5).locator('.pane-zoom').click();
  await checkGrid(2, 3, 6);
  await pane(5).locator('.pane-zoom').click();
  await count(1);
  await checkSingle();
  await page.keyboard.press('Escape');
  await checkSingle();
  assert.deepEqual((await stored()).tabs[0].slots, sixLayout.slots);
  await phase('cbt').click();
  assert.equal(await visiblePanes(), 2);
  await phase('sandbox').click();
  await checkSingle();
  await count(6);
  assert.deepEqual((await stored()).tabs[0], sixLayout);
  await checkDraft();
  assert.equal(await frame(5).locator('#url-shortener-input').inputValue(), 'https://example.test/six');
  console.log(engine, 'single pane fills the board, preserves hidden drafts and restores the six-pane layout OK');
  await count(2);
  await count(5);
  await checkGrid(2, 3, 5);
  assert.deepEqual((await stored()).tabs[0].cuts, fiveCuts);
  await count(6);
  await checkGrid(2, 3, 6);
  assert.deepEqual((await stored()).tabs[0].cuts, sixLayout.cuts);
  assert.equal(await frame(4).locator('#qr-data').inputValue(), '5번 입력');
  assert.equal(await frame(5).locator('#url-shortener-input').inputValue(), 'https://example.test/six');
  await checkDraft();
  await count(4);
  console.log(engine, '5–6 panes, both orientations, two independent dividers, zoom and hidden drafts OK');

  await phase('cbt').click();
  assert.equal(await visiblePanes(), 2);
  await page.fill('#source-search', 'cbt.example');
  assert.equal(await page.locator('#site-list button:visible').count(), 1);
  await page.locator('#site-list button:visible').click();
  await checkWindowCard(0);
  assert.deepEqual(remote, ['sandbox.example.test']);
  await embed(0);
  await frame(0).locator('#query').fill('cbt 환경');
  await page.fill('#source-search', '');
  await choose('tool:json');
  await frame(1).locator('#json-input').fill('{"phase": "qa"}');
  await grid.locator('[data-axis=x]').press('ArrowRight');
  await phase('sandbox').click();
  await checkDraft();
  assert.equal(await visiblePanes(), 4);
  await phase('sandbox').press('ArrowRight');
  assert.equal(await frame(0).locator('#query').inputValue(), 'cbt 환경');
  assert.equal(await frame(1).locator('#json-input').inputValue(), '{"phase": "qa"}');
  assert.equal(await visiblePanes(), 2);
  assert.deepEqual(remote, ['sandbox.example.test', 'cbt.example.test']);
  await page.click('#phase-edit');
  await page.click('#phase-copy');
  await nameTab('cbt 임시');
  await frame(0).locator('#query').waitFor();
  assert.deepEqual(remote, ['sandbox.example.test', 'cbt.example.test', 'cbt.example.test']);
  assert.equal(await frame(1).locator('#json-input').inputValue(), '');
  const copy = await stored();
  assert.equal(copy.tabs[3].x, 55);
  assert.deepEqual(copy.tabs[3].slots, copy.tabs[1].slots);
  assert.doesNotMatch(JSON.stringify(copy), /https?:|example\.test|draft|임시 작성 중/);
  await page.click('#phase-edit');
  await page.fill('#phase-name', 'sandbox');
  await page.click('#phase-save');
  assert.equal(await page.locator('#phase-dialog').isVisible(), true);
  page.once('dialog', d => d.accept());
  await page.click('#phase-delete');
  assert.deepEqual(await names(), defaults);
  assert.equal((await stored()).active, 2);
  assert.equal(await grid.locator('iframe').count(), 0);
  await count(3);
  await page.click('#phase-edit');
  await nameTab('운영 임시');
  await phase('cbt').click();
  assert.equal((await stored()).active, 1);
  remote.length = 0;
  await page.reload();
  await frame(0).locator('#query').waitFor();
  assert.deepEqual(remote, ['cbt.example.test']);
  assert.deepEqual(await names(), ['sandbox', 'cbt', '운영 임시']);
  assert.equal(await grid.locator('[data-axis=x]').getAttribute('aria-valuenow'), '55');
  await phase('운영 임시').click();
  assert.equal(await visiblePanes(), 3);
  await page.click('#phase-edit');
  await nameTab('운영');
  await phase('sandbox').click();
  await frame(0).locator('#query').waitFor();
  await frame(1).locator('#json-input').waitFor();
  await frame(2).locator('#temporary-note-input').waitFor();
  await frame(3).locator('#timer-minutes').waitFor();
  assert.equal(await visiblePanes(), 4);
  assert.deepEqual(remote, ['cbt.example.test', 'sandbox.example.test']);
  await shot('restored');
  await count(6);
  await checkGrid(2, 3, 6);
  assert.deepEqual((await stored()).tabs[0].cuts, sixLayout.cuts);
  await frame(4).locator('#qr-data').waitFor();
  await frame(5).locator('#url-shortener-input').waitFor();
  await count(4);
  console.log(engine, 'per-phase naming, creation, copy, deletion, keyboard switching and lazy restoration OK');

  const dragStart = remote.length;
  await frame(0).locator('#query').fill('끌기 전 입력');
  await frame(2).locator('#temporary-note-input').fill('끌기 전 메모');
  const move = async (from, to) => {
    await pane(from).locator('.pane-pick').dragTo(pane(to).locator('.pane-pick'));
  };
  await move(0, 2);
  assert.equal(await frame(2).locator('#query').inputValue(), '끌기 전 입력');
  assert.equal(await frame(0).locator('#temporary-note-input').inputValue(), '끌기 전 메모');
  await move(2, 0);
  assert.equal(remote.length, dragStart);
  await page.click('#phase-add');
  await nameTab('창 열기');
  await page.locator('[data-source="tool:qr"]').dragTo(pane(1).locator('.pane-empty'));
  await frame(1).locator('#qr-data').waitFor();
  await page.locator('#site-list button').filter({ hasText: '표시 제한' }).click();
  await checkWindowCard(0);
  assert.equal(remote.includes('deny.example.test'), false);
  await embed(0);
  await page.waitForFunction(() => !!document.querySelector('.split-board:not([hidden]) iframe[src^="https://deny."]'));
  assert.equal((await pane(0).locator('iframe').getAttribute('sandbox')).includes('allow-top-navigation'), false);
  assert.equal(await pane(0).locator('iframe').getAttribute('referrerpolicy'), 'no-referrer');
  async function openOther(button, hostname) {
    await page.evaluate(() => { window.allowPopup = true; });
    const opened = context.waitForEvent('page');
    await button.click();
    const popup = await checkPopup(opened, hostname, await button.evaluate(el => el.matches('.window-launch')));
    await page.evaluate(() => { window.allowPopup = false; });
    await popup.close();
    await page.bringToFront();
  }
  await openOther(pane(0).locator('.pane-window'), 'deny.example.test');
  await openOther(pane(0).locator('.pane-link'), 'deny.example.test');
  // Firefox gives blocked frames no document to query in Playwright.
  if (engine !== 'firefox') assert.equal(await frame(0).locator('#query').count(), 0);
  assert.equal(await frame(1).locator('#qr-data').isVisible(), true);
  await count(3);
  await page.locator('#site-list button').filter({ hasText: '이전 시스템' }).click();
  assert.equal(await pane(2).locator('iframe').count(), 0);
  assert.match(await pane(2).locator('.pane-message').textContent(), /팝업/);
  assert.equal(remote.includes('legacy.example.test'), false);
  await openOther(pane(2).locator('.pane-window'), 'legacy.example.test');
  page.once('dialog', d => d.dismiss());
  await pane(1).locator('.pane-clear').click();
  assert.equal(await frame(1).locator('#qr-data').isVisible(), true);
  page.once('dialog', d => d.accept());
  await pane(1).locator('.pane-clear').click();
  assert.equal(await pane(1).locator('iframe').count(), 0);
  console.log(engine, 'drag and swap, X-Frame-Options / CSP restrictions, isolated popup and tab fallback OK');

  await choose('tool:json');
  await frame(1).locator('#json-input').fill('저장하지 않을 입력');
  assert.equal(await pane(1).locator('.pane-mode').isVisible(), false);
  assert.equal(await pane(2).locator('.pane-mode').isVisible(), false);
  const beforeClose = remote.length;
  await pane(0).locator('.pane-mode').click();
  await checkWindowCard(0);
  assert.equal(await backIn(0).isDisabled(), true, 'blocked popups cannot navigate');
  assert.equal(context.pages().length, 1);
  assert.equal(remote.length, beforeClose);
  assert.equal(await pane(0).locator('.pane-mode').isEnabled(), true);
  assert.equal(await pane(0).locator('.pane-mode').getAttribute('aria-pressed'), 'true');
  assert.equal(await frame(1).locator('#json-input').inputValue(), '저장하지 않을 입력');
  await openOther(pane(0).locator('.window-card a'), 'deny.example.test');
  await openOther(pane(0).locator('.window-launch'), 'deny.example.test');
  const saved = await stored();
  assert.deepEqual(saved.windowOnly, [saved.tabs[saved.active].slots[0]]);
  assert.deepEqual(await modes(), [true, true, false, false]);
  assert.doesNotMatch(JSON.stringify(saved), /https?:|example\.test|저장하지 않을 입력|ROSSITOOLSSESSID/);
  await shot('window');
  for (const width of [850, 390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    const overflow = await pane(0).evaluate(node => ['.window-card', '.pane-bar'].some(selector => {
      const el = node.querySelector(selector);
      return el.scrollWidth - el.clientWidth > 1;
    }));
    assert.equal(overflow, false, 'window layout at ' + width);
    if (width === 390) await shot('window-mobile');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log(engine, 'return to window-only, blocked popup retry, separate tab and narrow screens OK');

  // Both logout and session expiry should lead back to the saved workspace.
  remote.length = 0;
  for (const action of ['logout', 'idle', 'cookies']) {
    if (action === 'logout') {
      await page.locator('.logout-form button').click();
    } else {
      if (action === 'idle') {
        // Age the local PHP fixture's own session, without changing the production timeout.
        const session = (await context.cookies(base)).find(cookie => cookie.name === 'ROSSITOOLSSESSID');
        const file = path.join(work, 'sessions', 'sess_' + session.value);
        const before = fs.readFileSync(file, 'utf8');
        const aged = before.replace(/last_activity\|i:\d+;/, 'last_activity|i:1;');
        assert.notEqual(aged, before);
        fs.writeFileSync(file, aged);
      } else {
        await context.clearCookies();
      }
      await page.reload();
    }
    await page.locator('#password').waitFor();
    assert.equal(page.url(), split);
    assert.deepEqual(await stored(), saved);
    assert.equal(await page.locator('#split-view, iframe').count(), 0);
    await page.fill('#password', password);
    await page.locator('.access-main button').click();
    await pane(0).locator('.window-launch').waitFor();
    assert.equal(page.url(), split);
    assert.equal(await phase('창 열기').getAttribute('aria-selected'), 'true');
    assert.equal(await visiblePanes(), 3);
    assert.equal(await frame(1).locator('#json-input').inputValue(), '');
    assert.deepEqual(await stored(), saved);
    assert.equal(await page.evaluate(() => window.attempts), 2);
    assert.deepEqual(remote, [], 'never embed window-only sites if popups are blocked after ' + action);
  }
  await phase('sandbox').click();
  await frame(0).locator('#query').waitFor();
  assert.equal(await visiblePanes(), 4);
  assert.deepEqual(remote, ['sandbox.example.test']);
  await phase('창 열기').click();
  await embed(0);
  await pane(0).locator('iframe').waitFor({ state: 'attached' });
  assert.deepEqual((await stored()).windowOnly, []);
  assert.deepEqual(await modes(), [true, true, true, false]);
  assert.equal(await pane(0).locator('.pane-mode').getAttribute('aria-pressed'), 'false');
  console.log(engine, 'logout, PHP idle timeout and cookie loss restore saved tabs and link modes after login OK');

  // If just the link registry fails to load, both pages must leave valid disk data alone.
  const snapshot = () => page.evaluate(keys => keys.map(key => localStorage.getItem(key)), [linkKey, layoutKey]);
  const previous = await snapshot();
  const interrupted = await context.newPage();
  await interrupted.addInitScript(key => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (name) {
      if (name === key) throw new DOMException('temporarily unavailable', 'SecurityError');
      return read.call(this, name);
    };
  }, linkKey);
  await interrupted.goto(base);
  assert.match(await interrupted.textContent('#work-link-summary'), /읽을 수 없습니다/);
  await interrupted.goto(split);
  await interrupted.click('button[data-count="4"]');
  assert.match(await interrupted.textContent('#save-status'), /자동 저장을 멈췄습니다/);
  assert.deepEqual(await snapshot(), previous);
  await interrupted.close();
  await page.bringToFront();
  console.log(engine, 'a temporary link-store read error cannot erase registered sites or saved panes OK');

  await page.click('#phase-add');
  await nameTab('도구 확인');
  await count(4);
  let resume;
  const hold = new Promise(resolve => { resume = resolve; });
  await page.route('**/static/qr.js*', async route => {
    await hold;
    await route.continue();
  }, { times: 1 });
  for (const tool of ['qr', 'url-shortener', 'test-data', 'sms']) await choose('tool:' + tool);
  await frame(0).locator('#qr-data').waitFor({ state: 'attached' });
  const qrFrame = pane(0).locator('iframe');
  assert.equal(await qrFrame.isVisible(), false);
  assert.equal(await qrFrame.evaluate(node => node.inert), true);
  resume();
  await qrFrame.waitFor({ state: 'visible' });
  await frame(0).locator('#qr-data').fill('https://example.test/');
  await frame(0).locator('#qr-form button[type=submit]').click();
  await frame(0).locator('#qr-preview svg').waitFor();
  await frame(1).locator('#url-shortener-input').fill('https://example.test/split-test');
  await frame(1).locator('#url-shortener-submit').click();
  await frame(1).locator('#url-shortener-output').waitFor();
  await frame(2).locator('[data-tab=message]').click();
  await frame(2).locator('#message-output').fill('한글 확인');
  // The fixture has no SMS settings. Never save credentials or send messages.
  await frame(3).locator('.sms-config').waitFor();
  await shot('tools');
  for (const [width, height] of [[1440,900],[1024,768],[850,720],[768,900],[390,844],[320,568],[640,360]]) {
    await page.setViewportSize({ width, height });
    const layout = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth,
      bars: [...document.querySelectorAll('.split-board:not([hidden]) .pane-bar,.split-toolbar,.split-header')]
        .map(bar => bar.scrollWidth - bar.clientWidth),
      bodies: [...document.querySelectorAll('.split-board:not([hidden]) iframe')].map(frame => {
        const html = frame.contentDocument.documentElement;
        return [frame.title, html.scrollWidth - html.clientWidth];
      }),
    }));
    assert.ok(layout.page <= width && Math.max(...layout.bars) < 3, JSON.stringify({ width, layout }));
    assert.ok(layout.bodies.every(([, diff]) => diff <= 3), JSON.stringify({ width, layout }));
    if (width === 390 || width === 850) await shot('tools-' + width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '4번 화면으로 이동' }).click();
  assert.ok((await box(3)).y + (await box(3)).height <= 844);
  await page.getByRole('button', { name: '1번 화면으로 이동' }).click();
  await pane(1).locator('.pane-pick').click();
  assert.ok(await page.locator('#split-sources').isVisible());
  page.once('dialog', d => d.accept());
  await choose('tool:temporary-note');
  assert.equal(await page.locator('#split-sources').isVisible(), false);
  await frame(1).locator('#temporary-note-input').fill('세로 화면');
  await pane(1).locator('.pane-zoom').click();
  assert.equal(await visiblePanes(), 1);
  await pane(1).locator('.pane-zoom').click();
  assert.equal(await visiblePanes(), 4);
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log(engine, 'all seven tools, compact layouts and narrow sidebar interaction OK');

  // Modifying a registered site in another tab must update names and remove stale panes.
  const dashboard = await context.newPage();
  await dashboard.goto(base);
  await phase('sandbox').click();
  await frame(0).locator('#query').fill('이름 변경 전');
  const visits = remote.length;
  await dashboard.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key));
    data.filters = [{ id: 'dev', name: 'sandbox팀' }, { id: 'qa', name: 'cbt팀' }];
    Object.assign(data.links[0], { name: 'sandbox <em>서버</em>', filterId: 'dev' });
    Object.assign(data.links[1], { favorite: true, filterId: 'qa' });
    localStorage.setItem(key, JSON.stringify(data));
  }, linkKey);
  await pane(0).getByText('sandbox <em>서버</em>').waitFor();
  assert.equal(await pane(0).locator('em').count(), 0);
  assert.equal(await frame(0).locator('#query').inputValue(), '이름 변경 전');
  assert.equal(remote.length, visits);
  assert.match(await page.locator('#site-list button').first().textContent(), /★ cbt/);
  await page.selectOption('#source-filter', 'dev');
  assert.equal(await page.locator('#site-list button:visible').count(), 1);
  await phase('cbt').click();
  await frame(0).locator('#query').waitFor();
  await page.selectOption('#source-filter', 'qa');
  await phase('sandbox').click();
  assert.equal(await page.inputValue('#source-filter'), 'dev');
  await dashboard.reload();
  const editAdmin = dashboard.locator('.work-link-card').filter({ hasText: 'sandbox.example.test' }).locator('.work-link-edit');
  await editAdmin.click();
  assert.equal(await dashboard.isChecked('#work-link-inline'), true);
  await dashboard.fill('#work-link-url', 'https://sandbox.example.test/changed');
  assert.equal(await dashboard.isChecked('#work-link-inline'), false);
  await dashboard.click('.link-save');
  await checkWindowCard(0);
  assert.equal(await pane(0).locator('.window-card a').getAttribute('href'), 'https://sandbox.example.test/changed');
  assert.deepEqual(remote.slice(visits), ['cbt.example.test']);
  await page.reload();
  await checkWindowCard(0);
  assert.deepEqual(remote.slice(visits), ['cbt.example.test']);
  await editAdmin.click();
  await dashboard.check('#work-link-inline');
  await dashboard.click('.link-save');
  await frame(0).locator('#query').waitFor();
  assert.deepEqual(remote.slice(visits), ['cbt.example.test', 'sandbox.example.test']);
  await editAdmin.click();
  await pane(0).locator('.pane-mode').click();
  await checkWindowCard(0);
  await dashboard.click('.link-save');
  assert.match(await dashboard.textContent('#work-link-error'), /다른 창/);
  await dashboard.click('.link-cancel');
  assert.equal((await modes())[0], false);
  await embed(0);
  await frame(0).locator('#query').waitFor();
  await editAdmin.click();
  assert.equal(await dashboard.isChecked('#work-link-inline'), true);
  await dashboard.uncheck('#work-link-inline');
  await dashboard.click('.link-save');
  await checkWindowCard(0);
  assert.equal((await modes())[0], false);
  console.log(engine, 'dashboard and workspace sync explicit per-site choices, reject stale edits and reset on URL change OK');
  await dashboard.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key));
    data.links.shift();
    data.filters.shift();
    localStorage.setItem(key, JSON.stringify(data));
  }, linkKey);
  await pane(0).locator('.pane-empty').waitFor();
  assert.equal((await stored()).tabs[0].slots[0], null);
  assert.equal(await page.inputValue('#source-filter'), '');
  await dashboard.close();
  await page.bringToFront();
  console.log(engine, 'link editing, removal, escaping, pinned order and per-phase filters OK');

  const other = await context.newPage();
  await other.goto(split);
  await other.click('button[data-count="3"]');
  await page.bringToFront();
  const otherLayout = await stored();
  await phase('sandbox').press('Shift+ArrowRight');
  assert.deepEqual(await stored(), otherLayout);
  assert.equal(await page.isVisible('#save-this-window'), true);
  await phase('sandbox').press('Shift+ArrowLeft');
  await count(2);
  assert.equal((await stored()).tabs[0].count, 3);
  assert.equal(await page.locator('#save-this-window').isVisible(), true);
  page.once('dialog', d => d.accept());
  await page.click('#save-this-window');
  assert.equal((await stored()).tabs[0].count, 2);
  assert.equal(await page.locator('#save-this-window').isVisible(), false);
  await other.close();
  console.log(engine, 'stale browser window cannot overwrite newer settings without confirmation OK');

  await page.evaluate(([linkKey, layoutKey]) => {
    localStorage.removeItem(linkKey);
    localStorage.setItem('rossi-tools-work-links-v1', JSON.stringify([
      { id: 'old', name: '이전 목록', url: 'https://sandbox.example.test/' },
      { id: 'unsafe', name: '거부', url: 'javascript:void(0)' },
      { id: 'image', name: '그림', url: 'data:text/plain,ignore' },
      { id: 'credentials', name: '인증 정보', url: 'https://name:example@sandbox.example.test/' },
    ]));
    localStorage.setItem(layoutKey, JSON.stringify({ active: -28, tabs: [{
      name: '검사', count: 200, slots: [
        'https://outside.example.test/', 'link:missing',
        { type: 'url', url: 'javascript:void(0)', openInSplit: true },
        { type: 'url', url: 'https://user:pass@sandbox.example.test/', openInSplit: true },
      ], x: 1, y: 999, cuts: [70, 30], layouts: { 6: { cuts: [39, 41] } },
    }] }));
  }, [linkKey, layoutKey]);
  await page.goto(base);
  await page.locator('.topbar .split-link').click();
  await page.locator('.split-pane.selected').waitFor();
  assert.equal(await visiblePanes(), 2);
  assert.equal(await page.locator('#site-list button').count(), 1);
  assert.equal(await grid.locator('iframe').count(), 0);
  assert.equal((await stored()).tabs[0].x, 20);
  assert.deepEqual((await stored()).tabs[0].cuts, [33.33, 66.67]);
  assert.deepEqual((await stored()).tabs[0].layouts[6].cuts, [33.33, 66.67]);
  assert.deepEqual((await stored()).tabs[0].slots, Array(6).fill(null));
  assert.deepEqual(await names(), ['검사']);
  await shot('empty');
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + '/tools/qr/');
  const newPage = context.waitForEvent('page');
  await page.locator('.topbar .split-link').click();
  const workspace = await newPage;
  await workspace.frameLocator('.split-pane:first-of-type iframe').locator('#qr-data').waitFor();
  assert.equal(workspace.url(), split);
  await workspace.close();
  await page.evaluate(key => localStorage.setItem(key, '{'), layoutKey);
  await page.goto(split + '#link=https://outside.example.test');
  await page.locator('.split-pane.selected').waitFor();
  assert.equal(await grid.locator('iframe').count(), 0);
  assert.deepEqual(await names(), defaults);
  await page.evaluate(([links, layout]) => {
    localStorage.removeItem(layout);
    localStorage.setItem(links, JSON.stringify({
      filters: [{ id: 'one', name: 'SANDBOX' }, { id: 'two', name: 'cbt' }, { id: 'three', name: '운영' }],
      links: [],
    }));
  }, [linkKey, layoutKey]);
  await page.reload();
  assert.deepEqual(await names(), defaults);
  assert.deepEqual((await stored()).tabs.map(tab => tab.filterId), ['one', 'two', 'three']);
  const fresh = await stored();
  const previousName = '\uB9AC\uAE00';
  const restore = async (tabs, active, showSources = false) => {
    await page.evaluate(([key, layout]) => localStorage.setItem(key, JSON.stringify(layout)),
      [layoutKey, { active, tabs, showSources }]);
    await page.reload();
  };
  // An existing workspace can have removed earlier tabs and kept hidden panes.
  const oldTab = { ...fresh.tabs[2], name: previousName, count: 1,
    slots: ['tool:json', null, null, null, null, { type: 'url', url: initialUrl, openInSplit: true }],
    layouts: { 6: { stacked: true, x: 57, y: 41, cuts: [32, 69] } } };
  const custom = { ...fresh.tabs[0], name: '주문 확인' };
  const registryBeforeRename = await registry();
  remote.length = 0;
  await restore([custom, oldTab], 1);
  await frame(0).locator('#json-input').waitFor();
  assert.deepEqual(await names(), [custom.name, '운영']);
  assert.equal(await phase('운영').getAttribute('aria-selected'), 'true');
  assert.equal(await page.title(), '운영 · 화면 분할 · ROSSI TOOLS');
  assert.equal(await page.inputValue('#source-filter'), 'three');
  const migrated = await stored();
  assert.equal(migrated.active, 1);
  assert.equal(migrated.showSources, false);
  assert.deepEqual(migrated.tabs, [custom, { ...oldTab, name: '운영' }]);
  await page.reload();
  assert.deepEqual(await stored(), migrated);
  assert.deepEqual(remote, []);
  assert.equal(await registry(), registryBeforeRename);

  await page.setViewportSize({ width: 320, height: 568 });
  await page.click('#phase-edit');
  assert.equal(await page.inputValue('#phase-position'), '1');
  await page.selectOption('#phase-position', '0');
  await page.click('#phase-cancel');
  assert.deepEqual(await stored(), migrated);
  await page.click('#phase-edit');
  await page.selectOption('#phase-position', '0');
  assert.ok(await page.locator('#phase-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await shot('tab-position-mobile');
  await nameTab('운영 확인');
  await page.reload();
  assert.deepEqual(await names(), ['운영 확인', custom.name]);
  assert.deepEqual(await stored(), { ...migrated, active: 0,
    tabs: [{ ...migrated.tabs[1], name: '운영 확인' }, migrated.tabs[0]] });
  assert.equal(await page.inputValue('#source-filter'), 'three');
  await page.click('#phase-add');
  assert.equal(await page.inputValue('#phase-position'), '2');
  await page.selectOption('#phase-position', '1');
  await nameTab('신규');
  await page.click('#phase-edit');
  await page.click('#phase-copy');
  assert.equal(await page.inputValue('#phase-position'), '3');
  await page.selectOption('#phase-position', '0');
  await nameTab('첫 탭');
  await phase('첫 탭').dragTo(phase('신규'));
  assert.deepEqual(await names(), ['운영 확인', '신규', '첫 탭', custom.name]);
  assert.equal((await stored()).active, 2);
  await page.reload();
  assert.equal(await phase('첫 탭').getAttribute('aria-selected'), 'true');
  assert.deepEqual(remote, []);
  await restore([custom], 0);
  await page.click('#phase-edit');
  assert.equal(await page.isVisible('#phase-position'), false);
  await page.click('#phase-cancel');
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log(engine, 'tab insertion, copy, cancel and mobile order persist with filters and hidden layouts OK');

  // A user-created name must keep its workspace. A later manual rename wins.
  await restore([oldTab, { ...custom, name: '운영' }, { ...custom, name: '운영 2' }], 0);
  assert.deepEqual(await names(), ['운영 3', '운영', '운영 2']);
  assert.deepEqual((await stored()).tabs[0], { ...oldTab, name: '운영 3' });
  await page.click('#phase-edit');
  await nameTab(previousName);
  await page.reload();
  assert.deepEqual(await names(), [previousName, '운영', '운영 2']);
  await restore(fresh.tabs, fresh.active, fresh.showSources);
  assert.deepEqual(await names(), defaults);
  console.log(engine, 'production tab migration preserves saved panes, filters, deletions and custom names OK');
  await phase('cbt').click();
  await page.selectOption('#source-filter', '');
  await page.click('#phase-edit');
  page.once('dialog', d => d.accept());
  await page.click('#phase-delete');
  await page.reload();
  assert.deepEqual(await names(), ['sandbox', '운영']);
  assert.equal(await page.inputValue('#source-filter'), 'three');
  console.log(engine, 'phase defaults, matching filters, saved names and deletions OK');

  // A blocked launch must still save this pane, independently of other
  // panes, cloned tabs and dashboard updates.
  remote.length = 0;
  const linksBefore = await registry();
  await page.setViewportSize({ width: 320, height: 568 });
  await count(1);
  await checkSingle();
  await pane(0).locator('.pane-empty').click();
  await address.fill(initialUrl);
  assert.ok(await page.locator('#split-sources').evaluate(el => el.scrollWidth <= el.clientWidth));
  await shot('direct-mobile');
  await directOpen.click();
  assert.equal(await address.isVisible(), false);
  await checkWindowCard(0);
  assert.match(await pane(0).locator('.pane-message').textContent(), /팝업/);
  await checkSingle();
  await shot('one-mobile');
  const singleUrl = await stored();
  await page.reload();
  await checkWindowCard(0);
  await checkSingle();
  assert.deepEqual(await stored(), singleUrl);
  assert.equal(await page.evaluate(() => window.attempts), 1, 'restore the single window-only URL once');
  await page.setViewportSize({ width: 640, height: 360 });
  await checkSingle();
  await page.setViewportSize({ width: 1440, height: 900 });
  await count(2);
  await pane(1).locator('.pane-empty').click();
  await address.fill(initialUrl);
  await directOpen.click();
  await page.click('#phase-edit');
  await page.click('#phase-copy');
  await nameTab('새 빌드');
  await pane(0).locator('.pane-pick').click();
  await address.fill(nextUrl);
  page.once('dialog', d => d.accept());
  await directOpen.click();
  await page.evaluate(key => window.dispatchEvent(new StorageEvent('storage', { key })), linkKey);
  const directLayout = await stored();
  assert.deepEqual(directLayout.tabs[1].slots.slice(0, 2).map(s => s.url), [initialUrl, initialUrl]);
  assert.deepEqual(directLayout.tabs[2].slots.slice(0, 2).map(s => s.url), [nextUrl, initialUrl]);
  assert.equal(await registry(), linksBefore);
  await page.locator('.logout-form button').click();
  await page.fill('#password', password);
  await page.locator('.access-main button').click();
  await checkWindowCard(0);
  assert.equal(await pane(0).locator('.pane-link').getAttribute('href'), nextUrl);
  assert.equal(await pane(1).locator('.pane-link').getAttribute('href'), initialUrl);
  assert.deepEqual(await stored(), directLayout);
  assert.deepEqual(remote, [], 'no iframe fallback for direct URLs');
  page.once('dialog', d => d.accept());
  await pane(0).locator('.pane-clear').click();
  assert.equal((await stored()).tabs[2].slots[0], null);
  assert.doesNotMatch(JSON.stringify(await stored()), /build\/124/);
  console.log(engine, 'direct URLs in separate panes and copied phases, narrow UI, login recovery and removal OK');

  // Upgrade a four-slot layout in place, retaining its assignments and ratios.
  const legacy = { name: '이전 배치', count: 4, x: 56, y: 44,
    slots: ['tool:json', 'tool:temporary-note', 'tool:timer', 'tool:qr'] };
  await page.evaluate(([key, tab]) => localStorage.setItem(key, JSON.stringify({
    active: 0, tabs: [tab, { name: '다른 탭', count: 2, slots: [] }],
  })), [layoutKey, legacy]);
  await page.reload();
  await checkGrid(2, 2, 4);
  const upgraded = (await stored()).tabs[0];
  assert.deepEqual(upgraded.slots, [...legacy.slots, null, null]);
  assert.equal(upgraded.x, legacy.x);
  assert.equal(upgraded.y, legacy.y);
  await count(5);
  await address.fill(initialUrl);
  await directOpen.click();
  await checkWindowCard(4);
  await grid.locator('[data-axis=x2]').press('ArrowLeft');
  const five = (await stored()).tabs[0];
  await count(6);
  await address.fill(nextUrl);
  await directOpen.click();
  await checkWindowCard(5);
  await page.click('#split-rotate');
  await grid.locator('[data-axis=y2]').press('ArrowUp');
  await grid.locator('[data-axis=y]').press('ArrowDown');
  await page.click('#toggle-sources');
  const savedSix = await stored();
  assert.equal(savedSix.showSources, false);
  assert.deepEqual(savedSix.tabs[0].slots.slice(4).map(s => s.url), [initialUrl, nextUrl]);
  await page.setViewportSize({ width: 1366, height: 680 });
  await page.locator('.logout-form button').click();
  await page.fill('#password', password);
  await page.locator('.access-main button').click();
  await checkWindowCard(5);
  await checkGrid(2, 3, 6);
  assert.deepEqual(await stored(), savedSix);
  const popupHeight = await page.evaluate(() => Number(/height=(\d+)/.exec(window.lastPopupFeatures)[1]));
  const rowPitch = (await box(4)).y - (await box(2)).y;
  assert.ok(popupHeight >= 100 && popupHeight + 42 <= rowPitch, 'allow room for popup chrome between rows');
  assert.equal(await page.locator('#split-sources').isVisible(), false);
  await count(5);
  await page.reload();
  await checkGrid(3, 2, 5);
  assert.deepEqual((await stored()).tabs[0].cuts, five.cuts);
  assert.equal(await page.evaluate(() => window.attempts), 1);
  await count(2);
  await page.reload();
  assert.equal(await page.evaluate(() => window.attempts), 0);
  await count(1);
  const savedOne = await stored();
  assert.equal(savedOne.tabs[0].count, 1);
  assert.deepEqual(savedOne.tabs[0].slots, savedSix.tabs[0].slots);
  await page.locator('.logout-form button').click();
  await page.fill('#password', password);
  await page.locator('.access-main button').click();
  await frame(0).locator('#json-input').waitFor();
  await checkSingle();
  assert.deepEqual(await stored(), savedOne);
  assert.equal(await grid.locator('iframe').count(), 1);
  assert.equal(await page.evaluate(() => window.attempts), 0, 'only the visible tool should start after login');
  await page.click('#phase-edit');
  await page.click('#phase-copy');
  await nameTab('한 화면');
  await page.reload();
  await checkSingle();
  assert.deepEqual((await stored()).tabs[2].slots, savedOne.tabs[0].slots);
  assert.equal(await page.evaluate(() => window.attempts), 0);
  await phase(legacy.name).click();
  await checkSingle();
  await count(6);
  await checkGrid(2, 3, 6);
  assert.equal((await stored()).tabs[2].count, 1, 'the copied tab should keep its own pane count');
  assert.deepEqual((await stored()).tabs[0].layouts[4], savedSix.tabs[0].layouts[4]);
  assert.deepEqual((await stored()).tabs[0].cuts, savedSix.tabs[0].cuts);
  assert.equal(await pane(4).locator('.pane-link').getAttribute('href'), initialUrl);
  assert.equal(await pane(5).locator('.pane-link').getAttribute('href'), nextUrl);
  assert.deepEqual(remote, []);
  assert.equal(await registry(), linksBefore);
  console.log(engine, 'legacy upgrade, 1/5/6 settings across copies, reload and login, hidden URLs stay idle OK');

  await page.click('#toggle-sources');
  await page.click('#split-rotate');
  await page.click('#split-even');
  for (const width of [1024, 951, 841, 768, 681, 680, 511, 510, 451, 390, 320]) {
    await page.setViewportSize({ width, height: width > 680 ? 768 : 568 });
    if (width > 680) await checkGrid(3, 2, 6);
    else {
      assert.equal(await page.locator('.pane-jumps button:visible').count(), 6);
      await page.getByRole('button', { name: '6번 화면으로 이동' }).click();
      const last = await box(5);
      assert.ok(last.y >= 0 && last.y + last.height <= 569);
    }
    const overflow = await page.locator('.split-toolbar, .split-footer, .split-board:visible .pane-bar')
      .evaluateAll(nodes => nodes.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, [], 'controls at width ' + width);
    if (width === 841 || width === 320) await shot('six-' + width);
  }
  await pane(5).locator('.pane-pick').click();
  await page.click('#close-sources');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('#split-sources').waitFor();
  assert.equal((await stored()).showSources, true);
  console.log(engine, 'six-pane controls and mobile jumps, desktop list preference OK');

  // Moving the live sixth pane to slot four and reducing the grid to five
  // must not bring back the named popup at its old screen coordinates.
  const launchAt = i => pane(i).locator('.window-launch');
  const openAt = async i => {
    await page.evaluate(() => { window.allowPopup = true; });
    const opened = context.waitForEvent('page');
    await launchAt(i).click();
    const popup = await checkPopup(opened, 'cbt.example.test');
    await page.evaluate(() => { window.allowPopup = false; });
    return popup;
  };
  const requestedPosition = () => page.evaluate(() => {
    const fields = new URLSearchParams(window.lastPopupFeatures.split(',').join('&'));
    return { left: Number(fields.get('left')), top: Number(fields.get('top')) };
  });
  remote.length = 0;
  const originalWindow = await openAt(5);
  await originalWindow.locator('#query').fill('6번에서 작업 중');
  await originalWindow.evaluate(() => history.pushState(null, '', '/detail/6'));
  await page.bringToFront();
  const startPosition = await requestedPosition();
  const startBox = await box(5);
  const attempts = await page.evaluate(() => window.attempts);
  await move(5, 3);
  assert.equal(await launchAt(3).textContent(), '이 칸에 창 열기');
  await move(3, 5);
  assert.equal(await launchAt(5).textContent(), '열린 창 보기');
  await move(5, 3);
  await count(5);
  await pane(3).locator('.pane-zoom').click();
  assert.equal(await launchAt(3).textContent(), '이 칸에 창 열기');
  await returnToSplit();
  await pane(3).locator('.pane-zoom').click();
  await returnToSplit();
  assert.equal(await page.evaluate(() => window.attempts), attempts, 'do not raise a misplaced popup');
  assert.equal(await launchAt(3).textContent(), '이 칸에 창 열기');
  assert.equal((await stored()).tabs[0].slots[3].url, nextUrl);
  const endBox = await box(3);
  assert.ok(endBox.x < startBox.x);
  await launchAt(3).click(); // Simulate popup blocking, then retry.
  assert.match(await pane(3).locator('.pane-message').textContent(), /팝업/);
  assert.equal(await originalWindow.locator('#query').inputValue(), '6번에서 작업 중');
  assert.deepEqual(remote, ['cbt.example.test']);
  await count(6);
  await move(3, 5);
  assert.equal(await launchAt(5).textContent(), '열린 창 보기');
  await move(5, 3);
  await count(5);
  const placedWindow = await openAt(3);
  const endPosition = await requestedPosition();
  assert.ok(Math.abs(endPosition.left - startPosition.left - (endBox.x - startBox.x)) <= 1);
  assert.ok(Math.abs(endPosition.top - startPosition.top - (endBox.y - startBox.y)) <= 1);
  assert.equal(placedWindow.url(), nextUrl);
  assert.equal(new URL(originalWindow.url()).pathname, '/detail/6');
  assert.equal(await originalWindow.locator('#query').inputValue(), '6번에서 작업 중');
  await placedWindow.locator('#query').fill('4번에서 작업 중');
  await page.bringToFront();
  await resize('x2', -40);
  assert.equal(await launchAt(3).textContent(), '이 칸에 창 열기');
  // Slot 4 was opened with the custom five-pane ratio saved above.
  await grid.locator('[data-axis=x2]').press('Home');
  assert.equal(await launchAt(3).textContent(), '이 칸에 창 열기');
  await grid.locator('[data-axis=x2]').press('ArrowLeft');
  assert.deepEqual(await box(3), endBox);
  assert.equal(await launchAt(3).textContent(), '열린 창 보기');
  await page.evaluate(() => { window.allowPopup = true; });
  await launchAt(3).click();
  await page.bringToFront();
  assert.equal(await launchAt(3).textContent(), '열린 창 보기');
  assert.equal(await placedWindow.locator('#query').inputValue(), '4번에서 작업 중');
  assert.deepEqual(remote, ['cbt.example.test', 'cbt.example.test']);
  await originalWindow.close();
  await placedWindow.close();
  console.log(engine, 'popup placement after 6→4 swap and five-pane layout, blocked retry and reuse OK');

  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } });
  });
  await page.reload();
  await count(4);
  assert.match(await page.textContent('#save-status'), /저장 공간/);
  assert.equal(await visiblePanes(), 4);
  await choose('tool:json');
  await frame(0).locator('#json-input').fill('메모리에서만');
  await page.locator('.logout-form button').click();
  await page.waitForSelector('#password');
  console.log(engine, 'legacy links, shortcuts, invalid storage, URL filtering, memory fallback and logout OK');
  assert.deepEqual(errors, []);
}
run().catch(async error => {
  console.error(error);
  process.exitCode = 1;
  await shot('failure').catch(() => {});
}).finally(async () => {
  if (browser) await browser.close();
  if (server) server.kill();
  fs.rmSync(work, { recursive: true, force: true });
});
