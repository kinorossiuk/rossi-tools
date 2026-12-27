'use strict';

const http = require('node:http');
const { SaxesParser } = require('saxes');
const { PreviewError } = require('./public-page.cjs');
const { collector } = require('./ios-targets.js');

// Read only the session explicitly selected by the local user. Never use
// a project URL, discover other sessions, start an app or follow redirects.
function readSession(route, signal, limit) {
  return new Promise((resolve, reject) => {
    const request = http.get({
      hostname: '127.0.0.1', port: 4723, path: route, signal, agent: false,
      headers: { Accept: 'application/json' },
    }, response => {
      if (response.statusCode !== 200) {
        response.destroy();
        return reject(new PreviewError('로컬 Appium 세션을 확인하세요. 만료된 경우 Inspector에서 다시 시작하세요.'));
      }
      let length = 0;
      const chunks = [];
      response.on('error', reject);
      response.on('data', data => {
        length += data.length;
        if (length > limit) response.destroy(new PreviewError('기기 화면이 너무 큽니다.'));
        else chunks.push(data);
      });
      response.on('end', () => {
        try {
          const { value } = JSON.parse(Buffer.concat(chunks).toString());
          if (typeof value !== 'string') throw new Error();
          resolve(value);
        } catch { reject(new PreviewError('Appium 화면 응답을 읽지 못했습니다.')); }
      });
    });
    request.on('error', reject);
  });
}

async function captureIOS(session, signal, read = readSession) {
  if (!session || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(session)) {
    throw new PreviewError('Mac에서 열어 둔 Appium 세션 ID를 확인하세요.');
  }
  const end = AbortSignal.timeout(25000);
  const stop = signal ? AbortSignal.any([signal, end]) : end;
  const path = '/session/' + session;
  const xml = await read(path + '/source', stop, 6 * 1024 * 1024);
  const tree = collector();
  let result;
  try {
    const parser = new SaxesParser();
    parser.on('doctype', () => { throw new Error(); });
    parser.on('opentag', tag => tree.enter(tag.name, tag.attributes));
    parser.on('closetag', tree.leave);
    parser.write(xml).close();
    result = tree.result();
  } catch {
    throw new PreviewError('XCUITest의 네이티브 앱 세션과 화면을 확인하세요.');
  }
  const image = await read(path + '/screenshot', stop, 16 * 1024 * 1024);
  if (!image.startsWith('iVBORw0KGgo')) throw new PreviewError('기기 화면 PNG를 가져오지 못했습니다.');
  return { ...result, image };
}

module.exports = { captureIOS };
