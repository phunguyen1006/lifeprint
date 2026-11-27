#!/bin/sh
set -eu
ROOT=$(dirname "$(dirname "$(readlink -f "$0")")")
INSTALLED="$HOME/.local/share/lifeprint/app/lifeprintctl"
if [ -x "$INSTALLED" ]; then
    exec "$INSTALLED" stats-ui "$@"
fi
export PYTHONPATH="$ROOT${PYTHONPATH:+:$PYTHONPATH}"
exec /usr/bin/python3 -m lifeprint stats-ui "$@"
