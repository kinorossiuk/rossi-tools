'use strict';

const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { createPreview } = require('./server.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-login-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return async (name, now, renderScreen) => {
    const server = createPreview(name, { directory, now, renderScreen });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const base = origin + '/' + name + '/';
    const file = path.join(directory, name + '.auth');
    const code = fs.readFileSync(file, 'utf8').trim();
    const password = randomBytes(20).toString('base64url');
    const post = (route, values, headers = {}) => fetch(base + route, {
      method: 'POST', redirect: 'manual', headers: { origin, ...headers }, body: new URLSearchParams(values),
    });
    const setup = () => post('login', { code, password, confirm: password });
    return { origin, base, directory, file, code, password, post, setup };
  };
}

module.exports = { fixture };
