import io
import json
import subprocess
import tempfile
import unittest
import urllib.error
from contextlib import contextmanager
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from lifeprint.adapters import anki, chess, github, local_git
from lifeprint.adapters.common import SyncError, Transport
from lifeprint.database import anki_days, cursor_for, detail, effective
from lifeprint.service import run_source
from lifeprint.statistics import snapshot
from test_core import Store


class FakeNet:
    def __init__(self, values):
        self.values = values
        self.calls = []

    def json(self, url, **kwargs):
        key = kwargs.get("data", {}).get("action", url)
        self.calls.append((key, kwargs.get("data", {}).get("params", {})))
        if url.endswith("/api/v1") and key not in self.values:
            return {"result": None, "error": "legacy endpoint"}
        result = self.values[key]
        if isinstance(result, Exception):
            raise result
        if callable(result):
            result = result(self.calls[-1][1])
        return result

    def conditional_json(self, url, validators):
        value = self.json(url)
        return (None, validators) if value == 304 else (value, {"etag": "test"})

    def ndjson(self, url):
        self.calls.append((url,{}))
        yield from self.values["stream"]()


class ChessTests(Store):
    def test_chesscom_closed_archives_and_idempotent_open_month(self):
        cfg={**self.cfg,"chesscom-user":"player"}
        base=chess.PUBLIC+"player/games/"
        month="2022/01"
        game={"uuid":"u1","end_time":1641081600,"white":{"username":"Player"},"black":{"username":"other"}}
        net=FakeNet({base+"archives":{"archives":[base+month]},base+month:{"games":[game,game]}})
        for _ in range(2):self.assertTrue(run_source(self.db,self.paths,cfg,"chess",net=net))
        self.assertEqual(sum(effective(self.db,"chess").values()),1)
        self.assertEqual([key for key,_ in net.calls].count(base+month),1)

    def test_chesscom_rejects_unrelated_archive_and_missing_timestamp(self):
        base=chess.PUBLIC+"player/games/"
        for index,extras in [(["https://elsewhere.invalid/a"],{}),([base+"2024/01"],
                {base+"2024/01":{"games":[{"uuid":"1","white":{"username":"player"},"black":{"username":"b"}}]}})]:
            net=FakeNet({base+"archives":{"archives":index},**extras})
            self.assertFalse(run_source(self.db,self.paths,{**self.cfg,"chesscom-user":"player"},"chess",net=net))
            self.assertEqual(effective(self.db,"chess"),{})

    def test_chesscom_not_modified_uses_cached_archives(self):
        cfg={**self.cfg,"chesscom-user":"player"}
        base=chess.PUBLIC+"player/games/"
        month=datetime.now(timezone.utc).strftime("%Y/%m")
        game={"uuid":"g","end_time":1641081600,"white":{"username":"player"},"black":{"username":"b"}}
        net=FakeNet({base+"archives":{"archives":[base+month]},base+month:{"games":[game]}})
        self.assertTrue(run_source(self.db,self.paths,cfg,"chess",net=net))
        net.values={key:304 for key in net.values}
        self.assertTrue(run_source(self.db,self.paths,cfg,"chess",net=net))
        self.assertEqual(sum(effective(self.db,"chess").values()),1)

    def test_chesscom_empty_and_bad_account(self):
        cfg={**self.cfg,"chesscom-user":"player"}
        base=chess.PUBLIC+"player/games/archives"
        self.assertTrue(run_source(self.db,self.paths,cfg,"chess",net=FakeNet({base:{"archives":[]}})))
        self.assertFalse(run_source(self.db,self.paths,cfg,"chess",net=FakeNet({base:SyncError("needs_configuration","404")})))

    def test_lichess_stream_increment_and_long_running_game(self):
        cfg={**self.cfg,"chess-provider":"lichess","lichess-user":"player"}
        game={"id":"1234ABCD","status":"mate","lastMoveAt":1709164800000,
              "players":{"white":{"user":{"name":"A"}},"black":{"user":{"name":"B"}}}}
        ongoing={"id":"1234EFGH","status":"started"}
        net=FakeNet({"stream":lambda:iter([game,ongoing])})
        self.assertTrue(run_source(self.db,self.paths,cfg,"chess",net=net))
        self.assertIn("since=0",net.calls[-1][0])
        net.values["stream"]=lambda:iter([game,{"id":"1234EEEE","status":"aborted"}])
        net.values[chess.LICHESS+"/game/export/1234EFGH?moves=false"]={**game,"id":"1234EFGH"}
        self.assertTrue(run_source(self.db,self.paths,cfg,"chess",net=net))
        self.assertNotIn("since=0",net.calls[-1][0])
        self.assertEqual(sum(effective(self.db,"chess").values()),2)
        self.assertEqual(cursor_for(self.db,"chess:lichess:player")["pending"],[])

    def test_lichess_incomplete_stream_preserves_cursor(self):
        cfg={**self.cfg,"chess-provider":"lichess","lichess-user":"player"}
        def partial():
            yield {"id":"01234567","status":"draw","lastMoveAt":1735600000000,"players":{"white":{},"black":{}}}
            raise SyncError("disconnected","interrupted")
        self.assertFalse(run_source(self.db,self.paths,cfg,"chess",net=FakeNet({"stream":partial})))
        self.assertEqual(effective(self.db,"chess"),{})
        self.assertEqual(cursor_for(self.db,"chess:lichess:player"),{})
        self.assertTrue(run_source(self.db,self.paths,cfg,"chess",net=FakeNet({"stream":lambda:iter([])})))


