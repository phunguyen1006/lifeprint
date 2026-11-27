#!/bin/sh
set -eu
cd "$(dirname "$(readlink -f "$0")")/.."
native_tmp=$(mktemp -d)
trap 'rm -rf -- "$native_tmp"' EXIT
cinnamon_lib=$(dirname "$(dpkg -L cinnamon | awk '/\/St-1.0.typelib$/{print; exit}')")
muffin_lib=$(dirname "$(dpkg -L gir1.2-meta-muffin-0.0 2>/dev/null | awk '/\/Clutter-0.typelib$/{print; exit}')")
if [ ! -f "$cinnamon_lib/St-1.0.typelib" ] || [ ! -f "$muffin_lib/Clutter-0.typelib" ]; then
    archdir=$(/usr/bin/python3 -c 'import sysconfig; print(sysconfig.get_config_var("MULTIARCH"))')
    cinnamon_lib="/usr/lib/$archdir/cinnamon"
    muffin_lib="/usr/lib/$archdir/muffin"
fi
export GI_TYPELIB_PATH="$cinnamon_lib:$muffin_lib"
export LD_LIBRARY_PATH="$cinnamon_lib:$muffin_lib"
export XDG_DATA_HOME="$native_tmp/data" XDG_CONFIG_HOME="$native_tmp/config" XDG_CACHE_HOME="$native_tmp/cache"
export GSETTINGS_BACKEND=memory
mkdir -p "$XDG_DATA_HOME"
cjs tests/native.js
if [ "$#" -eq 1 ]; then cp "$XDG_DATA_HOME/native-render.png" "$1"; fi
