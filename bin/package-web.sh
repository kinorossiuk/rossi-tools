#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
commit=$(git rev-parse --verify --end-of-options "${1:-HEAD}^{commit}")
mkdir -p tmp
output="tmp/rossiuk.xyz-$(git rev-parse --short "$commit").zip"
archive=$(mktemp tmp/rossi-package.XXXXXXXX)
trap 'rm -f -- "$archive"' EXIT
# Package only committed runtime files. Private state is managed on the host.
git archive --format=zip --prefix=public_html/ --output="$archive" "$commit" -- \
    .htaccess index.php guard.php short.php short-links.php cron.php \
    'app/*.php' 'tools/*.php' 'static/*.css' 'static/*.js' \
    'static/*.mp4' 'static/portraits/*.png' 'static/vendor/*.ppt'
python3 -IB bin/deploy_iwinv.py --check-package "$archive" "$commit"
mv -- "$archive" "$output"
printf '%s\n' "$output"
