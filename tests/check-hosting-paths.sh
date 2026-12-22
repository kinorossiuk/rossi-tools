#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
unset ROSSI_TOOLS_SECURITY_DIR

for layout in public_html public_html/rossiuk.xyz repositories/rossi; do
    root="$work/user/$layout"
    mkdir -p "$root/app"
    cp app/*.php "$root/app/"
    for home in "$work/user" "$work/worker" ""; do
        if [ "$layout" = repositories/rossi ] && [ "$home" != "$work/user" ]; then
            continue
        fi
        HOME="$home" "${PHP_BIN:-php}" -r '
            require $argv[1] . "/app/short-links.php";
            require $argv[1] . "/app/sms.php";
            require $argv[1] . "/app/cron-scheduler.php";
            foreach ([rossi_security_dir(), rossi_short_links_paths()["directory"],
                      rossi_sms_security_dir(), rossi_cron_private_dir()] as $actual) {
                if ($actual !== $argv[2]) {
                    throw new RuntimeException("Unexpected private directory: " . $actual);
                }
            }
        ' "$root" "$work/user/.rossi-tools"
    done
    printf 'OK %s\n' "$layout"
done
