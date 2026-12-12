# Installation and Lifecycle

## Installing from the Project Folder

Run from a terminal inside your Cinnamon desktop session (verified on Linux Mint 22.3, Cinnamon 6.6.9, Python 3.12, and CJS 115.1). Neither `pip`, the `sqlite3` CLI, nor `sudo` is required.

```bash
git clone https://github.com/phunguyen1006/lifeprint.git
cd lifeprint
./scripts/install.sh --journal-vault "/path/to/your/ObsidianVault"
./scripts/check.sh
```

If installing from a release archive, extract `lifeprint-vX.Y.Z.tar.gz`, enter the corresponding `lifeprint-X.Y.Z` directory, and run `./scripts/install.sh` (pass `--journal-vault` or `--readest-path` if desired). Keep the source folder for `check.sh` and `uninstall.sh`.

| Component | Default path |
| --- | --- |
| Desklet | `~/.local/share/cinnamon/desklets/lifeprint@phu/` |
| Backend and CLI | `~/.local/share/lifeprint/app/` |
| Activity database | `~/.local/share/lifeprint/lifeprint.sqlite3` |
| Backend configuration | `~/.config/lifeprint/config.json` |
| Cinnamon desklet settings | `~/.config/cinnamon/spices/lifeprint@phu/` |
| Snapshots, status, and refresh queue | `~/.cache/lifeprint/` |
| User service | `~/.config/systemd/user/lifeprint.service` |
| Fallback autostart entry | `~/.config/autostart/lifeprint.desktop` |

Absolute `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, and `XDG_CACHE_HOME` overrides are respected. Re-running `./scripts/install.sh` upgrades an existing installation in place: it verifies ownership markers, backs up previous program files under `~/.local/share/lifeprint/backups/`, migrates the SQLite schema cleanly, restarts the background service, and reloads the Cinnamon desklet.

## Adding the Desklet to the Desktop

The installer registers `lifeprint@phu` in `org.cinnamon enabled-desklets` (or reloads the running xlet on upgrades). If Cinnamon has not placed it automatically, open:

```bash
cinnamon-settings desklets
```

Under **Manage**, select **Lifeprint** and click **+**. Right-click the desklet to sync, open the data folder, view configuration, or open sync diagnostics. Run `./scripts/configure.sh` to open the active desklet's Settings window directly.

## Background Service

```bash
systemctl --user enable --now lifeprint.service
systemctl --user is-enabled lifeprint.service
systemctl --user is-active lifeprint.service
systemctl --user stop lifeprint.service
systemctl --user start lifeprint.service
journalctl --user -u lifeprint.service -f
```

When no `systemd --user` bus is available, the installer writes `~/.config/autostart/lifeprint.desktop` and starts `lifeprintctl serve` in the background, guarded by `daemon.lock`.

## Backup, Restore, and Uninstall

```bash
lp="$HOME/.local/share/lifeprint/app/lifeprintctl"
"$lp" backup "$HOME/lifeprint-$(date +%Y%m%d-%H%M%S).sqlite3"
cp -p ~/.config/lifeprint/config.json "$HOME/lifeprint-config-$(date +%Y%m%d-%H%M%S).json"
```

To restore from a backup, stop `lifeprint.service`, verify `service_running` is `false` via `lifeprintctl status`, back up the current database, and copy the backup via SQLite's Backup API:

```bash
python3 - /path/to/backup.sqlite3 "$HOME/.local/share/lifeprint/lifeprint.sqlite3" <<'PY'
import pathlib, sqlite3, sys
from contextlib import closing
src = pathlib.Path(sys.argv[1]).resolve(strict=True)
with closing(sqlite3.connect(src.as_uri() + '?mode=ro', uri=True)) as old:
    assert old.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    assert old.execute("SELECT name FROM sqlite_master WHERE name='activity_events'").fetchone()
    with closing(sqlite3.connect(sys.argv[2])) as dest:
        old.backup(dest)
PY
systemctl --user start lifeprint.service
```

To uninstall while keeping your database, backups, and settings:

```bash
cd lifeprint
./scripts/uninstall.sh
```

Pass `--purge` and type `PURGE lifeprint` to permanently delete stored Lifeprint history, backups, and settings.
