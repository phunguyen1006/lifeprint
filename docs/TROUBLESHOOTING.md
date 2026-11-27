# Troubleshooting

| Symptom | Check and resolution |
| --- | --- |
| Desklet is not visible on the desktop | Run `./scripts/check.sh`, then open **System Settings → Desklets → Manage**, select **Lifeprint**, and click **+**. Check Cinnamon Looking Glass (`Alt+F2`, `lg`, **Errors**) if needed. |
| Installer reports read-only paths or missing session bus | Run `cd /home/phu/Desktop/lifeprint && ./scripts/install.sh` directly inside a terminal in your logged-in Cinnamon session. |
| Heatmap appears empty | Check the selected year and source filter. Right-click the desklet → **Sync diagnostics** to inspect `last_success`, `last_error`, `note`, and `retry_at`. Click **Save source settings** and then sync (`↻`). |
| Anki shows **Offline** | Open Anki Desktop with the AnkiConnect add-on installed and verify port `8765` matches Settings. Cached Anki history remains browsable while Anki is closed. |
| Late-night Anki reviews appear on the next day | Set your **IANA time zone** and **Anki day rollover hour** (default `4`). Timestamped reviews automatically re-index once saved. |
| Journal shows **Setup needed** | Set **Full path to the Obsidian vault** under **Sources → Obsidian Journal**, ensure `.obsidian/plugins/journal-insights` exists in the vault, and click **Save source settings**. |
| Readest shows **Setup needed** or **Offline** | Open Readest at least once so `~/.local/share/com.bilingify.readest/Readest/statistics.db` is created, or set a custom `statistics.db` / Readest folder path under **Sources → Readest** and click **Save source settings**. Note that days with under 60 seconds of reading count as `0` minutes. |
| GitHub shows **Sign-in needed** | Run `gh auth status --hostname github.com` (and `gh auth login` if needed). Leave the GitHub username blank to use that account. |
| GitHub counts differ from the GitHub profile graph | Lifeprint counts commit contributions per repository; GitHub's profile graph also includes issues, pull requests, and reviews. |
| Source is **Rate limited** | Wait until `retry_at` expires; Lifeprint honors upstream `Retry-After` and rate-limit reset timestamps. |
| Import reports a conflict | Run `lifeprintctl import <file> --source <source> --preview` to inspect rows; conflicting totals for an already-imported date abort cleanly without altering existing history. |

Useful diagnostic commands:

```bash
systemctl --user status lifeprint.service
journalctl --user -u lifeprint.service -n 80 --no-pager
~/.local/share/lifeprint/app/lifeprintctl status
curl -fsS --noproxy '*' -H 'Content-Type: application/json' \
  --data '{"action":"version","version":6}' http://127.0.0.1:8765
```
