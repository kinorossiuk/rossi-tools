<?php
declare(strict_types=1);

const ROSSI_CBT_EDITOR = '965ded9f10cf48cc13a07b693384a9bf3e927b48e02888cb1c0bb4d6c1e3c1ed';
const ROSSI_CBT_PATH = '/cbt/automation/';
const ROSSI_CBT_SECONDS = 24 * 60 * 60;

function cbt_stop(int $status): never
{
    http_response_code($status);
    if ($status === 503) {
        echo '현재 CBT를 이용할 수 없습니다. 잠시 후 다시 시도해 주세요.';
    }
    exit;
}

function cbt_private_read(string $path, int $limit): string
{
    clearstatcache(true, $path);
    $info = @lstat($path);
    if (!$info || ($info['mode'] & 0177777) !== 0100600 || $info['nlink'] !== 1
        || $info['uid'] !== fileowner(__FILE__) || $info['size'] > $limit) {
        return '';
    }
    return (string) @file_get_contents($path, false, null, 0, $limit);
}

// Actions authorizes exactly one precommitted, randomly blinded request for five minutes.
// The web process can only propose a bcrypt hash. Only the deploy job installs it.
function cbt_enroll(string $dir, string $method): never
{
    $ticket = $_SERVER['HTTP_X_ROSSI_CBT_ENROLL'] ?? '';
    if (!is_string($ticket) || !preg_match('/\A[a-f0-9]{64}\z/', $ticket)) {
        cbt_stop(404);
    }
    $ticketPath = $dir . '/cbt-allow-' . $ticket;
    if (!hash_equals($ticket, cbt_private_read($ticketPath, 64))
        || abs(time() - (int) @filemtime($ticketPath)) > 300) {
        cbt_stop(404);
    }
    if ($method === 'HEAD') {
        cbt_stop(204);
    }
    $input = $_POST['registration'] ?? null;
    if ($method !== 'POST' || !is_string($input)
        || !preg_match('/\A[a-f0-9]{64}:([a-f0-9]{32}):([a-f0-9]{64})\z/', $input, $parts)
        || !hash_equals($ticket, hash('sha256', $input))) {
        cbt_stop(403);
    }
    $record = $ticket . ':' . $parts[1] . ':' . password_hash($parts[2], PASSWORD_BCRYPT, ['cost' => 11]);
    $temp = $dir . '/cbt-new-' . bin2hex(random_bytes(16));
    $mask = umask(0077);
    $file = @fopen($temp, 'xb');
    umask($mask);
    if (!$file) {
        cbt_stop(503);
    }
    $ok = fwrite($file, $record) === strlen($record);
    fclose($file);
    $candidate = $dir . '/cbt-request-' . $ticket;
    if (!$ok || !@chmod($temp, 0600) || !@unlink($ticketPath) || !@rename($temp, $candidate)) {
        @unlink($temp);
        cbt_stop(503);
    }
    cbt_stop(204);
}

function cbt_end_session(): void
{
    $_SESSION = [];
    $options = session_get_cookie_params();
    unset($options['lifetime']);
    $options['expires'] = 1;
    setcookie(session_name(), '', $options);
    session_destroy();
}

function cbt_redirect(): never
{
    header('Location: ' . ROSSI_CBT_PATH, true, 303);
    exit;
}

