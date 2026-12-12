"""Run the installed daemon in an isolated XDG tree and measure idle resources."""
import contextlib
import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from lifeprint.config import DEFAULTS, SOURCES, Paths
from lifeprint.database import Event, Stage, connect, transaction
from lifeprint.statistics import publish


def measure():
    with tempfile.TemporaryDirectory() as tmp:
        base=Path(tmp)
        subprocess.run([ROOT/"scripts/install.sh","--stage",base],check=True,stdout=subprocess.DEVNULL)
        paths=Paths(base/"share/lifeprint",base/"config/lifeprint",base/"cache/lifeprint")
        cli=paths.data/"app/lifeprintctl"
        env={**os.environ,"XDG_DATA_HOME":str(base/"share"),"XDG_CONFIG_HOME":str(base/"config"),
             "XDG_CACHE_HOME":str(base/"cache")}
        # Keep the scheduler awake but never contact real host apps during the idle benchmark.
        paths.settings.write_text(json.dumps({"auto-sync": False}))
        start=time.perf_counter()
        proc=subprocess.Popen([cli,"serve"],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        try:
            pulse=paths.cache/"service.json"
            while not pulse.exists():
                if proc.poll() is not None or time.perf_counter()-start>10:
                    raise RuntimeError("Daemon did not start")
                time.sleep(0.005)
            startup=(time.perf_counter()-start)*1000
            while True:
                data=json.loads((paths.cache/"snapshot.json").read_text())
                if not data["auto_sync"]: break
                if proc.poll() is not None or time.perf_counter()-start>110: raise RuntimeError("No initial poll")
                time.sleep(0.04)
            statuses={s:data["sources"][s]["status"] for s in SOURCES}
            def ticks():
                v=(Path("/proc")/str(proc.pid)/"stat").read_text().split()
                return int(v[13])+int(v[14])
            def rss():
                lines=(Path("/proc")/str(proc.pid)/"status").read_text().splitlines()
                return int(next(l for l in lines if l.startswith("VmRSS:")).split()[1])/1024
            before=ticks();t=time.perf_counter();samples=[rss()]
            for _ in range(10):
                time.sleep(2);samples.append(rss())
            duration=time.perf_counter()-t
            cpu=(ticks()-before)/os.sysconf("SC_CLK_TCK")/duration*100
        finally:
            proc.terminate();proc.wait(timeout=100)
        assert proc.returncode==0 and not json.loads(pulse.read_text())["running"]
        with contextlib.closing(connect(paths.db)) as db:
            rows=0
            for src in ("chess","anki","github"):
                stage=Stage(db,DEFAULTS,src)
                for i in range(1826):
                    day=(date(2021,1,1)+timedelta(days=i)).isoformat()
                    stage.add(Event(day,day=day,count=(i*13)%27));rows+=1
                with transaction(db):stage.publish("import:"+src)
            times=[]
            for _ in range(21):
                at=time.perf_counter();publish(db,paths,DEFAULTS);times.append((time.perf_counter()-at)*1000)
            cache = {}
            publish(db,paths,DEFAULTS,cache=cache)
            warm=[]
            for _ in range(21):
                at=time.perf_counter();publish(db,paths,DEFAULTS,cache=cache);warm.append((time.perf_counter()-at)*1000)
        print(json.dumps({"warm_median_ms":round(statistics.median(warm),2),"warm_p95_ms":round(sorted(warm)[19],2),
              "startup_ms":round(startup,1),"idle_seconds":round(duration,1),"cpu_pct_one_core":round(cpu,3),
              "rss_min_mib":round(min(samples),2),"rss_max_mib":round(max(samples),2),"clock_ticks_per_second":os.sysconf("SC_CLK_TCK"),
              "source_states":statuses,"snapshot_fixture_rows":rows,"snapshot_samples":len(times),
              "snapshot_median_ms":round(statistics.median(times),2),"snapshot_p95_ms":round(sorted(times)[19],2),
              "snapshot_bytes":(paths.cache/"snapshot.json").stat().st_size},indent=2))

if __name__=="__main__":
    measure()
