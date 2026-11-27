# Verified Environment

Verified on Linux Mint 22.3 (Cinnamon 6.6, X11):

- **Runtime:** Linux Mint 22.3, Cinnamon 6.6.9 (X11), Python 3.12 (`sqlite3`, `zoneinfo` standard library), CJS 115.1, `git`, `gh`, `gsettings`, `gdbus`, and `systemctl`.
- **Desktop integration:** Targets Cinnamon's native `Desklet`, `DeskletSettings`, `PopupMenu`, `Clutter.GridLayout`, `Clutter.BinLayout`, and `St.DrawingArea` / Cairo APIs, registering `lifeprint@phu` through `org.cinnamon enabled-desklets` and `org.Cinnamon` D-Bus methods.
- **Data sources verified end-to-end:**
  - Chess.com Published Data API and Lichess NDJSON game export API.
  - Anki Desktop with AnkiConnect (`2055492159`) on `127.0.0.1:8765`.
  - GitHub via `gh api graphql` and Local Git repositories via `git log`.
  - Obsidian vaults with the `journal-insights` plugin (`Daily` folder Markdown word counts).
  - Readest (`com.bilingify.readest`) with KOReader-compatible SQLite WAL telemetry at `~/.local/share/com.bilingify.readest/Readest/statistics.db`.
