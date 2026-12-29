<?php
declare(strict_types=1);

const ROSSI_CBT_EDITOR = '0275587f8db5578e0292202c91340896ea7d982268c1a0678f8ff66e41474527';
const ROSSI_CBT_PATH = '/cbt/automation/';
const ROSSI_CBT_API_PAGE = '05cb42a8497d521b9c3a1800103f00ddaacf094d8a7546d310332729025c352e';
const ROSSI_CBT_AI_TC = '1f95ff6b18d7a1ea95d70b80940fa217afc47411e5b603b79b373c6abd668148';
const ROSSI_CBT_AI_API = '25a33fd6756a00dd1f3201525d0c90c296e304c5489a8c39e3f58dff31adb961';
const ROSSI_CBT_AI_AUTOMATION = 'bee70a711c40f1dbc5d1c20958d00b85f6ab0e255d19ab566929ac08faa145b9';
const ROSSI_CBT_SECONDS = 24 * 60 * 60;
const ROSSI_TOOL_AUTOMATION_PAGE = '50912e935d83d9e5e856a47ee0f77c03a4b755754cc00331fb74e6b319baa3ab';
const ROSSI_TOOL_API_PAGE = '4eb0889db7723ced6e45df1475290381ed070707394aa0c42da52aaeb849bd38';
// Only an existing password and its attempt counter are shared. Sessions,
// verified documents and browser logout channels are scoped to one URL.
const ROSSI_CBT_PAGES = [
    ROSSI_CBT_PATH => ['prefix' => 'cbt', 'digest' => ROSSI_CBT_EDITOR,
        'cookie' => 'ROSSICBTSESSID', 'channel' => 'rossi-cbt', 'title' => '자동화 작성 도구'],
    '/cbt/api/' => ['prefix' => 'cbt-api', 'digest' => ROSSI_CBT_API_PAGE,
        'cookie' => 'ROSSIAPICBTSESSID', 'channel' => 'rossi-api-cbt', 'title' => 'API 검증 도구'],
    '/cbt/ai-tc/' => ['prefix' => 'cbt-ai-tc', 'digest' => ROSSI_CBT_AI_TC,
        'cookie' => 'ROSSIAITCCBTSESSID', 'channel' => 'rossi-ai-tc-cbt', 'title' => 'AI TC 작성'],
    '/cbt/ai-api/' => ['prefix' => 'cbt-ai-api', 'digest' => ROSSI_CBT_AI_API,
        'cookie' => 'ROSSIAIAPICBTSESSID', 'channel' => 'rossi-ai-api-cbt', 'title' => 'AI API 검증'],
    '/cbt/ai-automation/' => ['prefix' => 'cbt-ai-automation', 'digest' => ROSSI_CBT_AI_AUTOMATION,
        'cookie' => 'ROSSIAIAUTOMATIONCBTSESSID', 'channel' => 'rossi-ai-automation-cbt', 'title' => 'AI 자동화 작성'],
    ROSSI_TOOL_AUTOMATION_PATH => ['prefix' => 'tool-automation', 'digest' => ROSSI_TOOL_AUTOMATION_PAGE,
        'channel' => 'rossi-tool-automation', 'title' => '자동화 작성 도구'],
    ROSSI_TOOL_API_PATH => ['prefix' => 'tool-api', 'digest' => ROSSI_TOOL_API_PAGE,
        'channel' => 'rossi-tool-api', 'title' => 'API 검증 도구'],
];