class AnkiTests(Store):
    def net(self):
        rid=1709164800000
        row=[rid,1510000000000,1,3,6,4,2500,1200,1]
        ok=lambda r:{"result":r,"error":None}
        return FakeNet({"version":ok(6),"apiReflect":ok({"actions":list(anki.ACTIONS)}),
                        "deckNames":ok(["Study","Study::Unit"]),"getActiveProfile":ok("main"),
                        "getLatestReviewID":ok(rid),"cardReviews":ok([row])})

    def test_backfill_increment_and_nested_deck_dedup(self):
        net=self.net()
        for _ in range(2):self.assertTrue(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        self.assertEqual(sum(effective(self.db,"anki").values()),1)
        self.assertEqual(sum(a=="cardReviews" for a,_ in net.calls),2)
        self.assertTrue(all(p["startID"]==0 for a,p in net.calls if a=="cardReviews"))
        rid=1709251200000
        net.values["getLatestReviewID"]={"result":rid,"error":None}
        net.values["cardReviews"]={"result":[[rid,1510000000000,1,4,6,4,2400,800,1]],"error":None}
        run_source(self.db,self.paths,self.cfg,"anki",net=net)
        self.assertEqual(sum(effective(self.db,"anki").values()),2)
        self.assertEqual([p["startID"] for a,p in net.calls if a=="cardReviews"][-1],1709164800000)

    def test_rpc_only_authentication_reuses_the_verified_transport(self):
        net = self.net()
        original = net.json
        marker = object()
        rpc_keys = []
        def request(url, **kwargs):
            if url.endswith("/api/v1"):
                rpc_keys.append(kwargs["local_key"])
                if kwargs["local_key"] is None:
                    raise SyncError("authentication_required", "Authentication required.")
                return {"jsonrpc": "2.0", "result": {"items": [], "nextCursor": None}}
            return original(url, **kwargs)
        with patch.object(net, "json", side_effect=request), patch("shutil.which", return_value="secret-tool"), \
                patch.object(anki, "AnkiCredentials", return_value=marker):
            self.assertTrue(run_source(self.db, self.paths, self.cfg, "anki", net=net))
        self.assertEqual(rpc_keys, [None, marker])

    def test_profile_switch_rolls_back(self):
        net=self.net()
        profiles=iter(["before","after"])
        net.values["getActiveProfile"]=lambda p:{"result":next(profiles),"error":None}
        self.assertFalse(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        self.assertEqual(effective(self.db,"anki"),{})

    def test_weekly_reconcile_late_reviews(self):
        net=self.net()
        with patch("lifeprint.adapters.anki.now",return_value=datetime(2024,3,1,tzinfo=timezone.utc)):
            self.assertTrue(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        net.values["cardReviews"]["result"].append([1709000000000,1510000000000,1,3,6,4,2500,1200,1])
        with patch("lifeprint.adapters.anki.now",return_value=datetime(2024,3,9,tzinfo=timezone.utc)):
            self.assertTrue(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        self.assertEqual(sum(effective(self.db,"anki").values()),2)

    def test_rpc_enriches_only_selected_decks_without_counting_twice(self):
        from lifeprint.focus import save
        from lifeprint.routines import measure
        from lifeprint.config import get_zone
        net = self.net()
        calls = []
        def page(params):
            calls.append(params.get("deck"))
            item = {"id":"1709164800000","cardId":"1640000000000","rating":"good","kind":"review","elapsedMs":1200}
            return {"jsonrpc":"2.0","result":{"items":[item],"nextCursor":None}}
        net.values["http://127.0.0.1:8765/api/v1"] = page
        save(self.db, "plans:goals", [
            dict(id="reviews", title="Reviews", period="week", metric="deck", query="study", target=20)
        ])
        self.assertTrue(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        self.assertEqual(calls,[None,{"name":"Study"},{"name":"Study::Unit"}])
        self.assertEqual(sum(effective(self.db,"anki").values()),1)
        self.assertEqual(sum(measure(self.db,"deck","Study","2024-03-02",get_zone()).values()),1)

    def test_readonly_rpc_all_reviews_paged_and_incremental(self):
        net=self.net()
        rid=1709164800000
        def page(params):
            if params.get("afterId"):
                self.assertEqual(params["afterId"],str(rid + 1))
                return {"jsonrpc":"2.0","id":1,"result":{"items":[],"nextCursor":None}}
            n=rid + int("cursor" in params)
            self.assertNotIn("deck",params)
            return {"jsonrpc":"2.0","id":1,"result":{"items":[{"id":str(n),"cardId":"1640000000000",
                "rating":"good","kind":"review","elapsedMs":1200}],"nextCursor":None if n>rid else "page2"}}
        net.values["http://127.0.0.1:8765/api/v1"]=page
        for _ in range(2):self.assertTrue(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        self.assertEqual(sum(effective(self.db,"anki").values()),2)
        self.assertFalse(any(a in ("cardReviews","getLatestReviewID") for a,_ in net.calls))

    def test_complete_verified_scan_retires_undone_review_but_keeps_history(self):
        net = self.net()
        items = [{"id": str(1709164800000 + n), "cardId": "1640000000000",
                  "rating": "good", "kind": "review", "elapsedMs": 1200} for n in range(2)]
        net.values["http://127.0.0.1:8765/api/v1"] = lambda p: {
            "jsonrpc": "2.0", "result": {"items": items, "nextCursor": None}}
        for day, count in ((1, 2), (2, 2), (9, 1)):
            with patch.object(anki, "now", return_value=datetime(2024, 3, day, tzinfo=timezone.utc)):
                self.assertTrue(run_source(self.db, self.paths, self.cfg, "anki", net=net))
            self.assertEqual(sum(effective(self.db, "anki").values()), count)
            del items[1:]
        self.assertEqual(self.db.execute("SELECT count(*) FROM activity_events").fetchone()[0], 2)

    def test_daily_fallback_and_selected_decks(self):
        net=self.net()
        net.values["apiReflect"]={"result":{"actions":["version","deckNames","getNumCardsReviewedByDay"]},"error":None}
        net.values["getNumCardsReviewedByDay"]={"result":[["2024-03-01",16]],"error":None}
        self.assertTrue(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        self.assertEqual(effective(self.db,"anki"),{"2024-03-01":16})
        self.assertIn("2024-03-01",self.db.execute("SELECT note FROM sync_state WHERE source='anki'").fetchone()[0])
        cfg={**self.cfg,"anki-decks":"Study"}
        self.assertFalse(run_source(self.db,self.paths,cfg,"anki",net=net))

    def test_review_types_profile_and_empty(self):
        cfg={**self.cfg,"anki-all-types":False}
        net=self.net()
        net.values["cardReviews"]["result"][0][3]=0
        self.assertTrue(run_source(self.db,self.paths,cfg,"anki",net=net))
        self.assertEqual(effective(self.db,"anki"),{})
        net=self.net()
        run_source(self.db,self.paths,self.cfg,"anki",net=net)
        net.values["getActiveProfile"]["result"]="another"
        net.values["deckNames"]["result"]=[]
        run_source(self.db,self.paths,self.cfg,"anki",net=net)
        self.assertEqual(effective(self.db,"anki"),{})

    def test_malformed_row_and_offline(self):
        net=self.net()
        net.values["cardReviews"]["result"].append([1,2,3])
        self.assertFalse(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        self.assertEqual(effective(self.db,"anki"),{})
        offline=FakeNet({"version":SyncError("disconnected","offline")})
        self.assertFalse(run_source(self.db,self.paths,self.cfg,"anki",net=offline))

    def test_older_endpoint_returns_raw_legacy_error(self):
        net=self.net()
        net.values["http://127.0.0.1:8765/api/v1"]="unsupported action"
        self.assertTrue(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        self.assertEqual(sum(effective(self.db,"anki").values()),1)

    def test_auth_does_not_leak_response(self):
        net=FakeNet({"version":{"result":None,"error":"invalid API key [sensitive-value]"}})
        with patch("shutil.which", return_value=None):
            self.assertFalse(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        diag=(self.paths.cache/"diagnostics.json").read_text()
        self.assertIn("authentication_required",diag)
        self.assertNotIn("sensitive-value",diag)

    def test_offline_preserves_cached_stream_across_port_changes_and_polls_promptly(self):
        from lifeprint.service import initialize
        import time
        net=self.net()
        self.assertTrue(run_source(self.db,self.paths,self.cfg,"anki",net=net))
        self.assertEqual(sum(effective(self.db,"anki").values()),1)
        # Changing port or closing Anki must never wipe out cached Anki heatmap counts!
        initialize(self.db,{**self.cfg,"anki-port":8760})
        self.assertEqual(sum(effective(self.db,"anki").values()),1)
        # Even if stream was previously blanked, initialize recovers it from history
        self.db.execute("UPDATE source_config SET stream='' WHERE source='anki'")
        initialize(self.db,self.cfg)
        self.assertEqual(sum(effective(self.db,"anki").values()),1)
        # Repeated offline checks keep cached data intact and poll at interval-anki (not multi-hour backoff)
        offline=FakeNet({"version":SyncError("disconnected","offline")})
        for _ in range(6):
            self.assertFalse(run_source(self.db,self.paths,self.cfg,"anki",net=offline))
        self.assertEqual(sum(effective(self.db,"anki").values()),1)
        retry_at=self.db.execute("SELECT retry_at FROM sync_state WHERE source='anki'").fetchone()[0]
        self.assertLessEqual(retry_at - time.time(), self.cfg["interval-anki"] + 5)

    def test_changing_filters_does_not_recover_an_unrelated_cached_deck(self):
        from lifeprint.service import initialize
        cfg = {**self.cfg, "anki-decks": "A"}
        net = self.net()
        net.values["deckNames"] = {"result": ["A"], "error": None}
        initialize(self.db, cfg)
        self.assertTrue(run_source(self.db, self.paths, cfg, "anki", net=net))
        self.assertTrue(effective(self.db, "anki"))
        initialize(self.db, self.cfg)
        self.assertEqual(effective(self.db, "anki"), {})

    def test_study_minutes_from_legacy_rpc_summary_and_legacy_backfill(self):
        # Legacy cardReviews records elapsed_ms (row[7]) and aggregates whole minutes per study day.
        rid = 1709164800000  # 2024-02-29T00:00:00Z -> 2024-02-29 07:00+07 (day 2024-02-29)
        net = self.net()
        net.values["cardReviews"] = {"result": [
            [rid, 1510000000000, 1, 3, 6, 4, 2500, 45_000, 1],
            [rid + 10_000, 1510000000001, 1, 3, 6, 4, 2500, 95_000, 1],
            [rid + 86_400_000, 1510000000002, 1, 3, 6, 4, 2500, 25_000, 1],
        ], "error": None}
        net.values["getLatestReviewID"] = {"result": rid + 86_400_000, "error": None}
        self.assertTrue(run_source(self.db, self.paths, self.cfg, "anki", net=net))
        self.assertEqual(anki_days(self.db), {"2024-02-29": (2, 2), "2024-03-01": (1, 0)})
        snap = snapshot(self.db, self.cfg, datetime(2024, 3, 1, 12, tzinfo=timezone.utc))["sources"]["anki"]
        self.assertEqual(snap["days"], {"2024-02-29": 2, "2024-03-01": 1})
        self.assertEqual(snap["study_minutes"], {"2024-02-29": 2, "2024-03-01": 0})
        self.assertEqual(detail(self.db, "anki", "2024-02-29")["study_minutes"], 2)
        self.assertEqual(detail(self.db, "anki", "2024-03-01")["study_minutes"], 0)
        self.assertEqual(detail(self.db, "anki", "2024-03-02")["study_minutes"], 0)

        # Simulate a legacy cursor saved before rules=2 and wipe elapsed_ms in DB: next sync backfills from 0.
        stream = self.db.execute("SELECT stream FROM source_config WHERE source='anki'").fetchone()[0]
        cur = cursor_for(self.db, stream)
        cur.pop("rules", None)
        self.db.execute("UPDATE history SET cursor=? WHERE stream=?", (json.dumps(cur), stream))
        self.db.execute("UPDATE activity_events SET metadata_json='{}' WHERE stream=?", (stream,))
        self.assertIsNone(anki_days(self.db)["2024-02-29"][1])
        self.assertTrue(run_source(self.db, self.paths, self.cfg, "anki", net=net))
        self.assertEqual(anki_days(self.db), {"2024-02-29": (2, 2), "2024-03-01": (1, 0)})

        # Daily summary fallback leaves study_minutes as None (unavailable).
        net_sum = self.net()
        net_sum.values["apiReflect"] = {"result": {"actions": ["version", "deckNames", "getNumCardsReviewedByDay"]}, "error": None}
        net_sum.values["getNumCardsReviewedByDay"] = {"result": [["2024-03-05", 12]], "error": None}
        net_sum.values["getActiveProfile"] = {"result": "summary_prof", "error": None}
        self.assertTrue(run_source(self.db, self.paths, self.cfg, "anki", net=net_sum))
        self.assertEqual(anki_days(self.db), {"2024-03-05": (12, None)})

        # JSON-RPC /api/v1 reviews.list also records elapsedMs into study_minutes.
        net_rpc = self.net()
        net_rpc.values["getActiveProfile"] = {"result": "rpc_prof", "error": None}
        net_rpc.values["http://127.0.0.1:8765/api/v1"] = lambda p: {"jsonrpc": "2.0", "id": 1, "result": {
            "items": [{"id": str(rid), "cardId": "1640000000000", "rating": "good", "kind": "review", "elapsedMs": 125_000}],
            "nextCursor": None}}
        self.assertTrue(run_source(self.db, self.paths, self.cfg, "anki", net=net_rpc))
        self.assertEqual(anki_days(self.db), {"2024-02-29": (1, 2)})


class GitHubTests(Store):
    def query(self, callback):
        def send(query,variables):
            if query==github.VIEWER:
                return {"viewer":{"login":"account","contributionsCollection":{"contributionYears":[2024]}}}
            self.assertEqual(query,github.QUERY)
            self.assertNotIn("contributionCalendar",query)
            return {"user":{"contributionsCollection":callback(variables)}}
        return send

    def group(self, repo, rows, nxt=None):
        return {"repository":{"id":repo,"nameWithOwner":"a/"+repo,"isPrivate":True},
                "contributions":{"nodes":[{"occurredAt":day+"T00:00:00Z","commitCount":n,"url":"https://github.com/a/r"}
                                          for day,n in rows],"pageInfo":{"hasNextPage":nxt is not None,"endCursor":nxt}}}
    def collect(self,groups,total,repos=None):
        return {"commitContributionsByRepository":groups,"totalCommitContributions":total,
                "totalRepositoriesWithContributedCommits":len(groups) if repos is None else repos,
                "hasAnyRestrictedContributions":False}
    def sync(self,callback):
        fixed=datetime(2024,12,31,16,tzinfo=timezone.utc)
        with patch("lifeprint.adapters.github.now",return_value=fixed):
            return run_source(self.db,self.paths,self.cfg,"github",
                              adapter=lambda cfg,h,a:github.github(cfg,h,a,self.query(callback)))

    def test_commit_only_per_repository_and_pagination(self):
        calls=[]
        def pages(v):
            calls.append(dict(v))
            if v["after"] is None:return self.collect([self.group("abc",[("2024-02-29",3)],"next")],8)
            self.assertEqual(v["after"],"next")
            return self.collect([self.group("abc",[("2024-03-01",5)])],8)
        self.assertTrue(self.sync(pages))
        self.assertEqual(effective(self.db,"github"),{"2024-02-29":3,"2024-03-01":5})
        self.assertTrue(self.sync(lambda v:self.collect([],0)))
        self.assertEqual(len(calls),2)
        self.assertEqual(sum(effective(self.db,"github").values()),8)

    def test_multiple_repository_cursors_split_disjoint_windows(self):
        calls=[]
        def split(v):
            calls.append(v.copy())
            if len(calls)==1:return self.collect([self.group("a",[],"cursorA"),self.group("b",[])],5)
            if v["from"].startswith("2024-01-01"):
                return self.collect([self.group("a",[("2024-01-01",2)])],2)
            return self.collect([self.group("b",[("2024-12-31",3)])],3)
        self.assertTrue(self.sync(split))
        self.assertEqual(len(calls),3)
        self.assertEqual(sum(effective(self.db,"github").values()),5)
        self.assertTrue(all(v["after"] is None for v in calls))

    def test_gh_incomplete_repeated_cursor_or_invalid(self):
        self.sync(lambda v:self.collect([self.group("r",[("2024-12-29",5)])],5))
        for cb in (lambda v:self.collect([self.group("r",[("2024-12-31",2)])],99),
                   lambda v:self.collect([self.group("r",[],"repeat")],2),
                   lambda v:{"malformed":True}):
            self.assertFalse(self.sync(cb))
            self.assertEqual(effective(self.db,"github"),{"2024-12-29":5})

    def test_gh_auth_rate_network_failures_without_secret(self):
        for err,status in [("HTTP 401 BADSECRET","authentication_required"),("rate limit exceeded","rate_limited"),
                           ("network unavailable","disconnected")]:
            with self.subTest(status=status),patch("os.path.isfile",return_value=True),patch("subprocess.run",
                return_value=SimpleNamespace(stdout="",stderr=err,returncode=1)):
                with self.assertRaises(SyncError) as caught:github.graphql("",{})
                self.assertEqual(caught.exception.status,status)
                self.assertNotIn("BADSECRET",str(caught.exception))

    def test_incremental_overlap(self):
        self.assertTrue(self.sync(lambda v:self.collect([],0)))
        calls=[]
        self.assertTrue(self.sync(lambda v:(calls.append(v.copy()) or self.collect([],0))))
        self.assertTrue(calls[0]["from"].startswith("2024-12-24"))


class TransportTests(unittest.TestCase):
    def test_ndjson_blank_lines_malformed_trailing_record(self):
        @contextmanager
        def lines(*_,**kw):
            yield io.BytesIO(b'{"id":1}\n\n{"id":2}\ninvalid')
        n=Transport()
        with patch.object(n,"open",lines):
            it=n.ndjson("https://example.invalid")
            self.assertEqual(next(it),{"id":1})
            self.assertEqual(next(it),{"id":2})
            with self.assertRaises(ValueError):next(it)

    def test_conditional_headers_and_304(self):
        exc=urllib.error.HTTPError("https://invalid.test",304,"not modified",{},io.BytesIO())
        op=MagicMock();op.open.side_effect=exc
        with patch("urllib.request.build_opener",return_value=op):
            data,tag=Transport().conditional_json("https://invalid.test",{"etag":"abc"})
        self.assertIsNone(data)
        self.assertEqual(tag["etag"],"abc")
        self.assertEqual(op.open.call_args.args[0].get_header("If-none-match"),"abc")

    def test_http_status_mapping(self):
        for code,status in [(401,"authentication_required"),(403,"authentication_required"),
                            (404,"needs_configuration"),(429,"rate_limited"),(503,"disconnected")]:
            exc=urllib.error.HTTPError("https://invalid.test",code,"test",{"Retry-After":"120"} if code==429 else {},io.BytesIO())
            op=MagicMock();op.open.side_effect=exc
            with self.subTest(code=code),patch("urllib.request.build_opener",return_value=op),self.assertRaises(SyncError) as c:
                Transport().json("https://invalid.test")
            self.assertEqual(c.exception.status,status)
            if code==429:self.assertEqual(c.exception.wait,120)


class LocalTests(Store):
    def test_local_git_real_incremental_dedup_and_author_filter(self):
        repo=self.paths.data/"repository"
        subprocess.run(["git","init","-q",repo],check=True)
        cfg={**self.cfg,"local-repos":str(repo),"local-email":"author@example.invalid"}
        self.assertTrue(run_source(self.db,self.paths,cfg,"local_git"))
        for email in ("author@example.invalid","someone@example.invalid"):
            subprocess.run(["git","-C",repo,"-c","user.name=Test","-c","user.email="+email,
                            "-c","commit.gpgSign=false","commit","--allow-empty","-qm","Test event"],check=True)
        for _ in range(2):self.assertTrue(run_source(self.db,self.paths,cfg,"local_git"))
        self.assertEqual(sum(effective(self.db,"local_git").values()),1)
        self.assertEqual(effective(self.db,"github"),{})

    def test_local_git_invalid_configuration(self):
        for cfg in [self.cfg,{**self.cfg,"local-repos":str(self.paths.data)}]:
            self.assertFalse(run_source(self.db,self.paths,cfg,"local_git"))
        self.assertEqual(effective(self.db,"local_git"),{})
