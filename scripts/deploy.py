"""Install Lifeprint in user XDG directories or rehearse the installation under --stage."""
import argparse
import contextlib
import fcntl
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UUID = "lifeprint@phu"
UNIT = "lifeprint.service"
MARK = "X-Lifeprint-Managed"


def run(args, **kw):
    return subprocess.run(args, capture_output=True, text=True, timeout=35, **kw)


def require_run(args, **kw):
    p = run(args, **kw)
    if p.returncode:
        raise RuntimeError((p.stderr or p.stdout or "Unable to run the command.").strip())
    return p.stdout.strip()


def dir_env(var, fallback):
    p = Path(os.environ.get(var) or Path.home() / fallback)
    return p if p.is_absolute() else Path.home() / fallback


class Install:
    def __init__(self, stage):
        self.stage = stage
        self.share = stage / "share" if stage else dir_env("XDG_DATA_HOME", ".local/share")
        self.conf = stage / "config" if stage else dir_env("XDG_CONFIG_HOME", ".config")
        self.cache = stage / "cache" if stage else dir_env("XDG_CACHE_HOME", ".cache")
        self.data = self.share / "lifeprint"
        self.app = self.data / "app"
        self.cli = self.app / "lifeprintctl"
        self.desk = self.share / "cinnamon/desklets" / UUID
        self.unit = self.conf / "systemd/user" / UNIT
        self.auto = self.conf / "autostart/lifeprint.desktop"
        self.env = {**os.environ, "XDG_CONFIG_HOME": str(self.conf), "XDG_DATA_HOME": str(self.share),
                    "XDG_CACHE_HOME": str(self.cache)}
        self.backup_dir = self.data / "backups" / datetime.now().strftime("install-%Y%m%d-%H%M%S-%f")

    def control(self, *args):
        return require_run([self.cli, *args], env=self.env)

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
        if target.is_symlink():
            return False
        if target.is_dir():
            return (target / ".lifeprint-owned").is_file()
        return target.is_file() and MARK in target.read_text(encoding="utf-8", errors="replace")

    def guard(self, target):
        if (target.exists() or target.is_symlink()) and not self.owned(target):
            raise RuntimeError("A different application already uses " + str(target))

    def copy_backup(self, target):
        self.backup_dir.mkdir(mode=0o700,parents=True,exist_ok=True)
        dest = self.backup_dir / target.name
        if target.is_dir():
            shutil.copytree(target, dest, symlinks=True)
        else:
            shutil.copy2(target, dest)

    def install_files(self, journal_vault, readest_path=None):
        for dest in (self.app,self.desk,self.unit,self.auto):
            self.guard(dest)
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
        for dest in (self.app,self.desk,self.unit):
            dest.parent.mkdir(parents=True,exist_ok=True)
        with contextlib.ExitStack() as stack:
            files = []
            for dest in (self.app,self.desk,self.unit):
                tmpdir = Path(stack.enter_context(tempfile.TemporaryDirectory(dir=dest.parent)))
                fresh = tmpdir / dest.name
                if dest == self.app:
                    fresh.mkdir()
                    shutil.copytree(ROOT / "lifeprint", fresh / "lifeprint",
                                    ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
                    shutil.copy2(ROOT / "scripts/lifeprintctl", fresh / "lifeprintctl")
                elif dest == self.desk:
                    shutil.copytree(ROOT / "desklet" / UUID, fresh)
                    assert json.loads((fresh / "metadata.json").read_text())["uuid"] == UUID
                    json.loads((fresh / "settings-schema.json").read_text())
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
                    (fresh / ".lifeprint-owned").write_text(UUID + "\n")
                if dest.exists():
                    self.copy_backup(dest)
                files.append((dest, fresh, tmpdir / "previous"))
            previous_service = False
            if not self.stage and self.cli.exists():
                previous_service = bool(json.loads(self.control("status"))["service_running"])
                if previous_service:
                    if self.bus() and run(["systemctl","--user","is-active","--quiet",UNIT]).returncode == 0:
                        require_run(["systemctl","--user","stop",UNIT])
                    else:
                        self.stop_fallback()
            applied = []
            try:
                for dest, fresh, old in files:
                    if dest.exists():
                        dest.rename(old)
                    applied.append((dest,old))
                    fresh.rename(dest)
                print(self.control(*init_args))
                if journal_vault is not None:
                    print(self.control("sync", "journal"))
                if readest_path is not None:
                    print(self.control("sync", "readest"))
            except BaseException:
                for dest,old in reversed(applied):
                    if dest.is_dir(): shutil.rmtree(dest)
                    else: dest.unlink(missing_ok=True)
                    if old.exists(): old.rename(dest)
                if previous_service:
                    self.start()
                raise
        saved_settings = self.conf / "lifeprint/desklet-settings-backup" / (UUID + ".json")
        native_settings = self.conf / "cinnamon/spices" / UUID / (UUID + ".json")
        if saved_settings.is_file() and not native_settings.exists():
            native_settings.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(saved_settings, native_settings)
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
        print("Status", self.control("status"))

    def bus(self):
        return shutil.which("systemctl") and run(["systemctl","--user","show","--property=Version"]).returncode == 0

    def start(self):
        if self.bus():
            require_run(["systemctl","--user","daemon-reload"])
            was_active = run(["systemctl","--user","is-active","--quiet",UNIT]).returncode == 0
            require_run(["systemctl","--user","enable","--now",UNIT])
            if was_active:
                require_run(["systemctl","--user","restart",UNIT])
            require_run(["systemctl","--user","is-active",UNIT])
            if self.owned(self.auto): self.auto.unlink()
            print("systemd: active,",require_run(["systemctl","--user","is-enabled",UNIT]))
        else:
            self.auto.parent.mkdir(parents=True,exist_ok=True)
            quoted = str(self.cli).replace("\\","\\\\").replace('"','\\"').replace("$","\\$").replace(chr(96),"\\"+chr(96)).replace("%","%%")
            self.auto.write_text("[Desktop Entry]\nType=Application\nName=Lifeprint\n" +
                                 f'Exec="{quoted}" serve\nTerminal=false\n{MARK}=true\n')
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
                if not proc.exists() or not json.loads(state.read_text())["running"]: return
                time.sleep(0.5)
            raise RuntimeError("The service is finishing a sync. Try uninstalling after it stops.")
        except ProcessLookupError:
            return

    def uninstall(self, purge):
        for dst in (self.desk,self.app,self.unit,self.auto):
            self.guard(dst)
        if purge and input("Type PURGE lifeprint to delete Lifeprint history, backups, and settings: ") != "PURGE lifeprint":
            print("Canceled.")
            return
        native = self.conf / "cinnamon/spices" / UUID
        if native.exists() and not self.stage:
            dst = self.conf / "lifeprint/desklet-settings-backup"
            shutil.copytree(native,dst,dirs_exist_ok=True)
        if not self.stage:
            self.activation(False)
            if self.bus() and self.unit.exists():
                require_run(["systemctl","--user","disable","--now",UNIT])
            self.stop_fallback()
        for dst in (self.unit,self.auto): dst.unlink(missing_ok=True)
        for dst in (self.app,self.desk):
            if dst.exists(): shutil.rmtree(dst)
        if not self.stage and self.bus():
            require_run(["systemctl","--user","daemon-reload"])
        if purge:
            for dst in (self.data,self.conf/"lifeprint",self.cache/"lifeprint",native):
                if dst.exists(): shutil.rmtree(dst)
        print("Lifeprint was removed." if purge else "Lifeprint was removed. Your database, backups, and settings are available.")

    def check(self):
        for p in (self.desk/"metadata.json",self.desk/"desklet.js",self.desk/"settings-schema.json",
                  self.cli,self.app/"lifeprint/analytics.py",self.app/"lifeprint/charts.py",
                  self.app/"lifeprint/stats_ui.py",self.unit,self.data/"lifeprint.sqlite3",
                  self.conf/"lifeprint/config.json",self.cache/"lifeprint/snapshot.json"):
            print(("OK   " if p.is_file() else "MISSING"),p)
        if not self.cli.is_file(): raise RuntimeError("Lifeprint is not installed at this path.")
        for mod in ("analytics.py", "charts.py", "stats_ui.py", "ui/index.html", "ui/vendor/echarts.bundle.min.js"):
            if not (self.app / "lifeprint" / mod).is_file():
                raise RuntimeError("The backend is missing " + mod)
        metadata = json.loads((self.desk / "metadata.json").read_text())
        if metadata.get("uuid") != UUID or not self.unit.is_file() or not self.data.joinpath("lifeprint.sqlite3").is_file():
            raise RuntimeError("An installation component is missing.")
        for name in ("desklet.js","calendar.js","heatmap.js","demo.js","summary.js","settings-schema.json","stylesheet.css","stats-symbolic.svg"):
            if not self.desk.joinpath(name).is_file():
                raise RuntimeError("The desklet is missing " + name)
        print(self.control("status"))
        if not self.stage:
            from gi.repository import Gio
            entries = Gio.Settings.new("org.cinnamon").get_strv("enabled-desklets")
            active = [e for e in entries if e.split(":",1)[0] == UUID]
            print("Cinnamon enabled-desklets:", active)
            if shutil.which("gdbus"):
                result = run(["gdbus","call","--session","--dest","org.Cinnamon","--object-path","/org/Cinnamon",
                              "--method","org.Cinnamon.GetRunningXletUUIDs","desklet"])
                print("Cinnamon reports the desklet as loaded", (UUID in result.stdout) if result.returncode == 0 else "unavailable")
        if not self.stage and self.bus():
            for query in ("is-active","is-enabled"):
                print(query,run(["systemctl","--user",query,UNIT]).stdout.strip())


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser()
    p.add_argument("action",choices=("install","uninstall","check"))
    p.add_argument("--stage",type=Path,help="Isolated test directory without desktop or systemd integration")
    p.add_argument("--purge",action="store_true")
    p.add_argument("--journal-vault",type=Path,help="Connect an Obsidian vault during installation")
    p.add_argument("--readest-path",type=Path,help="Connect a Readest statistics.db or directory during installation")
    args = p.parse_args()
    if (args.journal_vault is not None or args.readest_path is not None) and args.action != "install":
        p.error("--journal-vault and --readest-path are install options")
    inst = Install(args.stage.resolve() if args.stage else None)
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
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError, ImportError, EOFError) as err:
        sys.exit("Lifeprint: "+str(err))
