#!/usr/bin/env bash
# Tests of `deploy/staging/staging.sh deploy` (run by scripts/verify.d/M00.sh): which version is
# recorded as running and which images are kept, also after a deploy that failed. Everything runs in
# a temporary clone with stand-ins for docker, pnpm and curl.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2
SCRIPT="$PWD/deploy/staging/staging.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
export IMAGES="$TMP/images" REGISTRY="$TMP/registry" UNHEALTHY="$TMP/unhealthy" WCR_IMAGE_REPO=example.test/app
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
fail=0

mkdir -p "$TMP/bin" "$TMP/origin/deploy/staging"
cat > "$TMP/bin/docker" <<'EOF'
#!/usr/bin/env bash
case "$1 ${2:-}" in
  "pull -q") grep -qxF "$3" "$REGISTRY" || exit 1; grep -qxF "$3" "$IMAGES" || echo "$3" >> "$IMAGES" ;;
  "image ls") cat "$IMAGES" ;;
  "image rm") grep -vxF "$3" "$IMAGES" > "$IMAGES.new"; mv "$IMAGES.new" "$IMAGES" ;;
esac
EOF
printf '#!/bin/sh\n[ ! -e "$UNHEALTHY" ]\n' > "$TMP/bin/curl"
printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/pnpm"
cp "$TMP/bin/pnpm" "$TMP/bin/sleep"
chmod +x "$TMP/bin/"*
export PATH="$TMP/bin:$PATH"

g() { git -C "$TMP/origin" -c user.name=test -c user.email=test@example.test "$@"; }
g init -q -b main
cp "$SCRIPT" "$TMP/origin/deploy/staging/staging.sh"
touch "$TMP/origin/deploy/staging/Caddyfile" "$TMP/origin/deploy/staging/compose.staging.yml"
printf '.env\n.staging/\n' > "$TMP/origin/.gitignore"
g add -A
commit() { g commit -q --allow-empty -m "$1"; g rev-parse HEAD; }
A="$(commit A)"; B="$(commit B)"; C="$(commit C)"; D="$(commit D)"
OLDER=0000000000000000000000000000000000000000
git clone -q "$TMP/origin" "$TMP/server"
cd "$TMP/server" || exit 2

img() { echo "$WCR_IMAGE_REPO:sha-$1"; }
built() { img "$1" >> "$REGISTRY"; }
deploy() { deploy/staging/staging.sh deploy "$1" > "$TMP/out" 2>&1; }
check() { # check <what> <got> <expected>
  if [ "$2" != "$3" ]; then echo "FAIL staging deploy: $1: got [$2], expected [$3]"; sed 's/^/  | /' "$TMP/out"; fail=1; fi
}
version() { sed -n 's/^WCR_IMAGE=//p' .env; }
kept() { sort "$IMAGES" | tr '\n' ' '; }
both() { printf '%s\n' "$(img "$1")" "$(img "$2")" | sort | tr '\n' ' '; }

# A server set up before .staging/healthy-image existed: A runs, an older version is the previous one.
mkdir .staging; echo x > .staging/auth.caddy
printf 'WCR_IMAGE=%s\n' "$(img "$A")" > .env
git checkout -q "$A"
built "$A"; { img "$A"; img "$OLDER"; } > "$IMAGES"
img "$OLDER" > .staging/previous-image

deploy "$B"; check "image not built yet: refused" "$?" 1
check "image not built yet: version" "$(version)" "$(img "$A")"
check "image not built yet: code" "$(git rev-parse HEAD)" "$A"
built "$B"
deploy "$B"; check "retry: passes" "$?" 0
check "retry: version" "$(version)" "$(img "$B")"
check "retry: keeps the version that was running" "$(kept)" "$(both "$A" "$B")"

built "$C"; touch "$UNHEALTHY"
deploy "$C"; check "not healthy: refused" "$?" 1
deploy/staging/staging.sh prune-images > "$TMP/out" 2>&1
check "not healthy: prune-images keeps the last healthy version" "$(grep -cxF "$(img "$B")" "$IMAGES")" 1
rm "$UNHEALTHY"
built "$D"
deploy "$D"; check "fix after an unhealthy version: passes" "$?" 0
check "fix after an unhealthy version: keeps the last healthy one" "$(kept)" "$(both "$B" "$D")"
deploy "$D"; check "same version again: passes" "$?" 0
check "same version again: keeps both" "$(kept)" "$(both "$B" "$D")"
deploy "$B"; check "rollback: passes" "$?" 0
check "rollback: version" "$(version)" "$(img "$B")"
check "rollback: keeps both" "$(kept)" "$(both "$B" "$D")"

[ "$fail" = 0 ] && echo "ok   deploy/staging/staging.sh deploy"
exit "$fail"
