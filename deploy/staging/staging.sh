#!/usr/bin/env bash
# The password-protected staging server (docs/operations/staging.md, ADR 0033). Run as `deploy`
# from the repository on the server, after deploy/staging/setup-server.sh:
#
#   deploy/staging/staging.sh init [<server-ip>]   once: .env, the site password, the address
#   deploy/staging/staging.sh deploy [<commit>]    run a version (default: the newest main)
#   deploy/staging/staging.sh seed-demo            stage 1: demo data and every kind of account
#   deploy/staging/staging.sh clean-start          stage 2: delete everything, start an empty database
#   deploy/staging/staging.sh clean-start --keep-accounts [<demo e-mail>...]
#                                                  the same, but the accounts with a real address
#                                                  (not @example.test) and the demo ones named keep
#                                                  their sign-in, 2FA and role
#   deploy/staging/staging.sh make-admin <e-mail>  an account that signed up and turned on TOTP becomes admin
#   deploy/staging/staging.sh password             change the site password
#   deploy/staging/staging.sh backup               archive now (database + files), then the off-site copy
#   deploy/staging/staging.sh install-cron         a nightly archive at 02:30 (server time)
#   deploy/staging/staging.sh demo-logins          how to sign in with the demo accounts
#   deploy/staging/staging.sh prune-images         remove old app images (deploy does it after a healthy start)
#   deploy/staging/staging.sh coming-soon on <domain>   the public coming soon page on <domain> and www.<domain>
#   deploy/staging/staging.sh coming-soon off    take that page down (this site stays as it is)
#   deploy/staging/staging.sh status | logs [<service>]
#
# It never prints a secret: passwords and keys stay in .env and .staging/ (both git-ignored, 0600).
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
ROOT="$(pwd)"
IMAGE_REPO="${WCR_IMAGE_REPO:-ghcr.io/vladimirkadanov/wingchunroots}"
CADDY_IMAGE="$(sed -nE 's/^[[:space:]]*image:[[:space:]]*(caddy:[^[:space:]]+).*/\1/p' deploy/staging/compose.staging.yml)"
COMPOSE=(docker compose -f docker-compose.yml -f deploy/staging/compose.staging.yml --profile app)

log() { printf 'staging: %s\n' "$*"; }
die() { printf 'staging: error: %s\n' "$*" >&2; exit 1; }
dc() { "${COMPOSE[@]}" "$@"; }

get_env() { [ -f .env ] && sed -n "s/^$1=//p" .env | tail -n 1 || true; }
set_env() {
  local key="$1" value="$2"
  case "$value" in *'|'* | *$'\n'*) die "unsupported character in the value of $key" ;; esac
  if grep -q "^${key}=" .env; then
    sed -i "s|^${key}=.*|${key}=${value}|" .env
  else
    printf '%s=%s\n' "$key" "$value" >> .env
  fi
}

need_env() { [ -f .env ] || die "no .env yet: run deploy/staging/staging.sh init first"; }
backup_dir() { local d; d="$(get_env BACKUP_DIR)"; printf '%s' "${d:-backups}"; }

wait_healthy() {
  local i
  for i in $(seq 1 90); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$(get_env APP_PORT | grep . || echo 3000)/healthz"; then
      log "the app answers /healthz"
      return 0
    fi
    sleep 2
  done
  dc ps -a
  dc logs --no-color --tail 80 migrate web worker
  die "the app did not become healthy in 3 minutes (logs above)"
}

write_password() {
  local user pass pass2 hash
  read -rp "Site user name [wcr]: " user
  user="${user:-wcr}"
  [[ "$user" =~ ^[A-Za-z0-9._-]+$ ]] || die "the user name may use letters, digits, . _ - only"
  read -rsp "Site password (12+ characters): " pass; echo
  read -rsp "Again: " pass2; echo
  [ "$pass" = "$pass2" ] || die "the passwords differ"
  [ "${#pass}" -ge 12 ] || die "use at least 12 characters"
  # Read from stdin, so the password is never on a command line.
  hash="$(printf '%s\n' "$pass" | docker run --rm -i "$CADDY_IMAGE" caddy hash-password --algorithm bcrypt 2>/dev/null | tail -n 1)"
  [[ "$hash" == '$2'* ]] || die "caddy hash-password did not return a bcrypt hash"
  install -d -m 0700 .staging
  umask 077
  printf 'basic_auth {\n\t%s %s\n}\n' "$user" "$hash" > .staging/auth.caddy
  log "site password saved (.staging/auth.caddy holds only its bcrypt hash)"
}

