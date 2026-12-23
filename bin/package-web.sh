#!/bin/sh
set -eu

cd "$(dirname "$0")/.."
commit=$(git rev-parse --verify --end-of-options "${1:-HEAD}^{commit}")
mkdir -p tmp
output="tmp/rossiuk.xyz-$(git rev-parse --short "$commit").zip"
# Package only committed runtime files. Private state is managed on the host.
git archive --format=zip --prefix=public_html/ --output="$output" "$commit" -- \
    .htaccess index.php guard.php short.php short-links.php cron.php \
    'app/*.php' 'tools/*.php' 'static/*.css' 'static/*.js' \
    'static/*.mp4' 'static/portraits/*.png' 'static/vendor/*.ppt'
printf '%s\n' "$output"
