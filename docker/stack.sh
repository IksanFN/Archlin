#!/bin/bash
# Usage: bash docker/stack.sh <compose arguments...>, for example `sudo bash docker/stack.sh ps` on the server.
set -euo pipefail

source "$(dirname "$0")/compose-args.sh"
exec "${compose[@]}" "$@"
