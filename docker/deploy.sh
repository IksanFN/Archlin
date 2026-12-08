#!/bin/bash
# Usage on the server: sudo bash /opt/archlin/docker/deploy.sh [git-ref], default origin/master.
# Backs up, builds while the old stack keeps serving, replaces it, then checks /health from outside.
set -euo pipefail

fail() {
  echo "$1" >&2
  exit 1
}

show_failure() {
  "${compose[@]}" ps || true
  "${compose[@]}" logs --tail 50 migrate web || true
  fail "$1"
}

# Wrapped in a function so bash has parsed the whole file before git checkout replaces it on disk.
main() {
  if [ $# -gt 1 ]; then
    echo "usage: deploy.sh [git-ref]" >&2
    exit 64
  fi
  local ref=${1:-origin/master}

  [ "$(id -u)" -eq 0 ] || fail "Jalankan dengan sudo."

  cd "$(dirname "$0")/.."
  source docker/compose-args.sh

  [ -n "$archlin_domain" ] || fail "ARCHLIN_DOMAIN belum diisi di .env."
  local key
  for key in BACKUP_AGE_RECIPIENT POSTGRES_PASSWORD CORTEX_MIGRATOR_PASSWORD CORTEX_APP_PASSWORD CORTEX_BACKUP_PASSWORD TOTP_ENC_KEY; do
    grep -qE "^$key=.+" .env || fail "$key belum diisi di .env."
  done
  [ -z "$(git status --porcelain)" ] || fail "Working tree tidak bersih; server tidak boleh punya perubahan sendiri."

  prev=$(git rev-parse HEAD)
  # HEAD must always name the running version, so a failure before the stack is replaced puts the old checkout back.
  trap 'status=$?; if [ "$status" -ne 0 ]; then git checkout -q --detach "$prev"; echo "Deploy gagal sebelum stack diganti; stack lama tetap berjalan pada $(git rev-parse --short "$prev")." >&2; fi' EXIT

  git fetch --prune origin
  git checkout -q --detach "$ref"
  source docker/compose-args.sh

  # Migrations only move forward, so this backup is the rollback point for this deploy.
  local running backup_path
  running=$("${compose[@]}" ps --status running --services)
  if grep -qx backup <<<"$running"; then
    backup_path=$("${compose[@]}" exec -T backup backup.sh)
    echo "Backup sebelum deploy: $backup_path"
  else
    echo "Stack belum berjalan; backup sebelum deploy dilewati."
  fi

  "${compose[@]}" --profile build-cache build build-cache
  "${compose[@]}" build

  trap - EXIT
  "${compose[@]}" up -d --wait || show_failure "Stack baru gagal menyala."
  podman image prune -f --filter label=io.archlin.stack=cortex

  local attempt
  for attempt in $(seq 24); do
    if curl -fsS --max-time 10 -o /dev/null "https://$archlin_domain/health"; then
      echo "Deploy selesai: $APP_VERSION sehat di https://$archlin_domain"
      return 0
    fi
    [ "$attempt" -eq 24 ] || sleep 5
  done
  show_failure "Cek /health gagal setelah 2 menit."
}

main "$@"
