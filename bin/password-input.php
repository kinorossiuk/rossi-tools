<?php
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

function rossi_read_hidden(string $prompt): string
{
    $settings = trim((string) shell_exec('stty -g'));
    if ($settings === '' || !stream_isatty(STDIN)) {
        throw new RuntimeException('비공개 터미널에서 실행하세요.');
    }
    exec('stty -echo', $output, $status);
    if ($status !== 0) {
        throw new RuntimeException('터미널 입력을 안전하게 숨길 수 없습니다.');
    }
    try {
        fwrite(STDOUT, $prompt);
        $line = fgets(STDIN);
        if ($line === false) {
            throw new RuntimeException('입력을 취소했습니다.');
        }
        return rtrim($line, "\r\n");
    } finally {
        shell_exec('stty ' . escapeshellarg($settings));
        fwrite(STDOUT, "\n");
    }
}

function rossi_new_password_error(string $password): ?string
{
    if (!preg_match('//u', $password) || preg_match('/\p{Cc}/u', $password)) {
        return '제어 문자를 제외한 UTF-8 문자로 입력하세요.';
    }
    $trimmed = preg_replace('/^\s+|\s+$/u', '', $password);
    if (preg_match_all('/./us', $trimmed) < 15) {
        return '양 끝의 공백을 제외하고 15자 이상으로 입력하세요.';
    }
    if (PASSWORD_DEFAULT === PASSWORD_BCRYPT && strlen($password) > 72) {
        return '현재 서버의 비밀번호는 UTF-8 기준 72바이트 이내여야 합니다.';
    }
    if (preg_match('/^(.{1,8})\1+$/usD', $trimmed)
        || preg_match('/^(?:password|qwerty|administrator|rossi[ ._-]?tools|rossiuk(?:\.xyz)?)[\d!@#$._-]*$/iD', $trimmed)
        || preg_match('/^(?:1234567890|0123456789){1,2}\d{5,10}$/D', $trimmed)) {
        return '쉽게 추측할 수 있는 비밀번호입니다. 다른 문구를 사용하세요.';
    }
    return null;
}

function rossi_prompt_password(string $prompt): string
{
    try {
        $password = rossi_read_hidden($prompt);
        $error = rossi_new_password_error($password);
        if ($error !== null) {
            throw new RuntimeException($error);
        }
        if (!hash_equals($password, rossi_read_hidden('비밀번호 확인  '))) {
            throw new RuntimeException('비밀번호가 일치하지 않습니다.');
        }
        return $password;
    } catch (RuntimeException $error) {
        fwrite(STDERR, $error->getMessage() . "\n");
        exit(1);
    }
}
