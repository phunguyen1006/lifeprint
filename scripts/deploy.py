"""Install Lifeprint in user XDG directories or rehearse the installation under --stage."""
import argparse
import contextlib
import fcntl
import json
import os
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

if __package__:
    from .bridge_files import verify_bridge
    from .install_profile import prepare_profile
else:
    from bridge_files import verify_bridge
    from install_profile import prepare_profile

ROOT = Path(__file__).resolve().parents[1]
UUID = "lifeprint@phu"
PULSE = "lifeprint-pulse@phu"


def panel_entries(entries, panels, next_id, enable):
    existing = [e for e in entries if e.split(":")[3:4] == [PULSE]]
    if not enable:
        return [e for e in entries if e not in existing], next_id
    if existing:
        return list(entries), next_id
    top = [p.split(":")[0] for p in panels if p.endswith(":top")]
    if not top:
        raise RuntimeError("No top panel. Add Lifeprint Pulse from Cinnamon Applets.")
    ids = [int(e.split(":")[4]) for e in entries if len(e.split(":"))>4 and e.split(":")[4].isdigit()]
    ident = max([next_id, *(i+1 for i in ids)])
    return [*entries, f"panel{top[0]}:center:0:{PULSE}:{ident}"], ident+1

UNIT = "lifeprint.service"
MARK = "X-Lifeprint-Managed"
BRIDGE_NAME = "com.lifeprint.bridge"
BRIDGE_ORIGIN = "chrome-extension://fepogmdejphajjmikppglabjgioiolki/"


def run(args, *, timeout=35, **kw):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, **kw)


def require_run(args, **kw):
    p = run(args, **kw)
    if p.returncode:
        raise RuntimeError((p.stderr or p.stdout or "Unable to run the command.").strip())
    return p.stdout.strip()


def dir_env(var, fallback):
    p = Path(os.environ.get(var) or Path.home() / fallback)
    return p if p.is_absolute() else Path.home() / fallback


def private_mode(path, *, directory=False, executable=False):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(path, flags | (os.O_DIRECTORY if directory else 0))
    try:
        info = os.fstat(fd)
        if (info.st_uid != os.getuid() or
                not directory and (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1)):
            raise RuntimeError(f"Expected a user-owned private {'directory' if directory else 'file'} at {path}")
        wanted = 0o700 if directory or executable else 0o600
        if stat.S_IMODE(info.st_mode) != wanted:
            os.fchmod(fd, wanted)
    finally:
        os.close(fd)


def private_tree(root, *, executable=None, allow_links=False):
    private_mode(root, directory=True)
    for entry in root.iterdir():
        if entry.is_symlink():
            if allow_links:
                continue
            raise ValueError(f"Unexpected symbolic link in the installation: {entry.name}")
        if entry.is_dir():
            private_tree(entry, executable=executable, allow_links=allow_links)
        else:
            private_mode(entry, executable=entry == executable)


