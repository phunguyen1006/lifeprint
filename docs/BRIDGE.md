# Lifeprint Bridge

## Install on desktop Chrome for Linux

1. Open Chrome once, then install or upgrade Lifeprint. The installer registers `com.lifeprint.bridge` in the existing Google Chrome configuration directory. It never adds an extension to a profile.
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, then select the folder containing `manifest.json`. The default path is `~/.local/share/lifeprint/app/lifeprint/bridge`. Use Ctrl+L in the file chooser to paste a path. Loading the source checkout's `lifeprint/bridge` also works.
3. Check **Connected to Lifeprint** in the extension popup and reload any open study tabs. After an upgrade click Reload on the extension in Chrome and refresh your study tabs.
4. In Lifeprint choose **Life Overview → Languages** and select the relevant dates. Historical attempts can fall outside the default 30 days. Demo mode displays examples.

## What gets recorded

On the desktop, choose **Heatmaps → Languages** in the overview cell. Use **All** for both sources, or select **HSK** or **IELTS**. On narrow desktops the arrow cycles through these filters. Select **Overview** to restore your totals. The four intensity levels correspond to 1, 2, 3 and 4 or more recorded attempts. Opening a page, checking a streak or receiving a daily total does not add a session. Select a day and choose **View results** to see its language report.

- **STUDY4** reads HSK history on the test you open. Open a result for mistakes, skips and section scores. The extension requests that test's summary once on the same site to match its real date by result ID. If unavailable, **Date seen** marks the fallback until you open the test history. A matching summary keeps the detailed breakdown. A corrected score replaces the old score and clears outdated details.
- **Metro IELTS** captures the minutes and goal shown on Today, plus the target band and streak when visible. The daily total keeps the highest minute count seen for that date, so reopening an older tab cannot reduce it. The latest visible goal, target and streak update separately. Daily minutes stay separate from individual scores.
- Open **Progress → Test history** to capture visible scored attempts. Bridge ignores hidden rows and hidden values. Changing a filter leaves previously saved results intact. Rows without a year use the latest matching date in descending order and show **Year inferred**. Missing years, filtered history and reordered identical attempts can cause mismatches. IDs use a local digest of date, skill, exercise name and occurrence. Exercise names and answer text are excluded from the payload.

Bridge reads matching pages in regular Chrome windows. It does not crawl an account. Use a single learner per installation. There is no account identifier in the database. Restrict site access in Chrome or disable the extension to stop collection. Removing it can discard unsent records. Previously stored data remains in the SQLite backup, separate from the standard activity CSV/JSON exports.

## Connection and retry

Chrome starts the installed native host for each message. The host accepts only the declared extension origin, validates a bounded frame and writes typed metrics to two dedicated streams in Lifeprint's SQLite database. The session ID is a random UUID in Chrome session storage, echoed by the host to match replies. Expand **Sync details** to see the ID. It changes on browser restart or extension reload. Each learning record uses its own persistent ID for retries. No website passwords, cookies or session tokens are sent to Lifeprint. The bridge opens no network listener.

**Sync paused** means Lifeprint is disabled and the host skips database writes. The extension still reads supported pages and queues results locally in Chrome. Enable Lifeprint to resume. The **Automatic sync** setting controls scheduled polling in Lifeprint and leaves Bridge active.

If the host is unavailable or paused, pending captures stay in Chrome local storage. Chrome retries every two minutes while running. **Retry** in the popup also sends pending records. The host applies changes to each attempt in capture order, including changes made offline.

Bridge keeps the study date from the page or, for Today and **Date seen**, the browser's local date. When that date has already begun in another time zone but is still ahead of Lifeprint, the result waits in Chrome until the date arrives in Lifeprint's configured time zone. Other attempts can sync in the meantime. Invalid entries, including dates still in the future in every time zone, are skipped with a warning.

To repair **Lifeprint unavailable**, run `python3 scripts/deploy.py check` from the checkout and reinstall Lifeprint if the Chrome host registration is missing. The expected extension ID is `fepogmdejphajjmikppglabjgioiolki`.

## Verification

The Python suite covers framing, registration, wrong origins, paused sync, replay, midnight in different time zones, date correction and report isolation. With Node.js installed, it also runs `node tests/bridge_worker.js` against in-memory Chrome fixtures to check retries across batches and restarts.

For a disposable end-to-end test with Node.js, Playwright and its Chromium installed, run `node tests/bridge_smoke.js`. Pass an optional output directory for fixture screenshots. The test stages the real host under temporary XDG directories, intercepts the study pages with test HTML, and checks both popup themes, retries, deduplication, visible Metro results, retired source filtering and the Languages report.
