#!/bin/bash
# Usage (Git Bash on the laptop): bash scripts/pull-backups.sh <ssh-host> <local-folder>
# Copies encrypted server backups the laptop does not have yet; they stay encrypted, so no key is needed here.
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "usage: pull-backups.sh <ssh-host> <local-folder>   (contoh: ops@<ip-server> \"\$USERPROFILE/archlin-backups\")" >&2
  exit 64
fi
host=$1
mkdir -p "$2"
# scp would read a drive letter such as C: as a host name, so every local path is relative to the folder.
cd "$2"

# backup.sh writes a .partial file and renames it when complete, so the name pattern only lists finished backups.
listing=$(ssh "$host" "find /srv/archlin/backups -maxdepth 1 -name 'archlin-*.tar.age' -printf '%f %s\n'")

downloaded=0
status=0
while read -r name size; do
  [ -n "$name" ] || continue
  if [ -f "$name" ] && [ "$(stat -c %s "$name")" = "$size" ]; then
    continue
  fi
  scp -q "$host:/srv/archlin/backups/$name" "./$name.partial" < /dev/null
  if [ "$(stat -c %s "$name.partial")" = "$size" ]; then
    mv "$name.partial" "$name"
    downloaded=$((downloaded + 1))
  else
    rm -f "$name.partial"
    echo "Ukuran tidak cocok: $name" >&2
    status=1
  fi
done <<<"$listing"

echo "Diunduh: $downloaded file"
latest=$(find . -maxdepth 1 -name 'archlin-*.tar.age' -printf '%f\n' | sort | tail -n 1)
if [ -z "$latest" ]; then
  echo "Belum ada backup di laptop."
else
  stamp=${latest#archlin-}
  stamp=${stamp%.tar.age}
  created=$(date -u -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:2} ${stamp:9:2}:${stamp:11:2}:${stamp:13:2}" +%s)
  echo "Backup terbaru di laptop: $latest, $((($(date -u +%s) - created) / 3600)) jam yang lalu"
fi
exit "$status"