cmd_init() {
  command -v docker >/dev/null || die "Docker is missing: run deploy/staging/setup-server.sh as root first"
  docker info >/dev/null 2>&1 || die "this user cannot use Docker (log out and in again after setup-server.sh)"
  [ "$(node -v)" = "v$(tr -d ' \nv' < .nvmrc)" ] || die "Node $(cat .nvmrc) is needed (setup-server.sh installs it)"
  local ip="${1:-}" host
  if [ -z "$ip" ]; then
    ip="$(hostname -I | tr ' ' '\n' | grep -E '^[0-9]+(\.[0-9]+){3}$' \
      | grep -Ev '^(10|127|172\.(1[6-9]|2[0-9]|3[01])|192\.168)\.' | head -n 1 || true)"
  fi
  [[ "$ip" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || die "give the server's public IPv4 address: staging.sh init <ip>"
  host="${ip//./-}.sslip.io"

  if [ ! -f .env ]; then
    scripts/init-env.sh >/dev/null
    log ".env created with new random passwords and keys"
  fi
  chmod 600 .env
  set_env STAGING_HOST "$host"
  set_env APP_URL "https://${host}"
  set_env MAIL_TRANSPORT smtp
  install -d "$(backup_dir)/erasures"

  if [ ! -s .staging/auth.caddy ]; then write_password; fi

  if [ -z "$(get_env BACKUP_AGE_RECIPIENT)" ]; then
    log "archives are encrypted with age when BACKUP_AGE_RECIPIENT is set. Create the key on your PC"
    log "(age-keygen -o wcr-age-key.txt; keep that file in your password manager, never on the server)."
    read -rp "Public key (age1..., empty to skip for now): " recipient
    if [ -n "$recipient" ]; then
      [[ "$recipient" =~ ^age1[0-9a-z]+$ ]] || die "that is not an age public key"
      set_env BACKUP_AGE_RECIPIENT "$recipient"
    fi
  fi

  log "installing the dependencies of the operator commands"
  pnpm install --frozen-lockfile --silent
  log "done. The site will be https://${host} and the mailbox https://mail.${host}"
  log "next: deploy/staging/staging.sh deploy"
}

# `docker compose up` leaves Caddy alone when only its Caddyfile changed (a bind mount, and git
# replaces the file, so the container keeps the old one): recreate Caddy when the file differs from
# the one it last started with.
reload_caddy_if_changed() {
  local now before
  now="$(sha256sum deploy/staging/Caddyfile | cut -d' ' -f1)"
  before="$(cat .staging/caddyfile.sha256 2>/dev/null || true)"
  if [ "$now" != "$before" ]; then
    dc up -d --force-recreate caddy
    printf '%s\n' "$now" > .staging/caddyfile.sha256
    log "Caddy restarted with the new Caddyfile"
  fi
}

# Every deploy pulls a ~1 GB app image and nothing removed the old ones, so the disk filled up.
# After a healthy start keep the running image and the one before it (a rollback with
# `deploy <previous commit>` then needs no download) and remove the other app images. `docker image
# rm` refuses an image a container still uses, so a running or stopped container is never broken.
# Untagged layers left behind (dangling images) go too; other images (postgres, caddy, ...) stay.
prune_images() {
  local current previous healthy ref removed=0
  current="$(get_env WCR_IMAGE)"
  previous="$(cat .staging/previous-image 2>/dev/null || true)"
  # Differs from the current one only after a deploy that did not become healthy: the way back.
  healthy="$(cat .staging/healthy-image 2>/dev/null || true)"
  [ -n "$current" ] || { log "no WCR_IMAGE in .env: nothing pruned"; return 0; }
  local refs
  refs="$(docker image ls --format '{{.Repository}}:{{.Tag}}' "$IMAGE_REPO" | grep -v ':<none>$' || true)"
  # No record yet (the first deploy with this script): the newest other app image is the previous one.
  [ -n "$previous" ] || previous="$(printf '%s\n' "$refs" | grep -vxF "$current" | head -n 1 || true)"
  while read -r ref; do
    [ -n "$ref" ] || continue
    if [ "$ref" = "$current" ] || [ "$ref" = "$previous" ] || [ "$ref" = "$healthy" ]; then continue; fi
    if docker image rm "$ref" >/dev/null 2>&1; then
      removed=$((removed + 1))
    else
      log "kept ${ref##*:}: docker could not remove it (a container still uses it?)"
    fi
  done <<< "$refs"
  docker image prune -f >/dev/null
  log "removed ${removed} old app image(s); kept ${current##*:}${previous:+ and ${previous##*:}}; disk: $(df -h / | awk 'NR==2 {print $5 " used, " $4 " free"}')"
}

cmd_prune_images() {
  need_env
  prune_images
}

cmd_deploy() {
  need_env
  [ -s .staging/auth.caddy ] || die "no site password yet: run deploy/staging/staging.sh init"
  local ref="${1:-origin/main}" sha
  git fetch -q origin
  sha="$(git rev-parse --verify "${ref}^{commit}" 2>/dev/null)" || die "unknown commit: $ref"
  local image="${IMAGE_REPO}:sha-${sha}" before
  # Before anything changes: without the image, the code, .env and `status` keep the running version.
  if ! docker pull -q "$image" >/dev/null; then
    die "image ${image} not available, nothing changed: the 'staging image' workflow builds it on GitHub for every commit on main (about 10 minutes), or run it by hand for another commit"
  fi
  git -c advice.detachedHead=false checkout -q "$sha"
  log "version ${sha:0:12}"
  pnpm install --frozen-lockfile --silent
  # The last version that started healthy, not WCR_IMAGE: that one may be a deploy that failed.
  # No record yet (the first deploy with this script): WCR_IMAGE is the best answer.
  before="$(cat .staging/healthy-image 2>/dev/null || get_env WCR_IMAGE)"
  [ -z "$before" ] || printf '%s\n' "$before" > .staging/healthy-image
  set_env WCR_IMAGE "$image"
  dc pull -q --ignore-buildable 2>/dev/null || dc pull -q
  dc up -d --remove-orphans
  reload_caddy_if_changed
  wait_healthy
  if [ -n "$before" ] && [ "$before" != "$image" ]; then
    printf '%s\n' "$before" > .staging/previous-image
  fi
  printf '%s\n' "$image" > .staging/healthy-image
  prune_images
  log "running https://$(get_env STAGING_HOST)"
}

cmd_seed_demo() {
  need_env
  set_env WCR_DEMO_SIGN_IN 1
  log "loading the demo data (refused if the database holds anything that is not demo data)"
  pnpm -s db:seed
  dc up -d --force-recreate web worker
  wait_healthy
  cmd_demo_logins
}

cmd_demo_logins() {
  need_env
  cat <<EOF
staging: the demo accounts (all fictional, addresses demo-...@example.test):
staging:   the table is in docs/guides/admin-guide.bg.md, section 6, "Demo accounts"
staging:   password of every demo account: the value of E2E_PASSWORD in .env
staging:     grep '^E2E_PASSWORD=' .env
staging:   demo-admin, demo-archivist and demo-moderator also ask for an authenticator code;
staging:   add this key to the authenticator app ("enter a setup key", time based, 6 digits):
staging:     deploy/staging/staging.sh totp-key
EOF
}

cmd_totp_key() {
  need_env
  E2E_TOTP_SECRET="$(get_env E2E_TOTP_SECRET)" pnpm -s exec tsx -e \
    "import { base32Encode } from './src/server/auth/otp.ts'; console.log(base32Encode(new TextEncoder().encode(process.env.E2E_TOTP_SECRET)))"
}

# The tables an account needs to sign in as before: the account (role, account type, time zone),
# its password, its 2FA key, its sign-up consents and its notification settings. Everything else
# (profile, teachers, schools, plans, sessions, notifications) starts empty.
KEEP_ACCOUNT_TABLES=(auth_user auth_account auth_two_factor consent_record notification_preference)
# Demo accounts are left out unless named: a named one keeps demo sign-in on (only it remains).
KEEP_ACCOUNT_FILTER="email NOT LIKE '%@example.test'"

# psql as the database owner inside the postgres container, on the application database.
db_psql() {
  dc exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" exec psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$POSTGRES_USER" -d wingchunroots "$@"' psql "$@"
}

# Columns of a table, in order, without generated ones (a COPY cannot write those).
table_columns() {
  db_psql -At -c "SELECT string_agg(quote_ident(column_name), ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '$1' AND is_generated = 'NEVER' AND generation_expression IS NULL"
}

# Writes the kept accounts into directory $1: <table>.columns and <table>.copy for each table.
export_accounts() {
  local out="$1" table columns where
  for table in "${KEEP_ACCOUNT_TABLES[@]}"; do
    columns="$(table_columns "$table")"
    [ -n "$columns" ] || die "table $table not found: nothing changed"
    if [ "$table" = auth_user ]; then where="$KEEP_ACCOUNT_FILTER"; else where="user_id IN (SELECT id FROM auth_user WHERE $KEEP_ACCOUNT_FILTER)"; fi
    printf '%s\n' "$columns" > "${out}/${table}.columns"
    db_psql -c "COPY (SELECT $columns FROM $table WHERE $where) TO STDOUT" > "${out}/${table}.copy"
  done
}

# Loads what export_accounts wrote, in one transaction.
import_accounts() {
  local in="$1" table
  {
    printf 'BEGIN;\n'
    for table in "${KEEP_ACCOUNT_TABLES[@]}"; do
      printf 'COPY %s (%s) FROM STDIN;\n' "$table" "$(cat "${in}/${table}.columns")"
      cat "${in}/${table}.copy"
      printf '\\.\n'
    done
    printf 'COMMIT;\n'
  } | db_psql
}

cmd_clean_start() {
  need_env
  local confirm stamp dir aside keep="" kept="" count named="" address
  case "${1:-}" in
    "") ;;
    --keep-accounts)
      keep=1
      shift
      for address in "$@"; do
        [[ "$address" =~ ^demo-[a-z0-9._-]+@example\.test$ ]] || die "not a demo address: $address (real addresses are kept anyway)"
        named="${named:+${named},}'${address}'"
      done
      [ -z "$named" ] || KEEP_ACCOUNT_FILTER="(${KEEP_ACCOUNT_FILTER} OR email IN (${named}))"
      ;;
    *) die "usage: staging.sh clean-start [--keep-accounts [<demo e-mail>...]]" ;;
  esac
  if [ -n "$keep" ]; then
    count="$(db_psql -At -c "SELECT count(*) FROM auth_user WHERE $KEEP_ACCOUNT_FILTER")"
    cat <<EOF
