<?php
declare(strict_types=1);

function rossi_private_dir(): string
{
    // Shared hosts may omit HOME or set it to the PHP worker's home.
    // Both public_html/app and public_html/<domain>/app use the account's home.
    $webRoot = strpos(__DIR__, '/public_html/');
    if ($webRoot !== false) {
        $outside = substr(__DIR__, 0, $webRoot) . '/.rossi-tools';
        $root = dirname(__DIR__);
        $inside = $root . '/.rossi-tools';
        // Never move an existing installation or create a private directory under the web root.
        if (basename($root) !== 'public_html' || @is_dir($outside) || !@is_dir($inside)) {
            return $outside;
        }

        // Only an explicitly provisioned, owner-only directory may be used on restricted hosts.
        // An HTTP request header cannot set this mod_rewrite environment variable.
        $rule = $inside . '/.htaccess';
        $protected = ($_SERVER['ROSSI_PRIVATE_GUARD'] ?? getenv('ROSSI_PRIVATE_GUARD')) === '1';
        if (!$protected || is_link($inside) || is_link($rule)
            || (@fileperms($inside) & 0777) !== 0700 || (@fileperms($rule) & 0777) !== 0600
            || @fileowner($inside) !== fileowner(__FILE__) || @fileowner($rule) !== fileowner(__FILE__)
            || @file_get_contents($rule, false, null, 0, 128) !== "RewriteEngine On\nRewriteRule ^ - [F,L]\nRequire all denied\n"
            || !is_writable($inside)) {
            if (PHP_SAPI === 'cli') {
                throw new RuntimeException('보호 디렉터리 설정을 확인하세요.');
            }
            http_response_code(503);
            exit('Storage unavailable.');
        }
        return $inside;
    }

    $home = getenv('HOME');
    if (!is_string($home) || $home === '' || $home[0] !== '/') {
        throw new RuntimeException('호스팅 계정의 홈 디렉터리를 확인할 수 없습니다.');
    }

    return rtrim($home, '/') . '/.rossi-tools';
}
