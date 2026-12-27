'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');

const stateDir = path.join(os.homedir(), '.local', 'state', 'rossi-preview');
const code = () => randomBytes(18).toString('base64url');
const derive = (password, salt) => scryptSync(password, salt, 32, {
  N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024,
});

function checkPrivate(file, directory) {
  const stat = fs.lstatSync(file);
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
      || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw new Error('검증용 저장 경로의 소유자와 접근 권한을 확인하세요.');
  }
}

// Never consult the website's PHP settings, login cookies or production HOME files.
function credentials(name, directory = stateDir, initialize = true) {
  if (!['automation', 'api'].includes(name)) throw new Error('지원하지 않는 브랜치입니다.');
  if (initialize) fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  checkPrivate(directory, true);
  const file = path.join(directory, name + '.auth');
  const create = (target, value) => fs.writeFileSync(target, value + '\n', { flag: 'wx', mode: 0o600 });
  if (initialize && !fs.existsSync(file)) create(file, code());

  // A private file holds either a one-time setup code OR a salted password hash.
  function read() {
    checkPrivate(directory, true);
    checkPrivate(file, false);
    const value = fs.readFileSync(file, 'utf8').trimEnd();
    if (/^[A-Za-z0-9_-]{24}$/.test(value)) return { value, setup: true };
    if (!/^scrypt:([a-f0-9]{32}):([a-f0-9]{64})$/.test(value)) {
      throw new Error('검증용 인증 파일을 확인하세요.');
    }
    return { value, setup: false };
  }

  function replace(value) {
    const tmp = file + '.' + code();
    create(tmp, value);
    fs.renameSync(tmp, file);
    return read();
  }

  function authenticate(state, form) {
    const password = form.get('password') || '';
    if (state.setup) {
      const supplied = Buffer.from(form.get('code') || '');
      if (supplied.length !== state.value.length || !timingSafeEqual(supplied, Buffer.from(state.value))) return null;
      if (password.trim().length < 12 || password.length > 128 || password !== form.get('confirm')
          || password === state.value) return null;
      const salt = randomBytes(16);
      return replace('scrypt:' + salt.toString('hex') + ':' + derive(password, salt).toString('hex'));
    }
    const [, salt, hash] = state.value.split(':');
    return password.length <= 128 && timingSafeEqual(
      derive(password, Buffer.from(salt, 'hex')), Buffer.from(hash, 'hex')
    ) ? state : null;
  }
  return { read, authenticate, reset: () => replace(code()) };
}

module.exports = { credentials };
