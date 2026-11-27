# Verified Environment

Inspected on 2026-11-26 on `/home/phu/Desktop/lifeprint`:

- **System:** Dell Vostro 3591 running Linux Mint 22.3 Zena, Cinnamon 6.6.9 (X11), kernel/userland with Python 3.12.3 (`sqlite3`, `zoneinfo`), CJS 115.1, `git`, `gh`, `gsettings`, `gdbus`, and `systemctl`. System time zone is `Asia/Ho_Chi_Minh`.
- **Desktop integration:** Targets Cinnamon's native `Desklet`, `DeskletSettings`, `PopupMenu`, and `St.DrawingArea` / Cairo APIs, registering `lifeprint@phu` through `org.cinnamon enabled-desklets` and `org.Cinnamon` D-Bus methods.
- **Local data sources verified:**
  - Chess.com (`phucowboy`) and GitHub (`phunguyen1006`) via Published Data API and `gh api graphql`.
  - Anki Desktop with AnkiConnect (`2055492159`) on `127.0.0.1:8765`.
  - Obsidian vault at `/home/phu/Documents/Phu's Journaling` with `journal-insights` (`dailyFolder: "01 Daily"`).
  - Readest `0.12.20` (`com.bilingify.readest`) with KOReader-compatible SQLite WAL telemetry at `~/.local/share/com.bilingify.readest/Readest/statistics.db`.