staging: this DELETES every person, school, photo, plan and e-mail on this server, and every demo account
staging: not named, and starts an empty database. These $count account(s) stay: same e-mail, password,
staging: 2FA and role. They sign in again and fill in their profile from the start.
staging: A last archive is taken first and kept aside in $(backup_dir)/before-clean-<time>/.
EOF
    db_psql -At -c "SELECT '  ' || email || '  (' || role || ', ' || account_type || CASE WHEN two_factor_enabled THEN ', 2FA' ELSE '' END || ')' FROM auth_user WHERE $KEEP_ACCOUNT_FILTER ORDER BY email"
  else
    cat <<EOF
staging: this DELETES every account, person, school, photo and e-mail on this server and starts an
staging: empty database. A last archive is taken first and kept aside in $(backup_dir)/before-clean-<time>/.
EOF
  fi
  read -rp "Type DELETE EVERYTHING to continue: " confirm
  [ "$confirm" = "DELETE EVERYTHING" ] || die "nothing changed"

  dir="$(backup_dir)"
  log "last archive of the old data"
  scripts/backup-local.sh --objects || log "warning: the last archive reported a problem (see above); continuing"
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  aside="${dir}/before-clean-${stamp}"
  mkdir -p "$aside"
  if [ -n "$keep" ]; then
    # Password hashes and 2FA keys: readable by deploy only, removed once they are back in.
    kept="${aside}/kept-accounts"
    (umask 077 && mkdir -p "$kept")
    export_accounts "$kept"
    log "kept accounts saved aside: $(($(wc -l < "${kept}/auth_user.copy"))) account(s)"
  fi
  # Old archives would restore the demo data; the erasure ledger belongs to the old accounts.
  find "$dir" -mindepth 1 -maxdepth 1 ! -name 'before-clean-*' ! -name 'backup.log' -exec mv -t "$aside" {} +
  install -d "${dir}/erasures"

  if [ -n "$named" ]; then
    # A kept demo account signs in only with the switch on; the other demo accounts are gone.
    set_env WCR_DEMO_SIGN_IN 1
  else
    set_env WCR_DEMO_SIGN_IN ""
  fi
  dc down --remove-orphans
  local project volume
  project="$(sed -n 's/^name: *//p' docker-compose.yml)"
  for volume in postgres-data seaweedfs-data; do
    docker volume rm "${project}_${volume}" >/dev/null 2>&1 && log "deleted volume ${project}_${volume}" || true
  done
  dc up -d --remove-orphans
  wait_healthy
  log "loading the city list (the only reference data an empty database needs)"
  pnpm -s geo:load
  if [ -n "$kept" ]; then
    import_accounts "$kept"
    rm -rf "$kept"
    log "done: the database is empty except for these accounts:"
    db_psql -At -c "SELECT '  ' || email || '  (' || role || CASE WHEN two_factor_enabled THEN ', 2FA' ELSE '' END || ')' FROM auth_user ORDER BY email"
    cat <<EOF
