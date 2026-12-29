<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../app/auth.php';

$folders = ['real' => 'attempts', 'api' => 'cbt-api-attempts', 'automation' => 'cbt-attempts'];
$scope = $argv[2] ?? 'real';
if (!in_array($argc, [2, 3], true) || !isset($folders[$scope])) {
    fwrite(STDERR, "사용법: php bin/unblock-ip.php <IP주소> [real|api|automation]\n");
    exit(1);
}

$ip = trim((string) $argv[1]);
if (filter_var($ip, FILTER_VALIDATE_IP) === false) {
    fwrite(STDERR, "올바른 IPv4 또는 IPv6 주소를 입력해 주세요.\n");
    exit(1);
}

$dir = rossi_security_dir() . '/' . $folders[$scope];
$path = rossi_attempt_path($dir, $ip);
if ($path === null || is_link($dir) || is_link($path)) {
    fwrite(STDERR, "차단 기록 경로를 확인하세요.\n");
    exit(1);
}

if (!is_file($path)) {
    fwrite(STDOUT, "{$scope}에 해당 IP의 차단 기록이 없습니다.\n");
    exit(0);
}

if (rossi_with_attempt_lock($path, static fn() => rossi_store_attempt($path, [])) === null) {
    fwrite(STDERR, "차단 기록을 삭제할 수 없습니다.\n");
    exit(1);
}

fwrite(STDOUT, "{$scope}에서 해당 IP의 로그인 실패 및 차단 기록을 해제했습니다.\n");
