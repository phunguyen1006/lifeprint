"""Source descriptors, metric metadata, and capability contracts for Lifeprint Analytics."""

from dataclasses import dataclass

from ..config import CORE, SOURCES

MIN_YEAR = 2023

SOURCE_LABELS = {
    "chess": "Chess",
    "anki": "Anki",
    "github": "GitHub",
    "journal": "Journal",
    "readest": "Readest",
    "super_productivity": "Super Productivity",
    "activitywatch": "ActivityWatch",
    "local_git": "Local Git",
    "combined": "Combined",
}

SOURCE_SHORT_LABELS = {
    "chess": "Chess",
    "anki": "Anki",
    "github": "GitHub",
    "journal": "Journal",
    "readest": "Readest",
    "super_productivity": "Super Prod.",
    "activitywatch": "ActivityWatch",
    "local_git": "Local Git",
    "combined": "Combined",
}

SOURCE_UNITS = {
    "chess": "game",
    "anki": "review",
    "github": "commit",
    "journal": "word",
    "readest": "minute",
    "super_productivity": "minute",
    "activitywatch": "minute",
    "local_git": "commit",
    "combined": "active day",
}

SOURCE_PLURAL_UNITS = {
    "chess": "games",
    "anki": "reviews",
    "github": "commits",
    "journal": "words",
    "readest": "minutes",
    "super_productivity": "minutes",
    "activitywatch": "minutes",
    "local_git": "commits",
    "combined": "active days",
}

# Kept for backward compatibility with desklet preferences & tests
DEFAULT_COLORS = {
    "chess": "#D7AB74",
    "anki": "#AD98DC",
    "github": "#84B99B",
    "journal": "#E6A49B",
    "readest": "#7BA7E1",
    "super_productivity": "#999FE7",
    "activitywatch": "#549795",
    "local_git": "#9BADC2",
    "combined": "#83BFC4",
}

WEEKDAY_NAMES = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
WEEKDAY_FULL = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
MONTH_NAMES = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")


@dataclass(frozen=True)
class SourceCapability:
    key: str
    label: str
    short_label: str
    unit: str
    plural_unit: str
    has_duration: bool
    has_intraday_timestamps: bool
    is_core: bool
    timestamp_note: str
    duration_note: str


SOURCE_CAPABILITIES: dict[str, SourceCapability] = {
    "chess": SourceCapability(
        key="chess",
        label="Chess",
        short_label="Chess",
        unit="game",
        plural_unit="games",
        has_duration=False,
        has_intraday_timestamps=True,
        is_core=True,
        timestamp_note="Recorded from finished game completion timestamps in your local timezone.",
        duration_note="Game durations are not stored in Lifeprint archives; time is never estimated from game counts.",
    ),
    "anki": SourceCapability(
        key="anki",
        label="Anki",
        short_label="Anki",
        unit="review",
        plural_unit="reviews",
        has_duration=True,
        has_intraday_timestamps=True,
        is_core=True,
        timestamp_note="Recorded from individual card review timestamps when synced via AnkiConnect review logs.",
        duration_note="Recorded from Anki card elapsed_ms review timers (whole minutes).",
    ),
    "github": SourceCapability(
        key="github",
        label="GitHub",
        short_label="GitHub",
        unit="commit",
        plural_unit="commits",
        has_duration=False,
        has_intraday_timestamps=False,
        is_core=True,
        timestamp_note="GitHub GraphQL contributionsCollection provides daily repository commit totals without intra-day clock times.",
        duration_note="GitHub commit counts do not carry time-tracking duration.",
    ),
    "journal": SourceCapability(
        key="journal",
        label="Journal",
        short_label="Journal",
        unit="word",
        plural_unit="words",
        has_duration=False,
        has_intraday_timestamps=False,
        is_core=True,
        timestamp_note="Obsidian Journal Insights notes are indexed by calendar date without intra-day writing timestamps.",
        duration_note="Writing duration is not recorded; time is never inferred from word count.",
    ),
    "readest": SourceCapability(
        key="readest",
        label="Readest",
        short_label="Readest",
        unit="minute",
        plural_unit="minutes",
        has_duration=True,
        has_intraday_timestamps=False,
        is_core=True,
        timestamp_note="Readest reading telemetry is folded into local calendar days in Lifeprint's event store.",
        duration_note="Recorded directly from Readest page_stat_data durations (whole reading minutes).",
    ),
    "super_productivity": SourceCapability(
        key="super_productivity",
        label="Super Productivity",
        short_label="Super Prod.",
        unit="minute",
        plural_unit="minutes",
        has_duration=True,
        has_intraday_timestamps=False,
        is_core=True,
        timestamp_note="Super Productivity desktop backups store timeSpentOnDay per calendar date without intra-day session timestamps.",
        duration_note="Recorded directly from leaf task timeSpentOnDay timers (whole focus minutes).",
    ),
    "activitywatch": SourceCapability(
        key="activitywatch",
        label="ActivityWatch",
        short_label="ActivityWatch",
        unit="minute",
        plural_unit="minutes",
        has_duration=True,
        has_intraday_timestamps=False,
        is_core=False,
        timestamp_note="Lifeprint stores daily computer time totals.",
        duration_note="Active computer time comes from the local ActivityWatch AFK watcher.",
    ),
    "local_git": SourceCapability(
        key="local_git",
        label="Local Git",
        short_label="Local Git",
        unit="commit",
        plural_unit="commits",
        has_duration=False,
        has_intraday_timestamps=True,
        is_core=False,
        timestamp_note="Recorded from Git author commit timestamps in your local timezone.",
        duration_note="Git commits do not carry duration telemetry.",
    ),
}