function cbt_stop(int $status): never
{
    http_response_code($status);
    if ($status === 503) {
        echo '현재 도구를 이용할 수 없습니다. 잠시 후 다시 시도해 주세요.';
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

function cbt_end_session(string $route): void
{
    if (in_array($route, ROSSI_LOCKED_TOOLS, true)) {
        unset($_SESSION['tools'][$route]);
        return;
    }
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
    $policy = "Content-Security-Policy: default-src 'none'; script-src 'nonce-{$nonce}'; style-src 'nonce-{$nonce}'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; connect-src ";
    header($policy . "'none'");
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
    $route = str_ends_with($path, '/') ? $path : $path . '/';
    $page = ROSSI_CBT_PAGES[$route] ?? null;
    if ($page === null) {
        cbt_stop(404);
    }
    if ($path !== $route) {
        cbt_redirect($route);
    }
    $production = in_array($route, ROSSI_LOCKED_TOOLS, true);
    if ($production && (session_status() !== PHP_SESSION_ACTIVE || session_name() !== 'ROSSITOOLSSESSID'
        || empty($_SESSION['authenticated']))) {
        cbt_stop(403);
    }
    $api = in_array($route, ['/cbt/api/', '/cbt/ai-api/', ROSSI_TOOL_API_PATH], true);
    $dir = rossi_security_dir();
    $base = $dir . ($api ? '/cbt-api-' : '/cbt-');
    $workspace = $dir . '/' . $page['prefix'] . '-';
    if (isset($_SERVER['HTTP_X_ROSSI_CBT_ENROLL'])) {
        if ($workspace !== $base) {
            cbt_stop(404);
        }
        cbt_enroll($base, $method);
    }
    $record = cbt_private_read($base . 'login', 192);
    if (!preg_match('~\A[a-f0-9]{64}:([a-f0-9]{32}):(\$2y\$11\$[./A-Za-z0-9]{53})\z~', $record, $parts)) {
        cbt_stop(503);
    }
    [, $salt, $hash] = $parts;
    $version = hash('sha256', $record);
    $sessions = $workspace . 'sessions';
    $attempts = $base . 'attempts';
    foreach ($production ? [$attempts] : [$sessions, $attempts] as $folder) {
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
        cbt_show_login($route, $api, $nonce, $salt, '', $result);
        return;
    }
    $action = $method === 'POST' ? ($_POST['action'] ?? '') : '';
    if ($production) {
        // Both grants die with the dashboard session. Each tool has its own
        // CSRF token, credential version and expiry, including during unlock.
        $_SESSION['tools'][$route] ??= [];
        $grant =& $_SESSION['tools'][$route];
        $loginAction = 'tool-login';
        $logoutAction = 'tool-logout';
    } else {
        session_name($page['cookie']);
        session_cache_limiter('');
        // Login rotates the ID. Later visits must not renew the one-day cookie.
        session_set_cookie_params(['lifetime' => $action === 'login' ? ROSSI_CBT_SECONDS : 0, 'path' => $route,
            'secure' => $secure, 'httponly' => true, 'samesite' => 'Strict']);
        if (!session_start(['save_path' => $sessions, 'use_strict_mode' => 1, 'use_only_cookies' => 1,
            'gc_maxlifetime' => ROSSI_CBT_SECONDS])) {
            cbt_stop(503);
        }
        $grant =& $_SESSION;
        $loginAction = 'login';
        $logoutAction = 'logout';
    }
    $now = time();
    if (isset($grant['expires']) && ($now >= $grant['expires'] || ($grant['version'] ?? null) !== $version)) {
        cbt_end_session($route);
        cbt_redirect($route);
    }
    $csrf = $grant['csrf'] ??= bin2hex(random_bytes(32));
    $validToken = is_string($_POST['csrf'] ?? null) && hash_equals($csrf, $_POST['csrf']);
    $login = $method === 'POST' && ($action === $loginAction || array_key_exists('cbt_key', $_POST));
    if ($method === 'POST' && !$validToken && (!$login || isset($grant['expires']))) {
        cbt_stop(403);
    }
    if ($action === $logoutAction) {
        cbt_end_session($route);
        cbt_redirect($route);
    }
    if ($action === 'download' || ($production && $method === 'POST' && $action !== $loginAction)) {
        cbt_stop(403);
    }
    $active = isset($grant['expires']) && $grant['version'] === $version;
    if ($active) {
        $ttl = $grant['expires'] - $now;
        session_write_close();
        $digest = $page['digest'];
        $html = cbt_private_read($workspace . $digest . '.html', 512 * 1024);
        if (!hash_equals($digest, hash('sha256', $html))) {
            cbt_stop(503);
        }
        if ($api) {
            // The verified private page sends requests from the browser directly.
            header($policy . "'self' https: http:");
            header('X-Rossi-Workspace: api');
        } elseif ($route !== '/cbt/ai-tc/') {
            // Only the signed-in editor may reach its user-started local reader.
            header($policy . "http://127.0.0.1:8914/rossi-screen/v1");
        }
        echo strtr($html, ['@@NONCE@@' => $nonce, '@@CSRF@@' => $csrf, '@@TTL@@' => (string) $ttl]);
        return;
    }

    if ($login) {
        $key = $_POST['cbt_key'] ?? null;
        $valid = $action === $loginAction && $validToken && is_string($key) && preg_match('/\A[a-f0-9]{64}\z/', $key);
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
        $grant = ['csrf' => bin2hex(random_bytes(32)), 'version' => $version,
            'expires' => time() + ($production ? ROSSI_SESSION_SECONDS : ROSSI_CBT_SECONDS)];
        cbt_redirect($route);
    }
    session_write_close();
    cbt_show_login($route, $api, $nonce, $salt, $csrf, $result);
}

function cbt_show_login(string $route, bool $api, string $nonce, string $salt, string $csrf, array $result): void
{
    $page = ROSSI_CBT_PAGES[$route];
    $production = in_array($route, ROSSI_LOCKED_TOOLS, true);
    $status = $result['status'];
    $blocked = in_array($status, ['blocked', 'permanently-blocked'], true);
    $error = '';
    if ($status === 'permanently-blocked') {
        http_response_code(403);
        $error = '이 IP의 도구 접근이 영구 차단되었습니다. 해제하려면 관리자에게 문의해 주세요.';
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
