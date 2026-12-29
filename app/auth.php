<?php
declare(strict_types=1);

require_once __DIR__ . '/private-dir.php';
require_once __DIR__ . '/attempts.php';

const ROSSI_SESSION_SECONDS = 43200;
const ROSSI_TOOL_AUTOMATION_PATH = '/tools/automation/';
const ROSSI_TOOL_API_PATH = '/tools/api/';
const ROSSI_LOCKED_TOOLS = [ROSSI_TOOL_AUTOMATION_PATH, ROSSI_TOOL_API_PATH];

function rossi_security_dir(): string
{
    $configured = getenv('ROSSI_TOOLS_SECURITY_DIR');
    if (is_string($configured) && $configured !== '') {
        return rtrim($configured, '/');
    }

    return rossi_private_dir();
}

// Browsers can send Origin: null with a no-referrer policy. The session token is still required.
function rossi_login_origin_allowed(bool $secure): bool
{
    $origin = $secure ? 'https://rossiuk.xyz' : 'http://' . ($_SERVER['HTTP_HOST'] ?? '');
    return ($_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin') === 'same-origin'
        && in_array($_SERVER['HTTP_ORIGIN'] ?? '', ['', 'null', $origin], true);
}

function rossi_password_hashes(array $config): array
{
    $hashes = $config['password_hashes'] ?? [];
    if (!is_array($hashes)) {
        $hashes = [];
    }
    $hashes[] = $config['password_hash'] ?? null; // Legacy single-password settings.
    return array_values(array_unique(array_filter($hashes, static fn($hash): bool =>
        is_string($hash) && !empty(password_get_info($hash)['algo']))));
}

function rossi_password_matches(string $password, array $hashes): bool
{
    $matches = false;
    foreach ($hashes as $hash) {
        // Reject a truncated bcrypt comparison. Always check every configured hash.
        $fits = password_get_info($hash)['algo'] !== PASSWORD_BCRYPT || strlen($password) <= 72;
        $matches = (password_verify($fits ? $password : '', $hash) && $fits) || $matches;
    }
    return $matches;
}

function rossi_page_policy(string $nonce, string $view = 'page', bool $allowForms = true): void
{
    // Only authenticated tool panels can be embedded, and only by this origin.
    $ancestors = $view === 'panel' ? "'self'" : "'none'";
    $frames = $view === 'split' ? "'self' https:" : "'none'";
    $forms = $allowForms ? "'self'" : "'none'";
    header("Content-Security-Policy: default-src 'self'; style-src 'self' 'nonce-{$nonce}'; img-src 'self' data: blob:; form-action {$forms}; frame-src {$frames}; frame-ancestors {$ancestors}; base-uri 'none'");
    header('X-Frame-Options: ' . ($view === 'panel' ? 'SAMEORIGIN' : 'DENY'));
}

function rossi_auth_gate(bool $returnToSplit = false, string $toolRoute = ''): array
{
    // Only fixed, same-site destinations. The layout stays in the browser.
    $destination = in_array($toolRoute, ROSSI_LOCKED_TOOLS, true) ? $toolRoute : ($returnToSplit ? '/tools/split/' : '/');
    $nonce = bin2hex(random_bytes(16));
    rossi_page_policy($nonce);
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: no-referrer');
    header('Permissions-Policy: camera=(), microphone=(), geolocation=()');
    header('Cache-Control: no-store, private');

    $securityDir = rossi_security_dir();
    $configPath = $securityDir . '/security.php';
    if (!is_file($configPath)) {
        http_response_code(503);
        return ['status' => 'setup', 'nonce' => $nonce];
    }

    $config = require $configPath;
    $passwordHashes = is_array($config) ? rossi_password_hashes($config) : [];
    if ($passwordHashes === []) {
        http_response_code(503);
        return ['status' => 'setup', 'nonce' => $nonce];
    }

    $attemptDir = $securityDir . '/attempts';
    $path = rossi_attempt_path($attemptDir, $_SERVER['REMOTE_ADDR'] ?? '');
    if ($path === null || (!is_dir($attemptDir) && !@mkdir($attemptDir, 0700, true) && !is_dir($attemptDir))
        || is_link($attemptDir) || !is_readable($attemptDir) || !is_writable($attemptDir)) {
        http_response_code(503);
        return ['status' => 'storage-error', 'nonce' => $nonce];
    }

    $result = rossi_login_status($path);
    if (in_array($result['status'], ['storage-error', 'permanently-blocked'], true)) {
        http_response_code($result['status'] === 'storage-error' ? 503 : 403);
        return $result + ['nonce' => $nonce];
    }

    $sessionDir = $securityDir . '/sessions';
    if (!is_dir($sessionDir) && !@mkdir($sessionDir, 0700, true) && !is_dir($sessionDir)) {
        http_response_code(503);
        return ['status' => 'storage-error', 'nonce' => $nonce];
    }
    if (is_link($sessionDir) || !is_writable($sessionDir)
        || ((@fileperms($sessionDir) & 0777) !== 0700 && !@chmod($sessionDir, 0700))) {
        http_response_code(503);
        return ['status' => 'storage-error', 'nonce' => $nonce];
    }
    if (ini_set('session.save_path', $sessionDir) === false || ini_set('session.gc_maxlifetime', (string) ROSSI_SESSION_SECONDS) === false) {
        http_response_code(503);
        return ['status' => 'storage-error', 'nonce' => $nonce];
    }

    $secure = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off');
    session_name('ROSSITOOLSSESSID');
    session_set_cookie_params([
        'lifetime' => ROSSI_SESSION_SECONDS,
        'path' => '/',
        'secure' => $secure,
        'httponly' => true,
        'samesite' => 'Strict',
    ]);
    if (!session_start(['use_strict_mode' => 1, 'use_only_cookies' => 1])) {
        http_response_code(503);
        return ['status' => 'storage-error', 'nonce' => $nonce];
    }

    if (!isset($_SESSION['csrf'])) {
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
    }

    $now = time();
    $version = hash('sha256', implode("\n", $passwordHashes));
    $authenticated = !empty($_SESSION['authenticated']);
    $lastActivity = (int) ($_SESSION['last_activity'] ?? 0);
    if ($authenticated && ($lastActivity === 0 || $now - $lastActivity >= ROSSI_SESSION_SECONDS
        || ($_SESSION['version'] ?? null) !== $version)) {
        $_SESSION = [];
        if (!session_regenerate_id(true)) {
            http_response_code(503);
            return ['status' => 'storage-error', 'nonce' => $nonce];
        }
        $_SESSION['csrf'] = bin2hex(random_bytes(32));
        $authenticated = false;
    }

    $post = ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST';
    $action = $post ? ($_POST['action'] ?? '') : '';
    $csrf = (string) $_SESSION['csrf'];
    $validToken = is_string($_POST['csrf'] ?? null) && hash_equals($csrf, $_POST['csrf']);
    $login = $post && ($action === 'login' || array_key_exists('password', $_POST));
    if (($login || $action === 'logout') && !rossi_login_origin_allowed($secure)) {
        http_response_code(403);
        return ['status' => 'login', 'nonce' => $nonce, 'csrf' => $csrf,
            'error' => '요청을 확인할 수 없습니다. 페이지를 새로고침해 주세요.'];
    }
    if ($action === 'logout' && $authenticated && $validToken) {
        $_SESSION = [];
        session_destroy();
        header('Location: ' . $destination, true, 303);
        exit;
    }

    if (!$authenticated && $login) {
        $password = $_POST['password'] ?? null;
        $valid = $action === 'login' && $validToken && is_string($password) && $password !== ''
            && strlen($password) <= 4096 && !str_contains($password, "\0") && preg_match('//u', $password);
        $result = rossi_check_login($path, $valid,
            static fn(): bool => rossi_password_matches($password, $passwordHashes));
        $status = $result['status'];
        if ($status === 'storage-error' || $status === 'permanently-blocked') {
            http_response_code($status === 'storage-error' ? 503 : 403);
            return $result + ['nonce' => $nonce];
        }
    }
    $status = $result['status'];
    if ($authenticated) {
        $_SESSION['last_activity'] = $now;
        return ['status' => 'authenticated', 'nonce' => $nonce, 'csrf' => $csrf];
    }
    if ($status === 'accepted') {
        if (!session_regenerate_id(true)) {
            http_response_code(503);
            return ['status' => 'storage-error', 'nonce' => $nonce];
        }
        $_SESSION = ['authenticated' => true, 'version' => $version,
            'last_activity' => $now, 'csrf' => bin2hex(random_bytes(32))];
        header('Location: ' . $destination, true, 303);
        exit;
    }
    if ($status === 'blocked') {
        http_response_code(429);
        header('Retry-After: ' . $result['blocked_seconds']);
        return $result + ['nonce' => $nonce];
    }

    $error = '';
    if ($status === 'invalid') {
        http_response_code(403);
        $error = '요청이 만료되었습니다. 페이지를 새로고침해 주세요.';
    } elseif ($status === 'wrong') {
        http_response_code(401);
        $error = '비밀번호가 올바르지 않습니다.';
    }
    return ['status' => 'login', 'nonce' => $nonce, 'csrf' => $csrf,
        'error' => $error, 'remaining' => $result['remaining']];
}