def get_capability(src: str) -> SourceCapability:
    if src in SOURCE_CAPABILITIES:
        return SOURCE_CAPABILITIES[src]
    label = SOURCE_LABELS.get(src, src.replace("_", " ").title())
    unit = SOURCE_UNITS.get(src, "unit")
    return SourceCapability(
        key=src,
        label=label,
        short_label=SOURCE_SHORT_LABELS.get(src, label[:12]),
        unit=unit,
        plural_unit=SOURCE_PLURAL_UNITS.get(src, unit + "s"),
        has_duration=(unit == "minute"),
        has_intraday_timestamps=False,
        is_core=(src in CORE),
        timestamp_note="This source does not provide intra-day timestamp metadata.",
        duration_note="Duration telemetry follows the source schema.",
    )


def tracked_time_sources(sources):
    """Activity timers can run during computer use. Keep that device-wide measure separate."""
    return [s for s in sources if get_capability(s).has_duration and s != "activitywatch"]


DAILY_METRIC_DEFS = (
    {
        "id": "activitywatch_minutes",
        "source": "activitywatch",
        "label": "Active Computer Time",
        "short_label": "Computer Min",
        "unit": "min",
        "plural_unit": "minutes",
        "kind": "duration",
    },
    {
        "id": "super_productivity_minutes",
        "source": "super_productivity",
        "label": "Focus Minutes",
        "short_label": "Focus Min",
        "unit": "min",
        "plural_unit": "minutes",
        "kind": "duration",
    },
    {
        "id": "super_productivity_tasks",
        "source": "super_productivity",
        "label": "Tasks Tracked",
        "short_label": "Tasks",
        "unit": "task",
        "plural_unit": "tasks",
        "kind": "count",
    },
    {
        "id": "anki_reviews",
        "source": "anki",
        "label": "Anki Reviews",
        "short_label": "Reviews",
        "unit": "review",
        "plural_unit": "reviews",
        "kind": "count",
    },
    {
        "id": "anki_minutes",
        "source": "anki",
        "label": "Anki Study Minutes",
        "short_label": "Anki Min",
        "unit": "min",
        "plural_unit": "minutes",
        "kind": "duration",
    },
    {
        "id": "readest_minutes",
        "source": "readest",
        "label": "Reading Minutes",
        "short_label": "Read Min",
        "unit": "min",
        "plural_unit": "minutes",
        "kind": "duration",
    },
    {
        "id": "journal_words",
        "source": "journal",
        "label": "Journal Words",
        "short_label": "Words",
        "unit": "word",
        "plural_unit": "words",
        "kind": "count",
    },
    {
        "id": "chess_games",
        "source": "chess",
        "label": "Chess Games",
        "short_label": "Games",
        "unit": "game",
        "plural_unit": "games",
        "kind": "count",
    },
    {
        "id": "github_commits",
        "source": "github",
        "label": "GitHub Commits",
        "short_label": "GH Commits",
        "unit": "commit",
        "plural_unit": "commits",
        "kind": "count",
    },
    {
        "id": "local_git_commits",
        "source": "local_git",
        "label": "Local Git Commits",
        "short_label": "Local Commits",
        "unit": "commit",
        "plural_unit": "commits",
        "kind": "count",
    },
)


def all_registered_sources() -> tuple[str, ...]:
    return tuple(SOURCES)