staging: they sign in with their old password (and 2FA code) and fill in their profile again.
staging: A new administrator: sign up, confirm in https://mail.$(get_env STAGING_HOST), turn on 2FA, then
staging: deploy/staging/staging.sh make-admin <their e-mail>
staging: then run deploy/staging/staging.sh backup once and check that the nightly archive is set up.
EOF
    return 0
  fi
  cat <<EOF
staging: done: the database is empty. For each of the two administrators:
staging:   1. sign up on https://$(get_env STAGING_HOST)/sign-up with their real e-mail address;
staging:   2. open the confirmation e-mail in https://mail.$(get_env STAGING_HOST) and follow the link;
staging:   3. sign in and turn on two-factor authentication in Account > Security;
staging:   4. here: deploy/staging/staging.sh make-admin <their e-mail>
staging: then run deploy/staging/staging.sh backup once and check that the nightly archive is set up.
EOF
}

cmd_make_admin() {
  need_env
  [ -n "${1:-}" ] || die "usage: staging.sh make-admin <e-mail>"
  pnpm -s admin:create --email "$1"
}

cmd_password() {
  need_env
  write_password
  dc up -d --force-recreate caddy
}

cmd_backup() {
  need_env
  local dir target port
  dir="$(backup_dir)"
  scripts/backup-local.sh --objects
  target="$(get_env STAGING_OFFSITE)"
  [ -n "$target" ] || return 0
  if [ -z "$(get_env BACKUP_AGE_RECIPIENT)" ]; then
    log "warning: STAGING_OFFSITE is set but BACKUP_AGE_RECIPIENT is not, so nothing is copied off the server (the archives are not encrypted)"
    return 0
  fi
  port="$(get_env STAGING_OFFSITE_PORT)"
  # Only the encrypted files, their checksums and the erasure ledger (ids and times, no personal data).
  rsync -a --delete --prune-empty-dirs -e "ssh -p ${port:-22} -o BatchMode=yes" \
    --exclude='before-clean-*/' --include='*/' --include='*.age' --include='*.age.sha256' \
    --include='*.age.lineage' --include='erasures/***' --exclude='*' \
    "${dir}/" "$target/"
  log "off-site copy updated: ${target}"
}

