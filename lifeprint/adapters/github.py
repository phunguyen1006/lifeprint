import json
import os
import shutil
import subprocess
from datetime import date, datetime, time, timedelta, timezone

from ..config import now
from ..database import Event, integer, iso_time
from .common import SyncError, name, sequence, web_link

IDENTITY = """query($login:String!){viewer{id} user(login:$login){id login contributionsCollection{contributionYears}}}"""
VIEWER = """query{viewer{id login contributionsCollection{contributionYears}}}"""
QUERY = """query($login:String!,$from:DateTime!,$to:DateTime!,$after:String){
  viewer{id} user(login:$login){id contributionsCollection(from:$from,to:$to){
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


def _flag(value):
    if type(value) is not bool:
        raise ValueError("Invalid GitHub visibility or pagination flag.")
    return value


def github(cfg, history, add, query=graphql):
    login = cfg["github-user"]
    identity = query(IDENTITY, {"login": login}) if login else query(VIEWER, {})
    user = identity["user" if login else "viewer"]
    if not user:
        raise SyncError("needs_configuration", "GitHub user not found.")
    viewer_id = identity.get("viewer", {}).get("id")
    user_id = user.get("id")
    login = name(user["login"])
    stream = "github:" + login.lower()
    old = history(stream)
    if old.get("user_id") and user_id != old["user_id"]:
        raise SyncError("needs_configuration", "The GitHub account for this username has changed.")
    moment = now()
    today = moment.date()
    old_years = set(old.get("years", []))
    years = {integer(x, 1) for x in sequence(user["contributionsCollection"]["contributionYears"])}
    last = date.fromisoformat(old["through"]) if old.get("through") else None
    last_full = date.fromisoformat(old["full"]) if old.get("full") else None
    full = last_full is None or (today - last_full).days >= 30
    restricted = False
    private = set()
    windows = []

    def fetch(start, end):
        nonlocal restricted
        start_at = datetime.combine(start, time.min, timezone.utc)
        end_at = min(datetime.combine(end, time(23, 59, 59), timezone.utc), moment)
        params = {"login": login, "from": start_at.isoformat(), "to": end_at.isoformat(), "after": None}
        seen_cursors = set()
        seen_days = set()
        repos = set()
        repo_id = None
        counted = 0
        expected = None
        while True:
            response = query(QUERY, params)
            if (response.get("viewer", {}).get("id") != viewer_id
                    or response["user"].get("id") != user_id):
                raise SyncError("error", "The GitHub account changed during sync.")
            coll = response["user"]["contributionsCollection"]
            groups = sequence(coll["commitContributionsByRepository"])
            hidden = _flag(coll["hasAnyRestrictedContributions"])
            restricted |= hidden
            total_repos = integer(coll["totalRepositoriesWithContributedCommits"])
            total_commits = integer(coll["totalCommitContributions"])
            totals = (total_repos, total_commits, hidden)
            if expected is not None and (totals != expected or len(groups) != 1):
                raise SyncError("error", "The GitHub contribution list changed across pages.")
            expected = totals
            partial = total_repos > len(groups)
            multi_page = len(groups) > 1 and any(_flag(g["contributions"]["pageInfo"]["hasNextPage"]) for g in groups)
            # Relay cursors are scoped to one connection. Partition by date if several
            # repositories share the query, then use a cursor only for a single repository.
            if partial or multi_page:
                if start == end:
                    raise SyncError("error", "GitHub capped the repositories for one day. Previous data is available.")
                middle = start + (end - start) // 2
                left, left_repos = fetch(start, middle)
                right, right_repos = fetch(middle + timedelta(days=1), end)
                counted = left + right
                repos = left_repos | right_repos
                break
            next_cursor = None
            for group in groups:
                repo = group["repository"]
                rid = name(repo["id"])
                if params["after"] and rid != repo_id:
                    raise ValueError("A repository changed while reading additional pages.")
                if not params["after"] and rid in repos:
                    raise ValueError("GitHub repeated a repository.")
                repos.add(rid)
                if _flag(repo["isPrivate"]):
                    private.add(rid)
                nodes = sequence(group["contributions"]["nodes"])
                if not nodes and not hidden:
                    raise ValueError("GitHub returned an empty contribution page.")
                for item in nodes:
                    at = iso_time(item["occurredAt"])
                    uid = rid + ":" + at.date().isoformat()
                    if not start_at <= at <= end_at or uid in seen_days:
                        raise ValueError("GitHub returned an unexpected contribution day.")
                    seen_days.add(uid)
                    n = integer(item["commitCount"], 1)
                    counted += n
                    add(Event(uid, at=at, count=n,
                              title=name(repo["nameWithOwner"]), url=web_link(item.get("url"), {"github.com"}),
                              meta={"repository": repo["nameWithOwner"], "repository_id": rid,
                                    "private": repo["isPrivate"]}))
                page = group["contributions"]["pageInfo"]
                if _flag(page["hasNextPage"]):
                    next_cursor = name(page["endCursor"])
                    repo_id = rid
            if not next_cursor:
                break
            if next_cursor in seen_cursors:
                raise ValueError("GitHub returned a repeated page cursor.")
            seen_cursors.add(next_cursor)
            params["after"] = next_cursor
        if not hidden and (counted != total_commits or len(repos) != total_repos):
            raise SyncError("error", "The GitHub contribution totals differ across pages.")
        return counted, repos

    for year in sorted(years | {today.year}):
        start, end = date(year, 1, 1), min(date(year, 12, 31), today)
        if not full and year in old_years and last:
            start = max(start, last - timedelta(days=7))
        if start <= end:
            fetch(start, end)
            # Contributions are keyed by the provider's UTC day, not local_date.
            # Never infer absence for an unqueried year or a day still in progress.
            closed = min(end, today - timedelta(days=1))
            if full and start <= closed:
                windows.append((start.isoformat(), closed.isoformat()))
    note = "GitHub · " + login + " · Commits visible to your account."
    if private:
        note += " Private repositories are included."
    if restricted:
        note += " Some contributions are hidden."
    cursor = {"years": sorted(years | old_years | {today.year}), "through": today.isoformat(),
              "full": today.isoformat() if full else last_full.isoformat(),
              "viewer_id": viewer_id, "user_id": user_id}
    if restricted or (old and old.get("viewer_id") != viewer_id):
        cursor["limited"] = True
    elif windows:
        cursor["verified_windows"] = windows
    return stream, cursor, note
