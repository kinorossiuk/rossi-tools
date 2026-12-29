<?php
declare(strict_types=1);

const ROSSI_MAX_ATTEMPTS = 5;
const ROSSI_ATTEMPT_WINDOW = 900;
const ROSSI_BURST_LIMIT = 4;
const ROSSI_BURST_WINDOW = 3;
const ROSSI_INVALID_LIMIT = 10;
const ROSSI_INVALID_WINDOW = 60;
const ROSSI_BLOCK_SECONDS = 1800;
const ROSSI_MAX_LOCKOUTS = 3;
const ROSSI_LOCKOUT_WINDOW = 604800;
const ROSSI_MAX_PROBES = 2;
const ROSSI_PROBE_WINDOW = 600;

// Each login has its own directory. Never use client-supplied forwarding headers.
function rossi_attempt_path(string $directory, string $address): ?string
{
    $packed = @inet_pton($address);
    if ($packed === false) {
        return null;
    }
    if (strlen($packed) === 16 && substr($packed, 0, 12) === str_repeat("\0", 10) . "\xff\xff") {
        $packed = substr($packed, 12);
    }
    return $directory . '/' . hash('sha256', inet_ntop($packed)) . '.json';
}

// The lock must survive both atomic replacement and removal of the state file.
function rossi_with_attempt_lock(string $path, callable $operation): ?array
{
    $lockPath = substr($path, 0, -5) . '.lock';
    if (is_link($lockPath)) {
        return null;
    }
    $mask = umask(0077);
    $lock = @fopen($lockPath, 'c');
    umask($mask);
    if (!$lock) {
        return null;
    }
    try {
        if (!flock($lock, LOCK_EX)) {
            return null;
        }
        clearstatcache(true, $path);
        return $operation();
    } finally {
        fclose($lock);
    }
}

function rossi_read_attempt(string $path): ?array
{
    if (is_link($path)) {
        return null;
    }
    if (!file_exists($path)) {
        return [];
    }
    if (!is_file($path)) {
        return null;
    }
    $raw = @file_get_contents($path, false, null, 0, 8193);
    if ($raw === false || strlen($raw) > 8192) {
        return null;
    }
    $state = json_decode($raw, true);
    if (!is_array($state)) {
        return null;
    }
    foreach (['failures', 'invalid_requests', 'lockouts', 'probes'] as $name) {
        if (array_key_exists($name, $state)
            && (!is_array($state[$name]) || array_filter($state[$name], 'is_int') !== $state[$name])) {
            return null;
        }
    }
    return $state;
}

// Only the lock holder writes. GET requests see either the old or the complete new record.
function rossi_store_attempt(string $path, array $state): ?array
{
    if (!$state) {
        return !file_exists($path) || @unlink($path) ? [] : null;
    }
    $data = json_encode($state);
    if ($data === false) {
        return null;
    }
    $temporary = $path . '.' . bin2hex(random_bytes(12)) . '.tmp';
    $mask = umask(0077);
    $file = @fopen($temporary, 'xb');
    umask($mask);
    if (!$file) {
        return null;
    }
    $ok = @fwrite($file, $data) === strlen($data) && @fflush($file);
    $closed = @fclose($file);
    if (!$ok || !$closed || !@chmod($temporary, 0600) || !@rename($temporary, $path)) {
        @unlink($temporary);
        return null;
    }
    return $state;
}

function rossi_recent(array $times, int $now, int $seconds): array
{
    return array_values(array_filter($times, static fn(int $at): bool => $at > $now - $seconds));
}

// Keep the counters readable by an older release during a rolling deployment.
function rossi_attempt_windows(array $state, int $now): array
{
    foreach ([
        ['failures', 'count', 'window_started', ROSSI_MAX_ATTEMPTS, ROSSI_ATTEMPT_WINDOW],
        ['lockouts', 'lockout_count', 'lockout_window_started', ROSSI_MAX_LOCKOUTS, ROSSI_LOCKOUT_WINDOW],
        ['probes', 'probe_count', 'probe_window_started', ROSSI_MAX_PROBES, ROSSI_PROBE_WINDOW],
    ] as [$name, $count, $start, $limit, $seconds]) {
        // A legacy fixed-window record has only the time of its first event.
        $times = $state[$name] ?? array_fill(0, min($limit, max(0, (int) ($state[$count] ?? 0))),
            (int) ($state[$start] ?? 0));
        $state[$name] = array_slice(rossi_recent($times, $now, $seconds), -$limit);
        $state[$count] = count($state[$name]);
        $state[$start] = $state[$name][0] ?? 0;
    }
    $state['invalid_requests'] = rossi_recent($state['invalid_requests'] ?? [], $now, ROSSI_INVALID_WINDOW);
    $state['blocked_until'] = (int) ($state['blocked_until'] ?? 0);
    $state['permanently_blocked'] = !empty($state['permanently_blocked']);
    unset($state['last_probe']); // Never retain request targets or query strings.
    return $state;
}

