import json
import os
import shutil
import subprocess
from datetime import date, datetime, time, timedelta, timezone

from ..config import now
from ..database import Event, integer, iso_time
from .common import SyncError, name, sequence, web_link

IDENTITY = """query($login:String!){user(login:$login){login contributionsCollection{contributionYears}}}"""
VIEWER = """query{viewer{login contributionsCollection{contributionYears}}}"""
QUERY = """query($login:String!,$from:DateTime!,$to:DateTime!,$after:String){
  user(login:$login){contributionsCollection(from:$from,to:$to){
    totalRepositoriesWithContributedCommits totalCommitContributions hasAnyRestrictedContributions
    commitContributionsByRepository(maxRepositories:100){
      repository{id nameWithOwner isPrivate}
      contributions(first:100,after:$after){nodes{occurredAt commitCount url}
        pageInfo{hasNextPage endCursor}}
    }
  }} rateLimit{remaining resetAt}
}"""


def graphql(query, variables):
    gh = shutil.which("gh") or os.path.expanduser("~/.local/bin/gh")
    if not os.path.isfile(gh):
        raise SyncError("authentication_required", "Install GitHub CLI and run gh auth login.")
    result = subprocess.run([gh, "api", "graphql", "--hostname", "github.com", "--input", "-"],
                            input=json.dumps({"query": query, "variables": variables}), capture_output=True,
                            text=True, timeout=50, env={**os.environ, "GH_PROMPT_DISABLED": "1",
                                                      "GH_DEBUG": "", "NO_COLOR": "1"})
    try:
        body = json.loads(result.stdout)
    except ValueError:
        body = {}
    if result.returncode or "errors" in body:
        message = (result.stderr + str(body.get("errors", ""))).lower()
        if any(x in message for x in ("rate limit", "rate_limit", "429", "abuse")):
            reset = ((body.get("data") or {}).get("rateLimit") or {}).get("resetAt")
            delay = max(60, int((iso_time(reset) - now()).total_seconds())) if reset else 3600
            raise SyncError("rate_limited", "GitHub rate limit reached.", delay)
        if any(x in message for x in ("gh auth", "gh_token", "authenticate", "credentials", "401",
                                       "403", "forbidden", "accessible by", "scope")):
            raise SyncError("authentication_required", "Check gh auth login and your GitHub permissions.")
        if "could not resolve to a user" in message or "not_found" in message:
            raise SyncError("needs_configuration", "GitHub user not found.")
        raise SyncError("disconnected", "GitHub CLI could not complete the query.")
    return body["data"]


def github(cfg, history, add, query=graphql):
    login = cfg["github-user"]
    if login:
        user = query(IDENTITY, {"login": login})["user"]
    else:
        user = query(VIEWER, {})["viewer"]
    if not user:
        raise SyncError("needs_configuration", "GitHub user not found.")
    login = name(user["login"])
    stream = "github:" + login.lower()
    old = history(stream)
    moment = now()
    today = moment.date()
    old_years = set(old.get("years", []))
    years = {integer(x, 1) for x in sequence(user["contributionsCollection"]["contributionYears"])}
    last = date.fromisoformat(old["through"]) if old.get("through") else None
    last_full = date.fromisoformat(old["full"]) if old.get("full") else None
    full = last_full is None or (today - last_full).days >= 30
    restricted = False
    private = set()

    def fetch(start, end):
        nonlocal restricted
        start_at = datetime.combine(start, time.min, timezone.utc)
        end_at = min(datetime.combine(end, time(23, 59, 59), timezone.utc), moment)
        params = {"login": login, "from": start_at.isoformat(), "to": end_at.isoformat(), "after": None}
        seen = set()
        repo_id = None
        counted = 0
        while True:
            coll = query(QUERY, params)["user"]["contributionsCollection"]
            groups = sequence(coll["commitContributionsByRepository"])
            restricted |= bool(coll["hasAnyRestrictedContributions"])
            partial = integer(coll["totalRepositoriesWithContributedCommits"]) > len(groups)
            multi_page = len(groups) > 1 and any(g["contributions"]["pageInfo"]["hasNextPage"] for g in groups)
            # Relay cursors are scoped to one connection. Partition by date if several
            # repositories share the query, then use a cursor only for a single repository.
            if partial or multi_page:
                if start == end:
                    raise SyncError("error", "GitHub capped the repositories for one day. Previous data is available.")
                middle = start + (end - start) // 2
                fetch(start, middle)
                fetch(middle + timedelta(days=1), end)
                return
            next_cursor = None
            for group in groups:
                repo = group["repository"]
                rid = name(repo["id"])
                if params["after"] and rid != repo_id:
                    raise ValueError("A repository changed while reading additional pages.")
                if repo["isPrivate"]:
                    private.add(rid)
                for item in sequence(group["contributions"]["nodes"]):
                    raw_at = item["occurredAt"]
                    at = iso_time(raw_at)
                    n = integer(item["commitCount"])
                    counted += n
                    add(Event(rid + ":" + at.date().isoformat(), at=at, count=n,
                              title=name(repo["nameWithOwner"]), url=web_link(item.get("url"), {"github.com"}),
                              meta={"repository": repo["nameWithOwner"], "private": repo["isPrivate"]}))
                page = group["contributions"]["pageInfo"]
                if page["hasNextPage"]:
                    next_cursor = name(page["endCursor"])
                    repo_id = rid
            if not next_cursor:
                if counted != integer(coll["totalCommitContributions"]) and not coll["hasAnyRestrictedContributions"]:
                    raise SyncError("error", "The GitHub commit count differs across pages.")
                return
            if next_cursor in seen:
                raise ValueError("GitHub returned a repeated page cursor.")
            seen.add(next_cursor)
            params["after"] = next_cursor

    for year in sorted(years | {today.year}):
        start, end = date(year, 1, 1), min(date(year, 12, 31), today)
        if not full and year in old_years and last:
            start = max(start, last - timedelta(days=7))
        if start <= end:
            fetch(start, end)
    note = "GitHub · " + login + " · Commits visible to your account."
    if private:
        note += " Private repositories are included."
    if restricted:
        note += " Some contributions are hidden."
    return stream, {"years": sorted(years | old_years | {today.year}), "through": today.isoformat(),
                    "full": today.isoformat() if full else last_full.isoformat()}, note