class Install:
    def __init__(self, stage):
        self.stage = stage
        self.share = stage / "share" if stage else dir_env("XDG_DATA_HOME", ".local/share")
        self.conf = stage / "config" if stage else dir_env("XDG_CONFIG_HOME", ".config")
        self.cache = stage / "cache" if stage else dir_env("XDG_CACHE_HOME", ".cache")
        self.data = self.share / "lifeprint"
        self.app = self.data / "app"
        self.cli = self.app / "lifeprintctl"
        self.pulse = self.share / "cinnamon/applets" / PULSE
        self.desk = self.share / "cinnamon/desklets" / UUID
        self.unit = self.conf / "systemd/user" / UNIT
        self.auto = self.conf / "autostart/lifeprint.desktop"
        self.host = self.conf / "google-chrome/NativeMessagingHosts" / (BRIDGE_NAME + ".json")
        self.env = {**os.environ, "XDG_CONFIG_HOME": str(self.conf), "XDG_DATA_HOME": str(self.share),
                    "XDG_CACHE_HOME": str(self.cache)}
        self.backup_dir = self.data / "backups" / datetime.now().strftime("install-%Y%m%d-%H%M%S-%f")

    def control(self, *args):
        return require_run([self.cli, *args], env=self.env)

    def host_manifest(self):
        return {"name": BRIDGE_NAME, "description": "Lifeprint Bridge", "type": "stdio",
                "path": str(self.cli), "allowed_origins": [BRIDGE_ORIGIN]}

    def preflight(self):
        for lib in ("sqlite3", "zoneinfo"):
            __import__(lib)
        if not self.stage:
            cinnamon = shutil.which("cinnamon")
            if not cinnamon or "Cinnamon" not in require_run([cinnamon, "--version"]):
                raise RuntimeError("Run the installer from a terminal in your Cinnamon session.")
            mint = any(l == "ID=linuxmint" for l in Path("/etc/os-release").read_text().splitlines())
            if not mint:
                print("Linux Mint was not detected. Using the installed Cinnamon session.")
            __import__("gi")
            if not shutil.which("cjs"):
                raise RuntimeError("Cinnamon CJS is missing.")
        for d in (self.share, self.conf, self.cache, self.desk.parent, self.app.parent, self.unit.parent):
            ancestor = next(p for p in (d, *d.parents) if p.exists())
            if not os.access(ancestor, os.W_OK):
                raise PermissionError(f"This session has read-only access to {ancestor}. Run scripts/install.sh from a Cinnamon terminal.")

    def owned(self, target):
        if target.is_symlink() or not target.exists() or target.stat().st_uid != os.getuid():
            return False
        if target == self.host:
            try:
                return target.is_file() and json.loads(target.read_text()) == self.host_manifest()
            except (OSError, ValueError):
                return False
        if target.is_dir():
            marker = target / ".lifeprint-owned"
            return (not marker.is_symlink() and marker.is_file() and marker.stat().st_size == len(UUID) + 1 and
                    marker.read_bytes() == (UUID + "\n").encode())
        line = "# " + MARK if target == self.unit else MARK + "=true"
        return target.is_file() and line in target.read_text(encoding="utf-8", errors="replace").splitlines()

    def guard(self, target):
        if (target.exists() or target.is_symlink()) and not self.owned(target):
            raise RuntimeError("A different application already uses " + str(target))

    def copy_backup(self, target):
        self.backup_dir.mkdir(mode=0o700,parents=True,exist_ok=True)
        dest = self.backup_dir / target.name
        if target.is_dir():
            shutil.copytree(target, dest, symlinks=True)
            private_tree(dest, executable=dest / "lifeprintctl" if target == self.app else None, allow_links=True)
        else:
            shutil.copy2(target, dest)
            private_mode(dest)

    def prepare_storage(self):
        cache = self.cache / "lifeprint"
        config = self.conf / "lifeprint"
        for directory in (self.data, config, cache, cache / "requests", self.data / "backups"):
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            private_mode(directory, directory=True)
        for path in (self.data / "lifeprint.sqlite3", self.data / "lifeprint.sqlite3-wal",
                     self.data / "lifeprint.sqlite3-shm", self.data / "lifeprint.migration.lock",
                     config / "config.json", config / "last-valid.json", config / "config.lock",
                     cache / "snapshot.json", cache / "service.json", cache / "diagnostics.json", cache / "daemon.lock"):
            with contextlib.suppress(FileNotFoundError):
                private_mode(path)

    def install_files(self, journal_vault, readest_path=None):
        verify_bridge(ROOT)
        targets = [self.app, self.desk, self.unit, self.pulse]
        first_pulse = not self.pulse.exists()
        if self.stage or self.host.parent.parent.is_dir():
            targets.append(self.host)
        for dest in (*targets, self.auto):
            self.guard(dest)
        self.prepare_storage()
        init_args = ["init"]
        try:
            previous = json.loads((self.desk / "metadata.json").read_text())
        except (OSError, ValueError):
            previous = {}
        if isinstance(previous, dict) and previous.get("version") == "1.0.0":
            init_args.append("--restore-chess")
        if journal_vault is not None:
            init_args += ["--journal-vault", str(journal_vault)]
        if readest_path is not None:
            init_args += ["--readest-path", str(readest_path)]
        for dest in targets:
            dest.parent.mkdir(parents=True,exist_ok=True)
        with contextlib.ExitStack() as stack:
            files = []
            for dest in targets:
                tmpdir = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=dest.parent)))
                fresh = tmpdir / dest.name
                if dest == self.app:
                    fresh.mkdir()
                    shutil.copytree(ROOT / "lifeprint", fresh / "lifeprint", symlinks=True,
                                    ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
                    shutil.copy2(ROOT / "scripts/lifeprintctl", fresh / "lifeprintctl", follow_symlinks=False)
                    prepared_cli = fresh / "lifeprintctl"
                    verify_bridge(fresh)
                    if self.host in targets:
                        (fresh / ".bridge-registered").touch()
                elif dest == self.pulse:
                    shutil.copytree(ROOT / "applet" / PULSE, fresh, symlinks=True)
                    if json.loads((fresh / "metadata.json").read_text())["uuid"] != PULSE:
                        raise ValueError("Invalid Lifeprint Pulse metadata.")
                    json.loads((fresh / "settings-schema.json").read_text())
                elif dest == self.desk:
                    shutil.copytree(ROOT / "desklet" / UUID, fresh, symlinks=True,
                                    ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
                elif dest == self.host:
                    fresh.write_text(json.dumps(self.host_manifest(), indent=2) + "\n")
                else:
                    unit = (ROOT / "systemd" / UNIT).read_text()
                    unit = "# " + MARK + "\n" + unit
                    if self.cli != Path.home() / ".local/share/lifeprint/app/lifeprintctl" or self.stage:
                        esc = lambda s: str(s).replace("\\","\\\\").replace('"','\\"').replace("%","%%").replace("$","$$")
                        unit = unit.replace("%h/.local/share/lifeprint/app/lifeprintctl", esc(self.cli))
                    unit = unit.replace("[Service]\n","[Service]\n" + "".join(
                        'Environment="' + k + '=' + self.env[k].replace("\\","\\\\").replace('"','\\"').replace("%","%%") + '"\n'
                        for k in ("XDG_DATA_HOME","XDG_CONFIG_HOME","XDG_CACHE_HOME")))
                    fresh.write_text(unit)
                if fresh.is_dir():
                    private_tree(fresh, executable=fresh / "lifeprintctl" if dest == self.app else None)
                    with (fresh / ".lifeprint-owned").open("x") as marker:
                        marker.write(UUID + "\n")
                    if dest == self.desk:
                        if json.loads((fresh / "metadata.json").read_text())["uuid"] != UUID:
                            raise ValueError("Invalid Lifeprint desklet metadata.")
                        json.loads((fresh / "settings-schema.json").read_text())
                else:
                    private_mode(fresh)
                if dest.exists():
                    self.copy_backup(dest)
                files.append((dest, fresh, tmpdir / "previous"))
            previous_service = False
            try:
                if not self.stage and self.cli.exists():
                    if self.bus() and run(["systemctl","--user","is-active","--quiet",UNIT]).returncode == 0:
                        previous_service = True
                        # The unit allows 95 seconds for a sync to stop cleanly.
                        require_run(["systemctl","--user","stop",UNIT], timeout=110)
                    else:
                        previous_service = self.stop_fallback()
                with prepare_profile(self, prepared_cli, init_args, require_run) as (settings, commit):
                    activate_files([*files, *settings], commit)
            except BaseException:
                if previous_service:
                    self.start()
                raise
        saved_settings = self.conf / "lifeprint/desklet-settings-backup" / (UUID + ".json")
        native_settings = self.conf / "cinnamon/spices" / UUID / (UUID + ".json")
        if saved_settings.is_file() and not saved_settings.is_symlink() and not os.path.lexists(native_settings):
            native_settings.parent.mkdir(parents=True, exist_ok=True)
            with native_settings.open("xb") as dest, saved_settings.open("rb") as src:
                shutil.copyfileobj(src, dest)
        print("Desklet:", self.desk)
        print("Backend:", self.app)
        print("Unit:", self.unit)
        if self.stage:
            print("Installed in the test directory.")
            return
        self.start()
        try:
            self.activation(True)
        except (OSError, RuntimeError, ValueError, ImportError) as e:
            print("Add Lifeprint from the desktop if needed.", e)
            print("Open Menu → System Settings → Desklets → Manage, select Lifeprint, and click +.")
        self.panel(True, reload_existing=True, add=first_pulse)
        print("Status", self.control("status"))

    def panel(self, enable, *, reload_existing=False, add=True):
        if self.stage:
            return
        from gi.repository import Gio
        settings = Gio.Settings.new("org.cinnamon")
        before = list(settings.get_strv("enabled-applets"))
        panels = settings.get_strv("panels-enabled")
        counter = settings.get_int("next-applet-id")
        if not add and not any(e.split(":")[3:4] == [PULSE] for e in before):
            return  # Respect a previous manual removal on upgrade.
        after, next_id = panel_entries(before, panels, counter, enable)
        bus = ["gdbus", "call", "--session", "--dest", "org.Cinnamon",
               "--object-path", "/org/Cinnamon", "--method", "org.Cinnamon."]
        def call(method, *args):
            return require_run([*bus[:-1], bus[-1]+method, *args])
        if before != after:
            self.backup_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
            backup = self.backup_dir / "panel.json"
            backup.write_text(json.dumps({"enabled-applets":before, "panels-enabled":panels,
                                          "next-applet-id":counter}, indent=2))
            print("Panel backup:", backup)
            settings.delay()
            if before != settings.get_strv("enabled-applets") or counter != settings.get_int("next-applet-id"):
                raise RuntimeError("The panel changed. Retry the installation.")
            if next_id != counter and not settings.set_int("next-applet-id", next_id):
                raise RuntimeError("Could not allocate an applet instance.")
            if not settings.set_strv("enabled-applets", after):
                raise RuntimeError("Could not save the applet list.")
            settings.apply()
            Gio.Settings.sync()
        elif reload_existing and enable:
            call("ReloadXlet", PULSE, "APPLET")
        if enable:
            for _ in range(30):
                if PULSE in call("GetRunningXletUUIDs", "applet"):
                    print("Cinnamon loaded", PULSE)
                    return
                time.sleep(0.2)
            if before != after and settings.get_strv("enabled-applets") == after:
                settings.set_strv("enabled-applets", before)
                settings.apply()
                Gio.Settings.sync()
            raise RuntimeError("Lifeprint Pulse failed to load. Check the Cinnamon log.")


    def bus(self):
        return shutil.which("systemctl") and run(["systemctl","--user","show","--property=Version"]).returncode == 0

    def start(self):
        if self.bus():
            require_run(["systemctl","--user","daemon-reload"])
            was_active = run(["systemctl","--user","is-active","--quiet",UNIT]).returncode == 0
            require_run(["systemctl","--user","enable","--now",UNIT])
            if was_active:
                require_run(["systemctl","--user","restart",UNIT], timeout=110)
            require_run(["systemctl","--user","is-active",UNIT])
            if self.owned(self.auto): self.auto.unlink()
            print("systemd: active,",require_run(["systemctl","--user","is-enabled",UNIT]))
        else:
            self.auto.parent.mkdir(parents=True,exist_ok=True)
            quoted = str(self.cli).replace("\\","\\\\").replace('"','\\"').replace("$","\\$").replace(chr(96),"\\"+chr(96)).replace("%","%%")
            with tempfile.TemporaryDirectory(dir=self.auto.parent) as tmp:
                entry = Path(tmp) / self.auto.name
                entry.write_text("[Desktop Entry]\nType=Application\nName=Lifeprint\n" +
                                 f'Exec="{quoted}" serve\nTerminal=false\n{MARK}=true\n')
                private_mode(entry)
                self.guard(self.auto)
                entry.replace(self.auto)
            if not json.loads(self.control("status"))["service_running"]:
                subprocess.Popen([self.cli,"serve"],env=self.env,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL,start_new_session=True)
                for _ in range(20):
                    if json.loads(self.control("status"))["service_running"]: break
                    time.sleep(0.15)
                else: raise RuntimeError("Could not start Lifeprint through XDG Autostart.")
            print("Lifeprint is running. Startup entry",self.auto)

    def activation(self, enable):
        import gi
        gi.require_version("Gdk","3.0")
        from gi.repository import Gdk, Gio
        settings = Gio.Settings.new("org.cinnamon")
        before = list(settings.get_strv("enabled-desklets"))
        existing = [e for e in before if e.split(":",1)[0] == UUID]
        args = ["gdbus","call","--session","--dest","org.Cinnamon","--object-path","/org/Cinnamon","--method"]
        if not enable and not existing:
            return
        if not shutil.which("gdbus") or run([*args,"org.Cinnamon.GetRunningXletUUIDs","desklet"]).returncode:
            raise RuntimeError("Cinnamon is unavailable on the session bus.")
        if not settings.is_writable("enabled-desklets"):
            raise RuntimeError("The Cinnamon desklet list is read-only.")
        values = list(before)
        settings.delay()
        if enable and not existing:
            display = Gdk.Display.get_default()
            if not display:
                raise RuntimeError("Could not access the display.")
            rect = (display.get_primary_monitor() or display.get_monitor(0)).get_geometry()
            ids = [int(v.split(":")[1]) for v in values if len(v.split(":"))>1 and v.split(":")[1].isdigit()]
            index = max([settings.get_int("next-desklet-id"),*(i+1 for i in ids)])
            if not settings.is_writable("next-desklet-id") or not settings.set_int("next-desklet-id",index+1):
                raise RuntimeError("Could not allocate a desklet ID.")
            values.append(f"{UUID}:{index}:{rect.x+48}:{rect.y+48}")
        elif not enable:
            values = [e for e in before if e not in existing]
        if values != before:
            if list(Gio.Settings.new("org.cinnamon").get_strv("enabled-desklets")) != before:
                raise RuntimeError("The desklet list just changed. Add Lifeprint from the desktop settings.")
            if not settings.set_strv("enabled-desklets",values):
                raise RuntimeError("Could not save the desklet settings.")
            settings.apply()
            Gio.Settings.sync()
            if list(Gio.Settings.new("org.cinnamon").get_strv("enabled-desklets")) != values:
                raise RuntimeError("Could not verify the updated desklet list.")
        elif enable and existing:
            run([*args,"org.Cinnamon.ReloadXlet",UUID,"DESKLET"])
        if enable:
            for _ in range(12):
                result=run([*args,"org.Cinnamon.GetRunningXletUUIDs","desklet"])
                if result.returncode==0 and UUID in result.stdout:
                    print("Cinnamon loaded",UUID)
                    return
                time.sleep(0.25)
            raise RuntimeError("The desklet is registered. Cinnamon has not reported it as loaded yet.")

    def stop_fallback(self):
        state = self.cache / "lifeprint/service.json"
        if not state.is_file(): return
        info = json.loads(state.read_text())
        if not info["running"]: return
        pid = int(info["pid"])
        proc = Path("/proc") / str(pid)
        if not proc.is_dir(): return
        try:
            args = (proc / "cmdline").read_bytes().split(b"\0")
            if proc.stat().st_uid != os.getuid() or (proc / "cwd").resolve() != self.app.resolve() or b"lifeprint" not in args or b"serve" not in args:
                return
            os.kill(pid,signal.SIGTERM)
            for _ in range(200):
                if not proc.exists() or not json.loads(state.read_text())["running"]: return True
                time.sleep(0.5)
            raise RuntimeError("The service is finishing a sync. Try uninstalling after it stops.")
        except ProcessLookupError:
            return

    def uninstall(self, purge):
        for dst in (self.desk,self.app,self.unit,self.auto,self.pulse):
            self.guard(dst)
        if purge and input("Type PURGE lifeprint to delete Lifeprint history, backups, and settings: ") != "PURGE lifeprint":
            print("Canceled.")
            return
        native = self.conf / "cinnamon/spices" / UUID
        if native.exists() and not self.stage:
            dst = self.conf / "lifeprint/desklet-settings-backup"
            if dst.is_symlink():
                raise RuntimeError("The settings backup must be a local directory.")
            dst.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            private_mode(dst.parent, directory=True)
            with tempfile.TemporaryDirectory(dir=dst.parent) as tmp:
                fresh = Path(tmp) / "settings"
                old = Path(tmp) / "previous"
                if dst.exists():
                    shutil.copytree(dst, fresh, symlinks=True)
                    private_tree(fresh)
                shutil.copytree(native, fresh, symlinks=True, dirs_exist_ok=True)
                private_tree(fresh)
                if dst.exists():
                    dst.rename(old)
                try:
                    fresh.rename(dst)
                except BaseException:
                    if old.exists():
                        old.rename(dst)
                    raise
        if not self.stage:
            self.panel(False)
            self.activation(False)
            if self.bus() and self.unit.exists():
                require_run(["systemctl","--user","disable","--now",UNIT], timeout=110)
            self.stop_fallback()
        # Older launchers put relative exports and backups beside lifeprintctl.
        # Rescue unrecognized top-level files before normal removal, regardless of suffix.
        if not purge and self.app.is_dir():
            for file in self.app.iterdir():
                if file.name not in (".lifeprint-owned", ".bridge-registered", "lifeprintctl", "lifeprint") and (
                        file.is_file() and not file.is_symlink()):
                    self.copy_backup(file)
                    print("Preserved file in", self.backup_dir)
        if self.owned(self.host):
            self.host.unlink()
        for dst in (self.unit,self.auto): dst.unlink(missing_ok=True)
        for dst in (self.app,self.desk,self.pulse):
            if dst.exists(): shutil.rmtree(dst)
        if not self.stage and self.bus():
            require_run(["systemctl","--user","daemon-reload"])
        if purge:
            for dst in (self.data,self.conf/"lifeprint",self.cache/"lifeprint",native):
                if dst.exists(): shutil.rmtree(dst)
        print("Lifeprint was removed." if purge else "Lifeprint was removed. Your database, backups, and settings are available.")

    def check(self):
        for p in (self.pulse/"applet.js",self.pulse/"model.js",self.pulse/"stylesheet.css",
                  self.pulse/"metadata.json",self.pulse/"settings-schema.json",self.desk/"metadata.json",self.desk/"desklet.js",self.desk/"settings-schema.json",
                  self.cli,self.app/"lifeprint/analytics.py",self.app/"lifeprint/charts.py",
                  self.app/"lifeprint/stats_ui.py",self.unit,self.data/"lifeprint.sqlite3",
                  self.conf/"lifeprint/config.json",self.cache/"lifeprint/snapshot.json"):
            if not p.is_file() or p.is_symlink():
                raise RuntimeError("Missing installation file: " + str(p))
            print("OK   ", p)
        verify_bridge(self.app)
        if self.stage or (self.app / ".bridge-registered").exists() or self.host.exists():
            if not self.owned(self.host):
                raise RuntimeError("Invalid Lifeprint Bridge registration.")
            print("Chrome native host:", self.host)
        elif self.host.parent.parent.is_dir():
            print("Chrome was detected after installation. Reinstall to enable the optional Bridge.")
        for mod in ("analytics.py", "charts.py", "stats_ui.py", "inputs.py", "adapters/anki_auth.py",
                    "ui/index.html", "ui/vendor/echarts.bundle.min.js"):
            if not (self.app / "lifeprint" / mod).is_file():
                raise RuntimeError("The backend is missing " + mod)
        metadata = json.loads((self.desk / "metadata.json").read_text())
        if metadata.get("uuid") != UUID or not self.unit.is_file() or not self.data.joinpath("lifeprint.sqlite3").is_file():
            raise RuntimeError("An installation component is missing.")
        for name in ("desklet.js","themes.js","theme_gallery.py","calendar.js","heatmap.js","demo.js","summary.js","settings-schema.json","stylesheet.css","stats-symbolic.svg"):
            if not self.desk.joinpath(name).is_file():
                raise RuntimeError("The desklet is missing " + name)
        previews_dir = self.desk / "previews"
        if not previews_dir.is_dir() or len(list(previews_dir.glob("*.png"))) < 12:
            raise RuntimeError("The desklet is missing theme preview images in previews/")
        for path in (self.app, self.cli, self.desk, self.desk / "desklet.js", self.unit, self.data,
                     self.data / "lifeprint.sqlite3", self.conf / "lifeprint/config.json", self.cache / "lifeprint"):
            if path.lstat().st_mode & 0o077:
                raise RuntimeError("Reinstall to restore private permissions on " + str(path))
        status = self.control("status")
        print(status)
        if not self.stage:
            if not json.loads(status)["service_running"]:
                raise RuntimeError("The Lifeprint background service is stopped.")
            from gi.repository import Gio
            entries = Gio.Settings.new("org.cinnamon").get_strv("enabled-desklets")
            active = [e for e in entries if e.split(":",1)[0] == UUID]
            print("Cinnamon enabled-desklets:", active)
            if not active:
                raise RuntimeError("The Lifeprint desklet is disabled in Cinnamon.")
            if shutil.which("gdbus"):
                result = run(["gdbus","call","--session","--dest","org.Cinnamon","--object-path","/org/Cinnamon",
                              "--method","org.Cinnamon.GetRunningXletUUIDs","desklet"])
                if result.returncode or UUID not in result.stdout:
                    raise RuntimeError("Cinnamon has not reported the Lifeprint desklet as loaded.")
                print("Cinnamon reports the desklet as loaded.")
        if not self.stage and self.bus():
            for query in ("is-active","is-enabled"):
                print(query, require_run(["systemctl", "--user", query, UNIT]))


def activate_files(files, commit):
    """The app, desklet and settings roll back together if any rename or the database commit fails."""
    applied = []
    try:
        for dest, fresh, old in files:
            if dest.exists():
                dest.rename(old)
            applied.append((dest, fresh, old))
            fresh.rename(dest)
        commit()
    except BaseException:
        for dest, fresh, old in reversed(applied):
            if dest.exists():
                dest.rename(fresh)
            if old.exists():
                old.rename(dest)
        raise


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser()
    p.add_argument("action",choices=("install","uninstall","check","pulse-on","pulse-off"))
    p.add_argument("--stage",type=Path,help="Isolated test directory without desktop or systemd integration")
    p.add_argument("--purge",action="store_true")
    p.add_argument("--journal-vault",type=Path,help="Connect an Obsidian vault during installation")
    p.add_argument("--readest-path",type=Path,help="Connect a Readest statistics.db or directory during installation")
    args = p.parse_args()
    if (args.journal_vault is not None or args.readest_path is not None) and args.action != "install":
        p.error("--journal-vault and --readest-path are install options")
    inst = Install(args.stage.resolve() if args.stage else None)
    if args.action.startswith("pulse-"):
        if args.stage or not inst.owned(inst.pulse):
            raise RuntimeError("Install Lifeprint Pulse in your Cinnamon session first.")
        inst.panel(args.action == "pulse-on")
        return
    if args.action == "check":
        inst.check()
        return
    if args.action == "install":
        inst.preflight()
        if args.journal_vault is not None:
            args.journal_vault = args.journal_vault.expanduser().resolve()
            if not args.journal_vault.joinpath(".obsidian").is_dir():
                raise ValueError("Choose a directory containing an Obsidian vault.")
        if args.readest_path is not None:
            args.readest_path = args.readest_path.expanduser().resolve()
            if not args.readest_path.exists():
                raise ValueError("Choose an existing Readest statistics.db file or directory.")
    elif not any(dst.exists() for dst in (inst.desk,inst.app,inst.unit,inst.auto,inst.data,inst.conf/"lifeprint")):
        print("Lifeprint is not installed at this path.")
        return
    inst.share.mkdir(parents=True,exist_ok=True)
    with (inst.share / ".lifeprint-install.lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if args.action == "install":
            inst.install_files(args.journal_vault, args.readest_path)
        else:
            inst.uninstall(args.purge)


if __name__=="__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, sqlite3.Error, subprocess.SubprocessError, ImportError, EOFError) as err:
        sys.exit("Lifeprint: "+str(err))