function rossi_record_failure(string $path, int $now, ?array $state = null, bool $invalid = false): ?array
{
    // The previous CBT controller also holds this IP's lock when calling with two arguments.
    $state ??= rossi_read_attempt($path);
    if ($state === null) {
        return null;
    }
    $state = rossi_attempt_windows($state, $now);
    if ($state['permanently_blocked'] || $state['blocked_until'] > $now) {
        return $state;
    }
    $state[$invalid ? 'invalid_requests' : 'failures'][] = $now;
    $reason = null;
    if (count(rossi_recent($state['failures'], $now, ROSSI_BURST_WINDOW)) >= ROSSI_BURST_LIMIT) {
        $reason = 'burst';
    } elseif (count($state['invalid_requests']) >= ROSSI_INVALID_LIMIT) {
        $reason = 'invalid';
    } elseif (count($state['failures']) >= ROSSI_MAX_ATTEMPTS) {
        $reason = 'password';
    }
    if ($reason !== null) {
        $state['lockouts'][] = $now;
        $state['reason'] = $reason;
        $state['permanently_blocked'] = $reason !== 'password' || count($state['lockouts']) >= ROSSI_MAX_LOCKOUTS;
        $state['blocked_until'] = $state['permanently_blocked'] ? 0 : $now + ROSSI_BLOCK_SECONDS;
    }
    $state['updated_at'] = $now;
    return rossi_store_attempt($path, rossi_attempt_windows($state, $now));
}

function rossi_record_probe(string $path, int $now): ?array
{
    return rossi_with_attempt_lock($path, static function () use ($path, $now): ?array {
        $state = rossi_read_attempt($path);
        if ($state === null || !empty($state['permanently_blocked'])) {
            return $state;
        }
        $state = rossi_attempt_windows($state, $now);
        $state['probes'][] = $now;
        $state['permanently_blocked'] = count($state['probes']) >= ROSSI_MAX_PROBES;
        if ($state['permanently_blocked']) {
            $state['reason'] = 'probe';
            $state['blocked_until'] = 0;
        }
        $state['updated_at'] = $now;
        return rossi_store_attempt($path, rossi_attempt_windows($state, $now));
    });
}

function rossi_block_status(array $state, int $now): ?array
{
    if ($state['permanently_blocked']) {
        return ['status' => 'permanently-blocked'];
    }
    if ($state['blocked_until'] > $now) {
        return ['status' => 'blocked', 'blocked_seconds' => $state['blocked_until'] - $now];
    }
    return null;
}

// Read-only checks happen before session creation. Recheck under the lock on login.
function rossi_login_status(string $path): array
{
    $now = time();
    $state = rossi_read_attempt($path);
    if ($state === null) {
        return ['status' => 'storage-error'];
    }
    $state = rossi_attempt_windows($state, $now);
    return rossi_block_status($state, $now)
        ?? ['status' => 'login', 'remaining' => ROSSI_MAX_ATTEMPTS - $state['count']];
}

// Check, verify and persist under one lock, even across different browser sessions.
function rossi_check_login(string $path, bool $validForm, callable $verify): array
{
    return rossi_with_attempt_lock($path, static function () use ($path, $validForm, $verify): ?array {
        $now = time();
        $state = rossi_read_attempt($path);
        if ($state === null) {
            return null;
        }
        $state = rossi_attempt_windows($state, $now);
        $block = rossi_block_status($state, $now);
        if ($block !== null) {
            return $block;
        }
        if ($validForm && $verify()) {
            // A valid password resets ordinary mistakes, not previous bans or protected-path events.
            $state['failures'] = $state['invalid_requests'] = [];
            $state['blocked_until'] = 0;
            $state['updated_at'] = $now;
            $keep = $state['lockouts'] || $state['probes'];
            return rossi_store_attempt($path, $keep ? rossi_attempt_windows($state, $now) : []) === null
                ? null : ['status' => 'accepted'];
        }
        $state = rossi_record_failure($path, $now, $state, !$validForm);
        if ($state === null) {
            return null;
        }
        return rossi_block_status($state, $now) ?? [
            'status' => $validForm ? 'wrong' : 'invalid',
            'remaining' => ROSSI_MAX_ATTEMPTS - $state['count'],
        ];
    }) ?? ['status' => 'storage-error'];
}
