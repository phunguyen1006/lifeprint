# Security and Privacy

- **User-scoped storage.** All code, systemd units, SQLite data, and caches live under the user's XDG directories with `umask 077` (`0600`/`0700` permissions). Ownership markers prevent overwriting unrelated files.
- **Local-only AnkiConnect.** Requests go strictly to `127.0.0.1` with proxies and HTTP redirects disabled (`NoRedirect` + empty `ProxyHandler`), using read-only history actions without creating, editing, or deleting cards or decks. Optional AnkiConnect API keys are looked up from Secret Service (`secret-tool`) and never written to JSON configs, CLI arguments, or logs:
  ```bash
  secret-tool store --label='Lifeprint AnkiConnect' service lifeprint account ankiconnect
  ```
- **Delegated GitHub authentication.** GitHub GraphQL queries invoke `gh api graphql` with arguments passed as an array and the query sent over `stdin`. Lifeprint never extracts or stores GitHub tokens.
- **Zero-prose Obsidian Journal indexing.** `journal.py` reads `.md` files inside the Journal Insights Daily folder, refuses symlinks and paths escaping the vault, hashes relative file paths in sync cursors, and stores only integer daily word counts—never journal text.
- **Read-only Readest copying.** `readest.py` copies `statistics.db` and `statistics.db-wal` to a private temporary directory before querying so Readest's live database and WAL are never locked or modified. File paths are hashed in sync cursors.
- **Safe links and local repositories.** Event links in the desklet only open `https://` URLs on `github.com`, `chess.com`, `www.chess.com`, or `lichess.org`. Local Git runs `git --no-optional-locks -C <repo>` with terminal prompts disabled. No activity data is uploaded anywhere.
