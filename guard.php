<?php
declare(strict_types=1);

require __DIR__ . '/app/auth.php';

header('Content-Type: text/plain; charset=UTF-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
http_response_code(403);

$securityDir = rossi_security_dir();
$attemptDir = $securityDir . '/attempts';
if (is_link($attemptDir) || (!is_dir($attemptDir) && !@mkdir($attemptDir, 0700, true) && !is_dir($attemptDir))) {
    exit("Forbidden\n");
}

$attemptPath = rossi_attempt_path($attemptDir, $_SERVER['REMOTE_ADDR'] ?? '');
if ($attemptPath !== null) {
    rossi_record_probe($attemptPath, time());
}

exit("Forbidden\n");
