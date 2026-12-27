#!/usr/bin/env node
'use strict';

const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { diskEditor, createService } = require('../preview/service.cjs');
const { credentials } = require('../preview/credentials.cjs');
const { setup } = require('../preview/setup.cjs');

const profile = { local: true, title: '자동화', branch: '이 컴퓨터에서 실행 중' };
const state = path.join(os.homedir(), '.local', 'state', 'rossi-automation');

function createLocal(directory = state) {
  const files = diskEditor(__dirname, { required: true });
  const page = files.get('');
  page.data = page.data.toString().replace('data-mode="preview"', 'data-mode="local"');
  return createService('automation', profile, files, { directory, hasScreen: true });
}

async function start() {
  if (Number(process.versions.node.split('.')[0]) < 22 || !process.getuid) {
    throw new Error('화면 연결은 macOS 또는 Linux에서 Node.js 22 이상으로 실행하세요.');
  }
  const auth = credentials('automation', state);
  if (auth.read().setup && process.stdin.isTTY && process.stdout.isTTY) await setup('automation', state);
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
    path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk');
  process.env.PATH += path.delimiter + path.join(sdk, 'platform-tools');
  const server = createLocal();
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? '8913 포트가 이미 사용 중입니다. 기존 실행 창을 확인하세요.' : '로컬 서버를 시작할 수 없습니다.');
    process.exitCode = 1;
  });
  server.listen(8913, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:8913/automation/';
    console.log('ROSSI TOOLS 자동화  ' + url + '\n종료하려면 이 창에서 Ctrl + C를 누르세요.');
    if (process.platform === 'darwin' && process.stdout.isTTY) {
      execFile('/usr/bin/open', [url], error => {
        if (error) console.log('브라우저에서 위 주소를 열어 주세요.');
      });
    }
  });
}

if (require.main === module) start().catch(error => {
  console.error(error.name === 'AbortError' ? '설정을 취소했습니다.' :
    error.code ? '설치 파일과 사용자 폴더 권한을 확인하세요.' : error.message);
  process.exitCode = 1;
});
module.exports = { createLocal };
