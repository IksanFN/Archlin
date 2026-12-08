#!/bin/bash
# Sourced by every stack script so all of them add the same production override; restore.sh once recreated web without it.

archlin_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && (pwd -W 2>/dev/null || pwd))

# Lenient on CRLF, quotes and spaces: a hand-edited .env must never drop the override and republish web's local port.
archlin_read_domain() {
  local line value
  [ -f "$archlin_root/.env" ] || return 0
  line=$(grep -E '^[[:space:]]*ARCHLIN_DOMAIN=' "$archlin_root/.env" | tail -n 1 || true)
  value=${line#*=}
  value=${value//$'\r'/}
  value=${value#"${value%%[![:space:]]*}"}
  value=${value%"${value##*[![:space:]]}"}
  if [[ $value =~ ^\"(.*)\"$ || $value =~ ^\'(.*)\'$ ]]; then
    value=${BASH_REMATCH[1]}
  fi
  printf '%s' "$value"
}

archlin_domain=$(archlin_read_domain)
unset -f archlin_read_domain

compose=(podman compose -f "$archlin_root/docker/compose.yml")
if [ -n "$archlin_domain" ]; then
  compose+=(-f "$archlin_root/docker/compose.prod.yml")
  APP_VERSION=$(git -C "$archlin_root" rev-parse --short HEAD)
  export APP_VERSION
fi
compose+=(--env-file "$archlin_root/.env")