function rossi_cbt(): void
{
    $nonce = bin2hex(random_bytes(16));
    header('Content-Type: text/html; charset=UTF-8');
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: no-referrer');
    header('Permissions-Policy: camera=(), microphone=(), geolocation=()');
    header('X-Frame-Options: DENY');
    header('Cross-Origin-Opener-Policy: same-origin');
    header('Cross-Origin-Resource-Policy: same-origin');
    header('Cache-Control: no-store, private');
    header("Content-Security-Policy: default-src 'none'; script-src 'nonce-{$nonce}'; style-src 'nonce-{$nonce}'; img-src data:; frame-ancestors 'none'; connect-src 'none'; base-uri 'none'; form-action 'self'");
    $method = $_SERVER['REQUEST_METHOD'] ?? '';
    if (!in_array($method, ['GET', 'POST', 'HEAD'], true)) {
        cbt_stop(405);
    }
    $secure = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    if (!$secure && PHP_SAPI !== 'cli-server') {
        cbt_stop(403);
    }
    // A no-referrer form POST may carry Origin: null. Require same-origin fetch
    // metadata when available, plus the per-session token on every browser POST.
    $origin = $secure ? 'https://rossiuk.xyz' : 'http://' . $_SERVER['HTTP_HOST'];
    if ($method === 'POST' && (($_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin') !== 'same-origin'
        || !in_array($_SERVER['HTTP_ORIGIN'] ?? '', ['', 'null', $origin], true))) {
        cbt_stop(403);
    }
    if (explode('?', $_SERVER['REQUEST_URI'] ?? '', 2)[0] !== ROSSI_CBT_PATH) {
        cbt_redirect();
    }
    $dir = rossi_security_dir();
    if (isset($_SERVER['HTTP_X_ROSSI_CBT_ENROLL'])) {
        cbt_enroll($dir, $method);
    }
    $record = cbt_private_read($dir . '/cbt-login', 192);
    if (!preg_match('~\A[a-f0-9]{64}:([a-f0-9]{32}):(\$2y\$11\$[./A-Za-z0-9]{53})\z~', $record, $parts)) {
        cbt_stop(503);
    }
    [, $salt, $hash] = $parts;
    $version = hash('sha256', $record);
    $sessions = $dir . '/cbt-sessions';
    $attempts = $dir . '/cbt-attempts';
    foreach ([$sessions, $attempts] as $folder) {
        if ((!is_dir($folder) && !@mkdir($folder, 0700) && !is_dir($folder))
            || is_link($folder) || (@fileperms($folder) & 0777) !== 0700 || !is_writable($folder)) {
            cbt_stop(503);
        }
    }
    session_name('ROSSICBTSESSID');
    session_cache_limiter('');
    $action = $method === 'POST' ? ($_POST['action'] ?? '') : '';
    // Login rotates the ID. Later visits must not renew the one-day cookie.
    session_set_cookie_params(['lifetime' => $action === 'login' ? ROSSI_CBT_SECONDS : 0, 'path' => ROSSI_CBT_PATH,
        'secure' => $secure, 'httponly' => true, 'samesite' => 'Strict']);
    if (!session_start(['save_path' => $sessions, 'use_strict_mode' => 1, 'use_only_cookies' => 1,
        'gc_maxlifetime' => ROSSI_CBT_SECONDS])) {
        cbt_stop(503);
    }
    $now = time();
    if (isset($_SESSION['expires']) && ($now >= $_SESSION['expires'] || ($_SESSION['version'] ?? null) !== $version)) {
        cbt_end_session();
        cbt_redirect();
    }
    $csrf = $_SESSION['csrf'] ??= bin2hex(random_bytes(32));
    if ($method === 'POST' && (!is_string($_POST['csrf'] ?? null) || !hash_equals($csrf, $_POST['csrf']))) {
        cbt_stop(403);
    }
    if ($action === 'logout') {
        cbt_end_session();
        cbt_redirect();
    }
    if (isset($_SESSION['expires']) && $_SESSION['version'] === $version) {
        $ttl = $_SESSION['expires'] - $now;
        session_write_close();
        $html = cbt_private_read($dir . '/cbt-' . ROSSI_CBT_EDITOR . '.html', 512 * 1024);
        if (!hash_equals(ROSSI_CBT_EDITOR, hash('sha256', $html))) {
            cbt_stop(503);
        }
        echo strtr($html, ['@@NONCE@@' => $nonce, '@@CSRF@@' => $csrf, '@@TTL@@' => (string) $ttl]);
        return;
    }

    $ip = hash('sha256', (string) ($_SERVER['REMOTE_ADDR'] ?? 'unknown'));
    $path = $attempts . '/' . $ip . '.json';
    $lock = null;
    if ($action === 'login') {
        // Serialize simultaneous attempts for the same IP, including checking the limit.
        $lock = @fopen($attempts . '/' . $ip . '.lock', 'c');
        if (!$lock || !flock($lock, LOCK_EX)) {
            cbt_stop(503);
        }
    }
    $state = rossi_read_attempt($path);
    $error = '';
    if ($action === 'login' && ($state['blocked_until'] ?? 0) <= $now && empty($state['permanently_blocked'])) {
        $key = $_POST['cbt_key'] ?? '';
        if (is_string($key) && preg_match('/\A[a-f0-9]{64}\z/', $key) && password_verify($key, $hash)) {
            @unlink($path);
            if (!session_regenerate_id(true)) {
                cbt_stop(503);
            }
            $_SESSION = ['csrf' => bin2hex(random_bytes(32)), 'version' => $version,
                'expires' => $now + ROSSI_CBT_SECONDS];
            cbt_redirect();
        }
        $state = rossi_record_failure($path, $now);
        if ($state === null) {
            cbt_stop(503);
        }
        http_response_code(401);
        $error = '비밀번호가 올바르지 않습니다. 남은 시도 ' . (ROSSI_MAX_ATTEMPTS - $state['count']) . '회';
    }
    if ($lock) {
        fclose($lock);
    }
    session_write_close();
    $blocked = !empty($state['permanently_blocked']) || ($state['blocked_until'] ?? 0) > $now;
    if (!empty($state['permanently_blocked'])) {
        http_response_code(403);
        $error = '반복된 로그인 실패로 CBT 접근이 차단되었습니다.';
    } elseif ($blocked) {
        $wait = $state['blocked_until'] - $now;
        http_response_code(429);
        header('Retry-After: ' . $wait);
        $error = '시도 횟수를 초과했습니다. 약 ' . (int) ceil($wait / 60) . '분 뒤 다시 시도하세요.';
    }
    require __DIR__ . '/cbt-login.php';
}
