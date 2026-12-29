// Run an isolated copy of the real PHP login, header and timer on loopback.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const playwright = require('playwright');

const engine = process.env.TIMER_BROWSER || 'chromium';
const stateKey = 'rossi-tools-timer-state-v1';
const soundKey = 'rossi-tools-timer-sound-v1';
const repo = path.resolve(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'rossi-timer-'));
const docroot = path.join(work, 'public');
const password = randomBytes(20).toString('hex');
let server;
let browser;

function serve() {
  for (const file of ['index.php', 'app/attempts.php', 'app/auth.php', 'app/private-dir.php', 'app/tools.php',
    'static/work-link-store.js', 'static/work-links.js', 'tools/timer.php', 'static/timer.css', 'static/timer.js']) {
    const dest = path.join(docroot, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(repo, file), dest);
  }
  const hash = execFileSync(process.env.PHP_BIN || 'php',
    ['-r', 'echo password_hash(stream_get_contents(STDIN), PASSWORD_BCRYPT, ["cost" => 4]);'],
    {input: password, encoding: 'utf8'});
  fs.writeFileSync(path.join(work, 'security.php'),
    "<?php return ['password_hash' => '" + hash + "'];", {mode: 0o600});
  fs.writeFileSync(path.join(work, 'router.php'), `<?php
    if ($_SERVER['REQUEST_URI'] !== '/tools/timer/') return false;
    $_GET['tool'] = 'timer';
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

async function run() {
  const base = await serve();
  browser = await playwright[engine].launch(engine === 'chromium'
    ? { executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome' } : {});
  const context = await browser.newContext({ locale: 'ko-KR', timezoneId: 'Asia/Seoul', reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) errors.push(message.text());
  });
  await page.goto(base);
  await page.fill('#password', password);
  await page.locator('.access-main button').click();
  await page.waitForSelector('.shell');
  const timerUrl = base + '/tools/timer/';
  await page.goto(timerUrl);
  await page.waitForSelector('[data-timer-tool]');
  const field = id => page.locator('#timer-' + id);
  const read = () => field('remaining').textContent();
  const phase = () => page.locator('[data-timer-tool]').getAttribute('data-phase');
  const click = id => field(id).click();
  const adjust = n => page.locator('[data-timer-adjust="' + n + '"]');
  const press = key => page.keyboard.press(key);
  const values = () => page.locator('.timer-duration input').evaluateAll(list => list.map(el => Number(el.value)));
  const stored = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), stateKey);
  const set = async (h, m, s) => {
    await page.evaluate(parts => {
      const inputs = document.querySelectorAll('.timer-duration input');
      inputs.forEach((field, i) => { field.value = parts[i]; });
      inputs[2].dispatchEvent(new Event('input'));
      inputs[2].dispatchEvent(new Event('change'));
    }, [h, m, s]);
  };
  const locked = async flag => {
    assert.equal(await page.locator('.timer-duration input:disabled').count(), flag ? 3 : 0);
    if (flag) assert.equal(await page.locator('[data-timer-adjust]:disabled').count(), 4);
    assert.equal(await field('pause').isVisible(), flag);
    assert.equal(await field('start').isVisible(), !flag);
  };

  // Measure the actual first viewport, including navigation and the active link.
  for (const [width, height] of [[320, 568], [360, 640], [390, 844], [568, 320], [640, 360], [768, 1024], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    const layout = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      bottom: document.querySelector('.timer-actions').getBoundingClientRect().bottom,
      navOverflow: document.querySelector('nav').scrollWidth - document.querySelector('nav').clientWidth,
      targets: Array.from(document.querySelectorAll('.timer-controls button:not([hidden]), .timer-duration label'),
        node => node.getBoundingClientRect().height),
    }));
    assert.ok(layout.width <= width && layout.bottom <= height && layout.navOverflow <= 1,
      JSON.stringify({ width, height, layout }));
    assert.ok(layout.targets.every(h => h >= 44));
  }
  console.log(engine, 'first viewport and touch targets OK');

  assert.equal(await read(), '00:05:00');
  for (const [offset, expected] of [[300, 10], [300, 15], [-300, 10], [-60, 9], [60, 10]]) {
    await adjust(offset).click();
    assert.deepEqual(await values(), [0, expected, 0]);
  }
  await set(0, 59, 30);
  await adjust(60).click();
  assert.equal(await read(), '01:00:30');
  assert.match(await field('status').textContent(), /1시간 0분 30초/);
  await adjust(-60).click();
  assert.deepEqual(await values(), [0, 59, 30]);
  await set(0, 0, 30);
  await adjust(-60).click();
  assert.equal(await read(), '00:00:00');
  for (const delta of [-60, -300]) assert.ok(await adjust(delta).isDisabled());
  await click('start');
  assert.match(await field('status').textContent(), /1초 이상의 시간/);
  assert.equal(await phase(), 'ready');
  await set(99, 59, 58);
  await adjust(60).click();
  assert.equal(await read(), '99:59:59');
  for (const delta of [60, 300]) assert.ok(await adjust(delta).isDisabled());
  await set('', '-2', '90.5');
  assert.equal(await read(), '00:01:30');
  await set('99999', 'invalid', '');
  assert.equal(await read(), '99:59:59');
  await click('reset');
  assert.equal(await read(), '00:00:00');
  console.log(engine, 'preview, boundaries and clear OK');

  await page.clock.install({ time: new Date('2026-12-22T23:59:50+09:00') });
  await page.clock.pauseAt(new Date('2026-12-22T23:59:55+09:00'));
  await click('minutes');
  await page.keyboard.type('12');
  await press('Tab');
  await page.keyboard.type('34');
  assert.equal(await read(), '00:12:34');
  await press('Enter');
  assert.equal(await phase(), 'running');
  assert.match(await field('target').textContent(), /12월 23일 00:12:29/);
  await locked(true);
  await page.clock.runFor(2450);
  assert.equal(await read(), '00:12:32');
  await press('Space');
  assert.equal(await phase(), 'paused');
  await locked(true);
  assert.deepEqual(await stored(), { running: false, remainingMs: 751550, endsAt: null });
  await page.clock.runFor(5000);
  await page.reload();
  await locked(true);
  assert.equal(await read(), '00:12:32');
  assert.deepEqual(await values(), [0, 12, 34]);
  await press('Space');
  await page.clock.runFor(550);
  assert.equal(await read(), '00:12:31');
  await page.reload();
  await locked(true);
  assert.equal(await phase(), 'running');
  assert.equal(await read(), '00:12:31');
  await click('reset');
  assert.equal(await read(), '00:12:34');
  await locked(false);
  await adjust(60).click();
  await press('Space');
  assert.equal(await phase(), 'running');
  assert.equal(await read(), '00:13:34');
  await click('reset');
  console.log(engine, 'keyboard, pause accuracy, resume, reload and reset OK');

  // Count scheduled signals without delivering desktop notifications or playing audio.
  await context.addInitScript(() => {
    window.testSignals = { beeps: 0, notifications: 0, fail: false };
    Object.defineProperty(window, 'Notification', { value: class {
      static permission = 'default';
      static async requestPermission() { this.permission = 'granted'; }
      constructor() {
        if (window.testSignals.fail) throw new TypeError('Unsupported notification');
        window.testSignals.notifications++;
      }
    } });
    Object.defineProperty(window, 'AudioContext', { value: class {
      currentTime = 0;
      createOscillator() {
        return { frequency: {}, connect: gain => gain, start: () => window.testSignals.beeps++, stop() {} };
      }
      createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    } });
  });
  await page.reload();
  await click('notification');
  await set(0, 0, 10);
  await click('start');
  await page.clock.fastForward(5000);
  assert.equal(await read(), '00:00:05');
  assert.equal(Number(await field('progress').getAttribute('stroke-dashoffset')), 50);
  await page.clock.fastForward(6000);
  await page.waitForSelector('[data-phase="complete"]');
  await locked(false);
  assert.equal(await read(), '00:00:00');
  assert.deepEqual(await page.evaluate(() => window.testSignals), { beeps: 3, notifications: 1, fail: false });
  await click('sound');
  await click('start');
  assert.equal(await read(), '00:00:10');
  await page.evaluate(() => { window.testSignals.fail = true; });
  await page.clock.fastForward(10000);
  await page.waitForSelector('[data-phase="complete"]');
  assert.match(await field('notification-copy').textContent(), /표시하지 못/);
  assert.equal(await page.evaluate(() => window.testSignals.beeps), 3);
  await field('seconds').fill('8');
  assert.equal(await phase(), 'ready');
  assert.equal(await read(), '00:00:08');
  assert.equal(await page.evaluate(key => localStorage.getItem(key), soundKey), 'off');
  await page.reload();
  assert.equal(await field('sound').getAttribute('aria-pressed'), 'false');
  console.log(engine, 'progress, deadline, completion, repeat and alert fallbacks OK');

  const other = await context.newPage();
  other.setDefaultTimeout(5000);
  other.on('pageerror', error => errors.push(error.message));
  await other.goto(timerUrl);
  const both = async state => Promise.all([page, other].map(tab =>
    tab.waitForSelector('[data-phase="' + state + '"]')));
  await set(0, 0, 3);
  await click('start');
  await both('running');
  await other.click('#timer-pause');
  await both('paused');
  await page.clock.fastForward(4000);
  assert.equal((await stored()).remainingMs, 3000);
  await other.click('#timer-reset');
  await both('ready');
  await click('notification');
  await other.click('#timer-notification');
  await click('start');
  await both('running');
  await page.clock.fastForward(3000);
  await both('complete');
  const signals = await Promise.all([page, other].map(tab => tab.evaluate(() => window.testSignals.notifications)));
  assert.equal(signals[0] + signals[1], 1);
  await other.close();
  console.log(engine, 'shared pause, reset and single notification across tabs OK');

  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    running: false, remainingMs: 1550, endsAt: null,
  })), stateKey);
  await page.reload();
  assert.equal(await read(), '00:00:02');
  await locked(true);
  await click('pause');
  await page.clock.runFor(1550);
  await page.waitForSelector('[data-phase="complete"]');
  await page.evaluate(key => localStorage.setItem(key, JSON.stringify({
    running: true, remainingMs: 90000, endsAt: Date.now() - 2000,
  })), stateKey);
  await page.reload();
  await page.waitForSelector('[data-phase="complete"]');
  assert.equal(await page.evaluate(() => window.testSignals.beeps), 0);
  await click('reset');
  assert.equal(await read(), '00:01:30');
  await page.evaluate(key => localStorage.setItem(key, '{malformed'), stateKey);
  await page.reload();
  assert.equal(await read(), '00:05:00');
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage denied'); } });
  });
  await page.reload();
  assert.ok(await field('storage-warning').isVisible());
  await set(0, 0, 1);
  await click('start');
  await page.clock.runFor(1000);
  await page.waitForSelector('[data-phase="complete"]');
  assert.deepEqual(errors, []);
  console.log(engine, 'legacy state and unavailable storage OK');
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  if (browser) await browser.close();
  if (server) server.kill();
  fs.rmSync(work, { recursive: true, force: true });
});
