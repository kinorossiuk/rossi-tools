#!/usr/bin/env node
'use strict';

const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { credentials } = require('./credentials.cjs');

async function setup(name, directory) {
  const label = { automation: '자동화', api: 'API' };
  if (!Object.hasOwn(label, name) || (require.main === module && process.argv.length > 3)) {
    throw new Error('사용법  node dev-tools/preview/setup.cjs [automation|api]');
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('서버 터미널에서 직접 실행하세요.');
  }

  const store = credentials(name, directory, false);
  const initial = store.read();
  if (!initial.setup) {
    console.log(label[name] + ' 검증 비밀번호가 이미 설정되어 있습니다. 변경하지 않았습니다.');
    return;
  }

  // Keep terminal line editing, but never echo input or keep a command history.
  const rl = createInterface({
    input: process.stdin, terminal: true, historySize: 0,
    output: new Writable({ write(_chunk, _encoding, callback) { callback(); } }),
  });
  const cancel = new AbortController();
  rl.on('SIGINT', () => cancel.abort());
  rl.on('close', () => cancel.abort());
  async function ask(prompt) {
    process.stdout.write(prompt + ' ');
    try {
      return await rl.question('', { signal: cancel.signal });
    } finally {
      process.stdout.write('\n');
    }
  }
  try {
    console.log(label[name] + ' 검증용입니다. 운영과 다른 비밀번호를 사용하세요. 입력 내용은 표시되지 않습니다.');
    while (!cancel.signal.aborted) {
      const password = await ask('새 비밀번호 (12~128자)');
      const confirm = await ask('비밀번호 확인');
      const current = store.read();
      if (!current.setup || current.value !== initial.value) {
        throw new Error('다른 곳에서 설정이 변경되었습니다. 다시 실행하세요.');
      }
      if (store.authenticate(current, new URLSearchParams({ code: current.value, password, confirm }))) {
        console.log(label[name] + ' 검증 비밀번호를 설정했습니다. 브라우저에서 검증 화면을 다시 열고 로그인하세요.');
        return;
      }
      console.log('비밀번호 길이와 두 입력값이 같은지 확인하고 다시 입력하세요.');
    }
  } finally {
    rl.close();
  }
}

module.exports = { setup };

if (require.main === module) setup(process.argv[2] || 'automation').catch(error => {
  if (error.name === 'AbortError') console.error('설정을 취소했습니다.');
  else if (error.code === 'ENOENT') console.error('이 계정에서 해당 검증 서버를 먼저 시작하세요.');
  else console.error(error.code ? '검증용 설정 파일을 확인하세요.' : error.message);
  process.exitCode = 1;
});
