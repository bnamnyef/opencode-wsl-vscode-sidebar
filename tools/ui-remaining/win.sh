#!/bin/bash
set -e
mkdir -p /tmp/opencode/binfmt
exec unshare -Urm sh -c '
mount -t binfmt_misc binfmt_misc /tmp/opencode/binfmt 2>/dev/null || true
if [ ! -e /tmp/opencode/binfmt/WSLInterop ]; then
  printf ":WSLInterop:M::MZ::/init:PF\n" > /tmp/opencode/binfmt/register
fi
exec "$@"
' _ "$@"
