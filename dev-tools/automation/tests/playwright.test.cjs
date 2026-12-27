// Run the generated files unchanged on a loopback-only order lookup fixture.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createServer } = require('node:http');
const { mkdtemp, writeFile, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { defaults, generate } = require('../scenario.js');

const value = 'QA "한글" \' \\ \n${text} </script>';
const steps = [
  { type: 'type', selectorType: 'testId', selector: 'order', value },
  { type: 'click', selectorType: 'text', selector: '조회' },
  { type: 'wait', seconds: 0.01 },
  { type: 'screenshot', selectorType: 'locator', selector: '#result' },
  { type: 'assertText', selectorType: 'locator', selector: '#result', value },
];

for (const browser of (process.env.ENGINES || 'chromium').split(',')) {
  test(browser + ' executes downloaded JS, saves P/F images and stops on first failure', async t => {
    const server = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html;charset=UTF-8' });
      res.end(`<!doctype html><textarea data-testid="order"></textarea>
        <button>조회</button><p id="result" hidden></p>
        <script>document.querySelector('button').onclick = () => {
          const output = document.querySelector('#result');
          output.hidden = false;
          output.textContent = document.querySelector('textarea').value;
        };</script>`);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const cwd = await mkdtemp(path.join(tmpdir(), 'rossi-playwright-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const config = { ...defaults('playwright'), browser, url: `http://127.0.0.1:${server.address().port}/?q='test'` };
    const filename = 'playwright_scenario.js';
    const modules = path.dirname(path.dirname(require.resolve('playwright')));
    const run = async actions => {
      await writeFile(path.join(cwd, filename), generate({ version: 1, config, steps: actions }));
      return promisify(execFile)(process.execPath, [filename], {
        cwd, env: { ...process.env, HEADLESS: '1', NODE_PATH: modules }, timeout: 30000,
      });
    };
    await run(steps);
    const success = [filename, ...steps.map((_, i) => 'P_#' + (i + 1) + '.png')];
    assert.deepEqual((await readdir(cwd)).sort(), success.sort());
    const ambiguous = { type: 'click', selectorType: 'locator', selector: 'button, textarea' };
    await assert.rejects(run([...steps, ambiguous, steps[0]]), error => error.code === 1 && /strict mode/.test(error.stderr));
    assert.deepEqual((await readdir(cwd)).sort(), [...success, 'F_#6.png'].sort());
  });
}
