<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$home = getenv('HOME');
if (!is_string($home) || $home === '') {
    fwrite(STDERR, "HOME 경로를 확인할 수 없습니다.\n");
    exit(1);
}

require_once __DIR__ . '/password-input.php';
$password = rossi_prompt_password('추가할 사이트 비밀번호  ');

$directory = rtrim($home, '/') . '/.rossi-tools';
$destination = $directory . '/security.php';
if (!is_file($destination)) {
    fwrite(STDERR, "기존 보안 설정이 없습니다. 먼저 set-password.php를 실행하세요.\n");
    exit(1);
}

$config = require $destination;
if (!is_array($config)) {
    fwrite(STDERR, "기존 보안 설정을 읽을 수 없습니다.\n");
    exit(1);
}

require_once __DIR__ . '/../app/auth.php';
$hashes = rossi_password_hashes($config);
if (rossi_password_matches($password, $hashes)) {
    fwrite(STDERR, "이미 사용 중인 비밀번호입니다.\n");
    exit(1);
}
if ($hashes === []) {
    fwrite(STDERR, "기존 비밀번호 해시를 읽을 수 없습니다.\n");
    exit(1);
}

$hashes[] = password_hash($password, PASSWORD_DEFAULT);
$contents = "<?php\nreturn ['password_hashes' => " . var_export(array_values($hashes), true) . "];\n";
$temporary = tempnam($directory, '.security-');
if ($temporary === false || file_put_contents($temporary, $contents, LOCK_EX) === false) {
    fwrite(STDERR, "보안 설정을 저장할 수 없습니다.\n");
    exit(1);
}

chmod($temporary, 0600);
if (!rename($temporary, $destination)) {
    @unlink($temporary);
    fwrite(STDERR, "보안 설정을 적용할 수 없습니다.\n");
    exit(1);
}

fwrite(STDOUT, "추가 사이트 비밀번호가 설정되었습니다. 기존 비밀번호도 계속 사용할 수 있습니다.\n");
