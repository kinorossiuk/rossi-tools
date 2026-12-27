'use strict';

const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { credentials } = require('./credentials.cjs');
const { editorFiles, diskEditor, createService } = require('./service.cjs');

const profiles = {
  automation: { branch: 'feature/automation-tool', title: '자동화', port: 8911 },
  api: { branch: 'feature/api-tool', title: 'API', port: 8912 },
};
const repo = path.resolve(__dirname, '../..');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trimEnd();

// Never serve another branch's uncommitted files or device connections.
function createPreview(name, { directory, now, renderScreen } = {}) {
  if (!Object.hasOwn(profiles, name)) throw new Error('검증할 기능 브랜치를 선택하세요.');
  const profile = profiles[name];
  const folder = 'dev-tools/' + name;
  const checkedOut = git('branch', '--show-current') === profile.branch;
  let files;
  if (checkedOut) {
    files = diskEditor(path.join(repo, folder));
  } else {
    // A fresh clone may have only one local branch. Keep the other login
    // available without reading its working files or a remote-tracking ref.
    const ref = git('branch', '--list', '--format=%(objectname)', profile.branch);
    const paths = ref ? git('ls-tree', '-r', '--name-only', ref, '--', folder).split('\n') : [];
    files = editorFiles(file => {
      const target = folder + '/' + file;
      if (paths.includes(target)) return execFileSync('git', ['-C', repo, 'show', ref + ':' + target]);
    });
  }
  const hasScreen = checkedOut && name === 'automation' && files.has('assets/screen.js');
  return createService(name, profile, files, { directory, now, renderScreen, hasScreen });
}

if (require.main === module) {
  const [name, option] = process.argv.slice(2);
  if (!Object.hasOwn(profiles, name) || (option && option !== '--reset') || process.argv.length > 4) {
    console.error('node dev-tools/preview/server.cjs automation|api [--reset]');
    process.exitCode = 1;
  } else if (option === '--reset') {
    credentials(name).reset();
    console.log(profiles[name].branch + ' 검증 비밀번호를 다시 설정할 수 있습니다.');
  } else {
    const { port, branch } = profiles[name];
    createPreview(name).listen(port, '127.0.0.1', () => {
      console.log(branch + '  http://127.0.0.1:' + port + '/' + name + '/');
    });
  }
}

module.exports = { createPreview };
