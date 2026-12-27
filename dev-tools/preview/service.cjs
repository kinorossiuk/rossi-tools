'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { credentials } = require('./credentials.cjs');
const { loginPage, readyPage } = require('./pages.cjs');

const lifetime = 3600;

function editorFiles(read, required = false) {
  const files = new Map();
  for (const [route, type] of [
    ['', 'text/html'], ['assets/editor.css', 'text/css'],
    ['assets/scenario.js', 'text/javascript'], ['assets/editor.js', 'text/javascript'],
    ['assets/demo.js', 'text/javascript'],
    ['assets/screen.js', 'text/javascript'], ['assets/ios-targets.js', 'text/javascript'],
    ['assets/android-targets.js', 'text/javascript'],
  ]) {
    const data = read(route ? path.basename(route) : 'editor.html');
    if (data) files.set(route, { type, data });
    else if (required) throw new Error('편집기 파일이 누락되었습니다. ZIP 전체를 다시 풀어 주세요.');
  }
  return files;
}

function diskEditor(folder, { required = false } = {}) {
  if (!required && !fs.existsSync(folder)) return new Map();
  if (fs.realpathSync(folder) !== folder) throw new Error('편집기 폴더 위치를 확인하세요.');
  return editorFiles(file => {
    const source = path.join(folder, file);
    if (!fs.existsSync(source)) return;
    if (fs.realpathSync(source) !== source || !fs.statSync(source).isFile()) throw new Error('일반 파일만 지원합니다.');
    return fs.readFileSync(source);
  }, required);
}

function createService(name, profile, files, { directory, now = Date.now, renderScreen, hasScreen = false } = {}) {
  const screen = hasScreen ? require('../automation/capture.cjs') : null;
  const android = hasScreen ? require('../automation/android.cjs') : null;
  let capturing = false;
  const css = fs.readFileSync(path.join(__dirname, 'login.css'));
  const store = credentials(name, directory);
  let state = store.read();
  const base = '/' + name + '/';
  const cookie = profile.local ? 'ROSSI_LOCAL_AUTOMATION' : 'ROSSI_PREVIEW_' + name.toUpperCase();
  const sessions = new Map();
  let failures = 0, blockedUntil = 0;

  function refresh(next) {
    if (state.value !== next.value) {
      state = next;
      sessions.clear();
      failures = blockedUntil = 0;
    }
  }

  async function handle(req, res) {
    const host = '127.0.0.1:' + req.socket.localPort;
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; script-src 'self'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" +
      (hasScreen ? "; connect-src 'self'" : ''));
    const send = (status, data = '', type = 'text/plain') => {
      res.writeHead(status, { 'Content-Type': type + '; charset=utf-8' });
      res.end(data);
    };
    const home = () => { res.setHeader('Location', base); send(303); };
    if (req.headers.host !== host) return send(403);
    if (req.method === 'GET' && req.url === '/') return home();
    if (!req.url.startsWith(base)) return send(404);
    const route = req.url.slice(base.length);
    if (req.method === 'GET' && route === 'login.css') return send(200, css, 'text/css');
    const token = (req.headers.cookie || '').split(/;\s*/).find(v => v.startsWith(cookie + '='))?.slice(cookie.length + 1);
    const setCookie = (id, age) => res.setHeader('Set-Cookie',
      cookie + '=' + id + '; Path=' + base + '; Max-Age=' + age + '; HttpOnly; SameSite=Strict');
    const login = (status, error = '') => send(status, loginPage(name, profile, state.setup, error), 'text/html');

    let form;
    if (req.method === 'POST') {
      if (req.headers.origin !== 'http://' + host) return send(403);
      if (route !== 'login' && route !== 'logout' && !(hasScreen && route === 'screen')) return send(404);
      if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return send(415);
      const length = Number(req.headers['content-length']);
      if (!Number.isInteger(length) || length > 4096) return send(413);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    } else if (req.method !== 'GET') return send(405);

    refresh(store.read());
    for (const [id, until] of sessions) if (until <= now()) sessions.delete(id);
    if (form && route === 'screen') {
      if (!sessions.has(token)) return send(401);
      if (capturing) return send(429, '다른 화면을 불러오고 있습니다. 잠시 후 다시 시도하세요.');
      capturing = true;
      const abort = new AbortController();
      res.once('close', () => abort.abort());
      const source = form.get('source') || 'page';
      try {
        let result;
        if (source === 'ios' && profile.local) {
          result = await require('../automation/ios.cjs').captureIOS(form.get('session'), abort.signal);
        } else if (source === 'devices') {
          result = { devices: await android.devices(abort.signal) };
        } else if (source === 'android') {
          result = await android.captureDevice(form.get('serial'), form.get('web') === '1', abort.signal);
        } else if (source === 'page') {
          result = await (renderScreen || screen.capture)(
            form.get('url') || '', form.get('mobile') === '1', { signal: abort.signal });
        } else return send(400);
        refresh(store.read());
        if (!sessions.has(token) || sessions.get(token) <= now()) return send(401);
        return send(200, JSON.stringify(result), 'application/json');
      } catch (error) {
        if (error instanceof screen.PreviewError) return send(400, error.message);
        if (source === 'ios') return send(502, 'Mac의 Appium이 실행 중인지, XCUITest 세션이 유효한지 확인하세요.');
        if (source !== 'page') return send(502, 'Android 화면을 읽을 수 없습니다. ADB 연결과 잠금 상태를 확인하세요.');
        return send(502, '화면을 불러오지 못했습니다. 주소와 사이트 접근 권한을 확인하세요.');
      } finally {
        capturing = false;
      }
    }
    if (form && route === 'logout') {
      sessions.delete(token);
      setCookie('', 0);
      return home();
    }
    if (form) {
      if (blockedUntil > now()) {
        res.setHeader('Retry-After', Math.ceil((blockedUntil - now()) / 1000));
        return login(429, '잠시 후 다시 시도하세요.');
      }
      const verified = store.authenticate(state, form);
      if (!verified) {
        if (++failures >= 5) {
          blockedUntil = now() + 60000;
          failures = 0;
        }
        return login(401, state.setup ? '설정 코드와 두 비밀번호를 확인하세요.' : '검증 비밀번호가 맞지 않습니다.');
      }
      refresh(verified);
      failures = 0;
      sessions.delete(token);
      const id = randomBytes(32).toString('base64url');
      sessions.set(id, now() + lifetime * 1000);
      setCookie(id, lifetime);
      return home();
    }
    if (route && !files.has(route)) return send(404);
    if (!sessions.has(token)) return route ? send(401) : login(200);
    const file = files.get(route);
    if (!file) return send(200, readyPage(profile), 'text/html');
    send(200, file.data, file.type);
  }

  return http.createServer({ requestTimeout: 10000 }, (req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(503);
      res.end('검증 서버 설정을 확인하세요.');
    });
  });
}

module.exports = { editorFiles, diskEditor, createService };
