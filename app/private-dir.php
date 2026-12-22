<?php
declare(strict_types=1);

function rossi_private_dir(): string
{
    // Shared hosts may omit HOME or set it to the PHP worker's home.
    // Both public_html/app and public_html/<domain>/app use the account's home.
    $webRoot = strpos(__DIR__, '/public_html/');
    if ($webRoot !== false) {
        return substr(__DIR__, 0, $webRoot) . '/.rossi-tools';
    }

    $home = getenv('HOME');
    if (!is_string($home) || $home === '' || $home[0] !== '/') {
        throw new RuntimeException('호스팅 계정의 홈 디렉터리를 확인할 수 없습니다.');
    }

    return rtrim($home, '/') . '/.rossi-tools';
}