cmd_install_cron() {
  need_env
  local line="30 2 * * * cd ${ROOT} && PATH=/usr/local/bin:/usr/bin:/bin deploy/staging/staging.sh backup >> $(backup_dir)/backup.log 2>&1"
  ( crontab -l 2>/dev/null | grep -v 'deploy/staging/staging.sh backup' || true; echo "$line" ) | crontab -
  log "nightly archive at 02:30 server time; the log is $(backup_dir)/backup.log"
}

# Let's Encrypt checks both names over the internet and allows few failed tries an hour, so the page
# is switched on only when both already lead to this server and to no other address.
check_points_here() {
  local name="$1" ip="$2" v4 v6
  v4="$(getent ahostsv4 "$name" | awk '{print $1}' | sort -u | tr '\n' ' ' || true)"
  v6="$(getent ahostsv6 "$name" | awk '{print $1}' | grep -v '^::ffff:' | sort -u | tr '\n' ' ' || true)"
  [ "${v4% }" = "$ip" ] || die "$name leads to ${v4:-no address }instead of $ip: set its A record at the domain's DNS and try again (a change can take a few hours)"
  [ -z "$v6" ] || die "$name also has an IPv6 address (AAAA record: ${v6% }) that is not this server: remove that record and try again"
}

cmd_coming_soon() {
  need_env
  local domain="${2:-}" ip name
  case "${1:-}" in
    on)
      [[ "$domain" =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ && "$domain" != www.* ]] || die "usage: staging.sh coming-soon on <domain>, for example wingchunroots.com"
      ip="$(get_env STAGING_HOST)"
      [[ "$ip" == *.sslip.io && "$ip" != "$domain" ]] || die "STAGING_HOST in .env is not the sslip.io address of this server"
      ip="${ip%.sslip.io}"
      ip="${ip//-/.}"
      for name in "$domain" "www.$domain"; do check_points_here "$name" "$ip"; done
      set_env COMING_SOON_HOSTS "\"${domain}, www.${domain}\""
      dc up -d --no-deps caddy
      log "the coming soon page is on https://${domain} (the certificate can take a minute)"
      ;;
    off)
      set_env COMING_SOON_HOSTS ""
      dc up -d --no-deps caddy
      log "the coming soon page is off"
      ;;
    *) die "usage: staging.sh coming-soon on <domain> | off" ;;
  esac
}

cmd_status() {
  need_env
  dc ps
  echo
  free -h
  df -h / | tail -n 1
  echo
  curl -fsS "http://127.0.0.1:3000/healthz" && echo || log "the app does not answer /healthz"
  log "version: $(get_env WCR_IMAGE)"
  log "demo sign-in: $( [ "$(get_env WCR_DEMO_SIGN_IN)" = 1 ] && echo on || echo off)"
}

command="${1:-}"
shift || true
case "$command" in
  init) cmd_init "$@" ;;
  deploy) cmd_deploy "$@" ;;
  seed-demo) cmd_seed_demo ;;
  demo-logins) cmd_demo_logins ;;
  totp-key) cmd_totp_key ;;
  clean-start) cmd_clean_start "$@" ;;
  make-admin) cmd_make_admin "$@" ;;
  password) cmd_password ;;
  backup) cmd_backup ;;
  install-cron) cmd_install_cron ;;
  coming-soon) cmd_coming_soon "$@" ;;
  prune-images) cmd_prune_images ;;
  status) cmd_status ;;
  logs) need_env; dc logs --no-color --tail 200 "$@" ;;
  *) sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
