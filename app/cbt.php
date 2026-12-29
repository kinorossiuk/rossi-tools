<?php
declare(strict_types=1);

const ROSSI_CBT_EDITOR = '965ded9f10cf48cc13a07b693384a9bf3e927b48e02888cb1c0bb4d6c1e3c1ed';
const ROSSI_CBT_PATH = '/cbt/automation/';
const ROSSI_CBT_API_PAGE = '04e7bdb809c037c102786aa8710df731792820ae19658045690c96b6d6254930';
const ROSSI_CBT_API_ZIP = '937a40dde21f6ae812e4c7c696acfed0e420ac00cfd76aa4be6df295f671f851';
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
function cbt_enroll(string $base, string $method): never
{
    $ticket = $_SERVER['HTTP_X_ROSSI_CBT_ENROLL'] ?? '';
    if (!is_string($ticket) || !preg_match('/\A[a-f0-9]{64}\z/', $ticket)) {
        cbt_stop(404);
    }
    $ticketPath = $base . 'allow-' . $ticket;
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
    $temp = $base . 'new-' . bin2hex(random_bytes(16));
    $mask = umask(0077);
    $file = @fopen($temp, 'xb');
    umask($mask);
    if (!$file) {
        cbt_stop(503);
    }
    $ok = fwrite($file, $record) === strlen($record);
    fclose($file);
    $candidate = $base . 'request-' . $ticket;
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

function cbt_redirect(string $route): never
{
    header('Location: ' . $route, true, 303);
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
    if ($method === 'POST' && !rossi_login_origin_allowed($secure)) {
        cbt_stop(403);
    }
    $path = explode('?', $_SERVER['REQUEST_URI'] ?? '', 2)[0];
    $api = in_array($path, ['/cbt/api', '/cbt/api/'], true);
    $route = $api ? '/cbt/api/' : ROSSI_CBT_PATH;
    if ($path !== $route) {
        cbt_redirect($route);
    }
    // Only these fixed names are used for private files, never a URL or form value.
    $base = rossi_security_dir() . ($api ? '/cbt-api-' : '/cbt-');
    if (isset($_SERVER['HTTP_X_ROSSI_CBT_ENROLL'])) {
        cbt_enroll($base, $method);
    }
    $record = cbt_private_read($base . 'login', 192);
    if (!preg_match('~\A[a-f0-9]{64}:([a-f0-9]{32}):(\$2y\$11\$[./A-Za-z0-9]{53})\z~', $record, $parts)) {
        cbt_stop(503);
    }
    [, $salt, $hash] = $parts;
    $version = hash('sha256', $record);
    $sessions = $base . 'sessions';
    $attempts = $base . 'attempts';
    foreach ([$sessions, $attempts] as $folder) {
        if ((!is_dir($folder) && !@mkdir($folder, 0700) && !is_dir($folder))
            || is_link($folder) || (@fileperms($folder) & 0777) !== 0700 || !is_writable($folder)) {
            cbt_stop(503);
        }
    }
    $path = rossi_attempt_path($attempts, $_SERVER['REMOTE_ADDR'] ?? '');
    if ($path === null) {
        cbt_stop(503);
    }
    $result = rossi_login_status($path);
    if ($result['status'] === 'storage-error') {
        cbt_stop(503);
    }
    if ($result['status'] === 'permanently-blocked') {
        cbt_show_login($api, $nonce, $salt, '', $result);
        return;
    }
    session_name($api ? 'ROSSIAPICBTSESSID' : 'ROSSICBTSESSID');
    session_cache_limiter('');
    $action = $method === 'POST' ? ($_POST['action'] ?? '') : '';
    // Login rotates the ID. Later visits must not renew the one-day cookie.
    session_set_cookie_params(['lifetime' => $action === 'login' ? ROSSI_CBT_SECONDS : 0, 'path' => $route,
        'secure' => $secure, 'httponly' => true, 'samesite' => 'Strict']);
    if (!session_start(['save_path' => $sessions, 'use_strict_mode' => 1, 'use_only_cookies' => 1,
        'gc_maxlifetime' => ROSSI_CBT_SECONDS])) {
        cbt_stop(503);
    }
    $now = time();
    if (isset($_SESSION['expires']) && ($now >= $_SESSION['expires'] || ($_SESSION['version'] ?? null) !== $version)) {
        cbt_end_session();
        cbt_redirect($route);
    }
    $csrf = $_SESSION['csrf'] ??= bin2hex(random_bytes(32));
    $validToken = is_string($_POST['csrf'] ?? null) && hash_equals($csrf, $_POST['csrf']);
    $login = $method === 'POST' && ($action === 'login' || array_key_exists('cbt_key', $_POST));
    if ($method === 'POST' && !$validToken && (!$login || isset($_SESSION['expires']))) {
        cbt_stop(403);
    }
    if ($action === 'logout') {
        cbt_end_session();
        cbt_redirect($route);
    }
    if ($action === 'download' && (!$api || !isset($_SESSION['expires']))) {
        cbt_stop(403);
    }
    $active = isset($_SESSION['expires']) && $_SESSION['version'] === $version;
    if ($active) {
        $ttl = $_SESSION['expires'] - $now;
        session_write_close();
        if ($api && $action === 'download') {
            $zip = cbt_private_read($base . ROSSI_CBT_API_ZIP . '.zip', 1024 * 1024);
            if (!hash_equals(ROSSI_CBT_API_ZIP, hash('sha256', $zip))) {
                cbt_stop(503);
            }
            header('Content-Type: application/zip');
            header('Content-Disposition: attachment; filename="Rossi-API.zip"');
            header('Content-Length: ' . strlen($zip));
            echo $zip;
            return;
        }
        $digest = $api ? ROSSI_CBT_API_PAGE : ROSSI_CBT_EDITOR;
        $html = cbt_private_read($base . $digest . '.html', 512 * 1024);
        if (!hash_equals($digest, hash('sha256', $html))) {
            cbt_stop(503);
        }
        echo strtr($html, ['@@NONCE@@' => $nonce, '@@CSRF@@' => $csrf, '@@TTL@@' => (string) $ttl]);
        return;
    }

    if ($login) {
        $key = $_POST['cbt_key'] ?? null;
        $valid = $action === 'login' && $validToken && is_string($key) && preg_match('/\A[a-f0-9]{64}\z/', $key);
        $result = rossi_check_login($path, $valid, static fn(): bool => password_verify($key, $hash));
        $status = $result['status'];
        if ($status === 'storage-error' || $status === 'invalid') {
            cbt_stop($status === 'storage-error' ? 503 : 403);
        }
    }
    if ($result['status'] === 'accepted') {
        if (!session_regenerate_id(true)) {
            cbt_stop(503);
        }
        $_SESSION = ['csrf' => bin2hex(random_bytes(32)), 'version' => $version,
            'expires' => time() + ROSSI_CBT_SECONDS];
        cbt_redirect($route);
    }
    session_write_close();
    cbt_show_login($api, $nonce, $salt, $csrf, $result);
}

function cbt_show_login(bool $api, string $nonce, string $salt, string $csrf, array $result): void
{
    $status = $result['status'];
    $blocked = in_array($status, ['blocked', 'permanently-blocked'], true);
    $error = '';
    if ($status === 'permanently-blocked') {
        http_response_code(403);
        $error = '이 IP의 CBT 접근이 영구 차단되었습니다. 해제하려면 관리자에게 문의해 주세요.';
    } elseif ($status === 'blocked') {
        $wait = $result['blocked_seconds'];
        http_response_code(429);
        header('Retry-After: ' . $wait);
        $error = '시도 횟수를 초과했습니다. 약 ' . (int) ceil($wait / 60) . '분 뒤 다시 시도하세요.';
    } elseif ($status === 'wrong') {
        http_response_code(401);
        $error = '비밀번호가 올바르지 않습니다. 남은 시도 ' . $result['remaining'] . '회';
    }
    require __DIR__ . '/cbt-login.php';
}
