'use strict';

// All substitutions are fixed profile labels or server messages, never request data.
function page({ branch, title }, content) {
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} 검증 · ROSSI TOOLS</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="login.css">
</head>
<body>
  <main>
    <header>ROSSI<span>•</span>TOOLS <small>LOCAL</small></header>
    <h1>${title} 검증</h1>
    <code>${branch}</code>
    ${content}
  </main>
</body>
</html>`;
}

function loginPage(name, profile, setup, error) {
  return page(profile, `
    <form method="post" action="login">
      ${setup ? `<p>처음 한 번만 아래 파일의 설정 코드를 입력하고 이 컴퓨터에서 쓸 비밀번호를 정하세요.</p>
      <code>~/.local/state/${profile.local ? 'rossi-automation' : 'rossi-preview'}/${name}.auth</code>
      <label>설정 코드<input type="password" name="code" required autocomplete="one-time-code" autofocus></label>` : ''}
      <label>${profile.title} 검증 비밀번호
        <input type="password" name="password" required maxlength="128" ${setup
          ? 'minlength="12" autocomplete="new-password" placeholder="12자 이상"'
          : 'autocomplete="current-password" autofocus'}>
      </label>
      ${setup ? '<label>비밀번호 확인<input type="password" name="confirm" required minlength="12" maxlength="128" autocomplete="new-password"></label>' : ''}
      <p>운영 비밀번호는 입력하지 마세요.</p>
      ${error ? '<p role="alert">' + error + '</p>' : ''}
      <button>${setup ? '설정하고 로그인' : '로그인'}</button>
    </form>`);
}

function readyPage(profile) {
  return page(profile, `
    <p role="status">로그인했습니다. 이 브랜치에는 아직 검증할 도구가 없습니다.</p>
    <form method="post" action="logout"><button>로그아웃</button></form>`);
}

module.exports = { loginPage, readyPage };
