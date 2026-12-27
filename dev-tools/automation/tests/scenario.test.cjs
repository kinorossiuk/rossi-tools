const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { defaults, selectorTypes, validate, generate, demoForm, demoPage } = require('../scenario.js');

const special = "한글 ' \" \\ \u2028 😀";
const text = special + '\n\t` ${expression} </script>';
const url = "https://example.com/?q='test'";
const screenshot = { type: 'takeScreenshot' };
const config = { ...defaults('playwright'), url };
const click = { type: 'click', selectorType: 'locator', selector: '#go' };
const project = { version: 1, config, steps: [click] };

test('only validated fields reach the script and saved project', () => {
  const data = { ...project, filename: 'unknown', config: { ...config, unrelated: text }, steps: [{ ...click, value: text }] };
  assert.deepEqual(validate(data), project);
  assert.equal(generate(data), generate(project));
  for (const invalid of [null, {}, { ...project, version: 2 }, { ...project, steps: [] }, { ...project, config: null }]) {
    assert.throws(() => generate(invalid));
  }
  for (const changes of [{ tool: 'custom' }, { format: 'exe' }, { browser: 'constructor' },
    { browser: 'chromium }; alert(1)' }, { url: 'http://user@example.com/' }, { url: 'javascript:alert(1)' },
    { url: 'file:///tmp/test' }, { url: 'http://' }, { url: 123 }]) {
    assert.throws(() => generate({ ...project, config: { ...config, ...changes } }));
  }
  for (const step of [null, { ...click, type: 'back' }, { ...click, selector: ' ' },
    { ...click, selectorType: '__proto__' }, { ...click, type: 'type', value: [] },
    { ...click, type: 'assertText', value: '' }]) {
    assert.throws(() => generate({ ...project, steps: [step] }), /1번 단계/);
  }
});

test('waits are positive seconds, converted to literal integer milliseconds', () => {
  for (const seconds of ['0', '-1', '1.0001', '1e9', '1);alert(1)', null, 2147484, [1]]) {
    assert.throws(() => generate({ ...project, steps: [{ type: 'wait', seconds }] }), /대기 시간/);
  }
  assert.match(generate({ ...project, steps: [{ type: 'wait', seconds: '0.125' }] }), /waitForTimeout\(125\)/);
});

test('the reserved example URL behaves consistently with or without a trailing slash', () => {
  assert.doesNotMatch(demoForm, /<style|<script|\son\w+=/i);
  assert.match(demoPage, /onclick=/);
  const build = url => generate({ ...project, config: { ...config, url } });
  assert.equal(build('https://rossi-demo.test'), build('https://rossi-demo.test/'));
  assert.match(build('https://rossi-demo.test'), /page.setContent/);
  assert.match(build('https://rossi-demo.test/other'), /page.goto/);
});

for (const browser of ['chromium', 'firefox', 'webkit']) {
  test(browser + ' safely encodes selectors and strings for all actions', () => {
    const steps = Object.keys(selectorTypes(config)).flatMap(selectorType =>
      ['type', 'click', 'screenshot', 'assertText'].map(type => ({ type, selectorType, selector: special, value: text })));
    const code = generate({ ...project, config: { ...config, browser }, steps });
    const check = spawnSync(process.execPath, ['--check'], { input: code, encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
    assert.ok(code.includes(`await ${browser}.launch(`));
    assert.ok(code.includes('\\u2028'));
  });
}

for (const platform of ['android', 'ios']) for (const target of ['app', 'web']) {
  const mobile = { ...defaults('appium', platform, target), url, appPackage: 'com.example.app',
    appActivity: '.MainActivity', bundleId: 'com.example.ios', deviceName: special, udid: special, platformVersion: '18.0' };
  const build = (steps, changes = {}) => generate({ version: 1, config: { ...mobile, ...changes }, steps });

  test(`${platform}/${target} Appium actions, capabilities, failures and cleanup`, () => {
    const steps = Object.keys(selectorTypes(mobile)).flatMap(selectorType =>
      ['tapOn', 'inputText'].map(type => ({ type, selectorType, selector: special, value: text })));
    steps.push({ type: 'scrollUntilVisible', selectorType: 'xpath', selector: '//*[@id="end"]' },
      screenshot, { type: 'visible', selectorType: 'xpath', selector: '//button' });
    if (!(platform === 'ios' && target === 'app')) steps.push({ type: 'back' });
    const code = build(steps);
    const run = spawnSync('python3', ['-IB', join(__dirname, 'appium_runtime.py')], {
      input: JSON.stringify({ code, config: mobile, steps }), encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    assert.doesNotMatch(build([screenshot]), /scroll_until_visible/);
    if (target === 'app') assert.doesNotMatch(code, /driver.get\(/);
    if (target === 'web' || platform === 'android') assert.match(code, /concat\(/);
  });

  test(`${platform}/${target} required fields and compatible actions`, () => {
    for (const key of ['serverUrl', 'deviceName', ...(target === 'web' ? ['url'] :
      platform === 'android' ? ['appPackage', 'appActivity'] : ['bundleId'])]) {
      assert.throws(() => build([screenshot], { [key]: ' ' }), /필수/);
    }
    assert.throws(() => build([screenshot], { serverUrl: 'file:///invalid' }));
    assert.throws(() => build([click]));
    assert.throws(() => build([{ type: 'tapOn', selectorType: 'guess', selector: 'a' }]));
    assert.throws(() => build([{ type: 'inputText', selectorType: 'xpath', selector: '//a', value: '' }]));
    if (platform === 'ios' && target === 'app') {
      assert.throws(() => build([{ type: 'back' }]));
      assert.throws(() => build([{ type: 'tapOn', selectorType: 'id', selector: 'a' }]));
    }
  });
}
