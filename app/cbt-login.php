<?php
declare(strict_types=1);
if (!isset($csrf, $salt, $nonce, $blocked)) {
    http_response_code(404);
    exit;
}
$api = $api ?? false;
$credentialRoute = $api ? '/cbt/api/' : '/cbt/automation/';
$route = $route ?? $credentialRoute;
$production = in_array($route, ROSSI_LOCKED_TOOLS, true);
$ai = str_starts_with($route, '/cbt/ai-');
$title = $page['title'] ?? ($api ? 'API 검증 도구' : '자동화 작성 도구');
$channel = $page['channel'] ?? ($api ? 'rossi-api-cbt' : 'rossi-cbt');
$buttonText = $ai || $production ? $title . ' 열기' : ($api ? 'API 검증 열기' : '편집기 열기');
?>
<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow">
  <link rel="icon" href="data:,">
  <title><?= $production ? $title . ' 잠금 해제' : ($ai ? $title : ($api ? 'API 검증' : '자동화')) . ' CBT' ?> · ROSSI TOOLS</title>
  <style nonce="<?= $nonce ?>">
    :root { color-scheme:dark; font:16px/1.55 system-ui,sans-serif; background:#111310; color:#f5f3eb }
    * { box-sizing:border-box }
    body { margin:0; min-height:100vh; min-height:100svh; padding:clamp(22px,6vw,60px); display:grid; place-items:center }
    main { width:min(100%,390px); min-width:0; word-break:keep-all }
    header { display:flex; align-items:center; gap:14px; font-size:19px; font-weight:850; letter-spacing:-.045em }
    header span,header small { color:#d7ff5f }
    header small { border:1px solid #43532c; padding:2px 8px; font:600 12px/1.6 ui-monospace,monospace; letter-spacing:.06em }
    form small { font-size:13px; color:#bcc4b6 }
    h1 { font-size:clamp(29px,7.6vw,40px); line-height:1.2; margin:clamp(24px,7vh,48px) 0 12px; letter-spacing:-.06em }
    p { color:#bcc4b6; font-size:15px; margin:0 }
    form { display:grid; gap:10px; margin-top:32px }
    label { font-size:14px; font-weight:650 }
    input,button { width:100%; min-width:0; font:inherit; padding:13px 15px; border:1px solid #464d42; border-radius:0 }
    input { color:#fff; background:#0c0e0c }
    button { border-color:#d7ff5f; color:#10120f; font-weight:750; background:#d7ff5f; cursor:pointer; margin-top:4px }
    button:hover { background:#e2ff83 }
    button:disabled { cursor:wait; opacity:.7 }
    :focus-visible { outline:2px solid #d7ff5f; outline-offset:3px }
    #error { color:#ff9987; font-size:14px; margin-top:12px }
    #error:empty { margin:0 }
    footer { border-top:1px solid #363c33; margin-top:28px; padding-top:15px; color:#a6aca1; font-size:13px }
    footer a { display:inline-block; margin-top:14px; color:#d7ff5f; text-underline-offset:3px }
  </style>
</head>
<body>
<main>
  <header><div>ROSSI<span>•</span>TOOLS</div><small><?= $production ? '도구 잠금 해제 · 2/2' : 'CBT' ?></small></header>
  <h1><?= $title ?></h1>
  <?php if (!$blocked): ?>
  <?php if ($production): ?>
  <p>운영 로그인을 확인했습니다. <?= $api ? 'API' : '자동화' ?> CBT에서 설정한 비밀번호를 입력하세요.</p>
  <?php elseif ($ai): ?>
  <p>기존 <?= $api ? 'API' : '자동화' ?> CBT 비밀번호로 로그인하세요. AI 초안은 프롬프트 복사와 JSON 가져오기로 검토할 수 있습니다.</p>
  <?php else: ?>
  <p><?= $api ? 'API 비밀번호로 로그인하면 이 브라우저에서 요청을 작성하고 응답을 검증할 수 있습니다.'
      : '비공개 테스트에 참여하려면 자동화 DEV에서 사용하던 비밀번호를 입력하세요.' ?></p>
  <?php endif; ?>
  <form id="cbt-login" method="post" action="<?= $route ?>" data-salt="<?= $salt ?>">
    <input type="hidden" name="action" value="<?= $production ? 'tool-login' : 'login' ?>">
    <input type="hidden" name="csrf" value="<?= $csrf ?>">
    <label for="password"><?= $production ? ($api ? 'API 도구' : '자동화 도구') : 'CBT' ?> 비밀번호</label>
    <input type="password" id="password" autocomplete="current-password" maxlength="128" required autofocus aria-describedby="error warning">
    <button type="submit" disabled><?= $buttonText ?></button>
    <small id="warning">짧은 시간에 실패가 반복되면 IP가 영구 차단될 수 있습니다.</small>
    <noscript>비밀번호를 확인하려면 JavaScript를 켜 주세요.</noscript>
  </form>
  <?php endif; ?>
  <p id="error" role="alert"><?= htmlspecialchars($error, ENT_QUOTES, 'UTF-8') ?></p>
  <?php if ($production): ?>
  <footer>잠금 해제는 최대 <?= intdiv(ROSSI_SESSION_SECONDS, 3600) ?>시간 유지됩니다. 운영 사이트에서 로그아웃하면 두 도구가 모두 잠깁니다.<br><a href="/">← 대시보드로</a></footer>
  <?php else: ?>
  <footer>로그인 후 <?= intdiv(ROSSI_CBT_SECONDS, 3600) ?>시간 동안 이 브라우저에서 로그인이 유지됩니다.<br><?= $api
      ? 'API 요청은 이 브라우저에서 직접 보냅니다. 공용 기기에서는 사용 후 로그아웃하세요.'
      : '창을 닫기 전에 JSON을 저장하고, 공용 기기에서는 CBT 종료를 눌러 주세요.' ?></footer>
  <?php endif; ?>
</main>
<?php if (!$blocked): ?>
<script nonce="<?= $nonce ?>" src="/static/scrypt-3.0.1.js" integrity="sha384-P50LwVtK4JkjiY/Jl2JTPauGn+CwsK/6GLLFhUqTpMSt5Kfn9lbLQAkiPTbHdCHe"></script>
<script nonce="<?= $nonce ?>">
(() => {
  'use strict';
  // Notify peer tabs only after the server has confirmed there is no active session.
  if (typeof BroadcastChannel === 'function') {
    const channel = new BroadcastChannel('<?= $channel ?>');
    channel.postMessage('logout');
    channel.close();
  }
  const form = document.getElementById('cbt-login');
  const password = document.getElementById('password');
  const button = form.querySelector('button');
  const error = document.getElementById('error');
  if (!window.scrypt || !window.crypto?.subtle) {
    error.textContent = '비밀번호 확인 기능을 불러오지 못했습니다. 브라우저를 새로고침해 주세요.';
    return;
  }
  const encode = text => new TextEncoder().encode(text);
  const salt = Uint8Array.from(form.dataset.salt.match(/../g), s => parseInt(s, 16));
  // Use the library's scheduling hook so mobile browsers do not add a timer delay
  // to every scrypt block. One short batch per message keeps the UI responsive.
  if (typeof window.setImmediate !== 'function' && typeof MessageChannel === 'function') {
    const channel = new MessageChannel();
    const queue = [];
    channel.port1.onmessage = () => queue.shift()();
    window.setImmediate = fn => {
      queue.push(fn);
      channel.port2.postMessage(null);
    };
  }
  button.disabled = false;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = '확인 중…';
    error.textContent = '';
    const bytes = encode(password.value);
    password.value = '';
    let derived;
    try {
      // Match the DEV KDF exactly. Only a site-specific credential crosses the network.
      derived = await scrypt.scrypt(bytes, salt, 32768, 8, 3, 32);
      const key = await crypto.subtle.importKey('raw', derived, { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
      const mac = await crypto.subtle.sign('HMAC', key, encode('rossiuk.xyz<?= $credentialRoute ?>v1'));
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = 'cbt_key';
      field.value = Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2, '0')).join('');
      form.append(field);
      <?php if ($api): ?>
      // Keep the reviewed link fragment in the browser across the login redirect.
      if (/^#rossi-api=[A-Za-z0-9_-]{1,12000}$/.test(location.hash)) {
        form.setAttribute('action', location.pathname + location.hash);
      }
      <?php endif; ?>
      form.submit();
      field.remove();
    } catch {
      error.textContent = '비밀번호를 확인할 수 없습니다. 창을 새로고침한 뒤 다시 시도하세요.';
      button.textContent = '<?= $buttonText ?>';
      button.disabled = false;
    } finally {
      bytes.fill(0);
      if (derived) derived.fill(0);
    }
  });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
})();
</script>
<?php endif; ?>
</body>
</html>
