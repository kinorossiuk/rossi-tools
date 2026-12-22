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

# Restricted shared hosting requires explicit opt-in and both Apache and Unix protection.
root="$work/user/public_html"
storage="$root/.rossi-tools"
mkdir -m 700 "$storage"
cp bin/protected-storage.htaccess "$storage/.htaccess"
chmod 600 "$storage/.htaccess"
check_storage() {
    ROSSI_PRIVATE_GUARD="$1" "${PHP_BIN:-php}" -r '
        require $argv[1] . "/app/private-dir.php";
        try {
            $actual = rossi_private_dir();
        } catch (RuntimeException $e) {
            $actual = "denied";
        }
        if ($actual !== $argv[2]) {
            throw new RuntimeException("Unexpected protected storage decision");
        }
    ' "$root" "$2"
}
check_storage "" denied
check_storage 1 "$storage"
chmod 755 "$storage"
check_storage 1 denied
chmod 700 "$storage"
chmod 644 "$storage/.htaccess"
check_storage 1 denied
chmod 600 "$storage/.htaccess"
printf 'Require all granted\n' > "$storage/.htaccess"
check_storage 1 denied
mkdir -m 700 "$work/user/.rossi-tools"
check_storage 1 "$work/user/.rossi-tools"
printf 'OK restricted storage and existing account preference\n'
