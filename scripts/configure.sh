#!/bin/sh
set -eu
exec /usr/bin/python3 - <<'PY'
import os
from gi.repository import Gio
uuid = "lifeprint@phu"
for entry in Gio.Settings.new("org.cinnamon").get_strv("enabled-desklets"):
    parts = entry.split(":")
    if len(parts) == 4 and parts[0] == uuid:
        os.execlp("xlet-settings","xlet-settings","desklet",uuid,"-i",parts[1])
os.execlp("cinnamon-settings","cinnamon-settings","desklets")
PY
