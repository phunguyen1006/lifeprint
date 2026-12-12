# Lifeprint Workspace Rules

## Auto-Deploy Live Installation After Upgrades
- Whenever any code, UI, analytics, backend, or desklet upgrade/fix in `/home/phu/Desktop/lifeprint` is completed and passes automated tests (`python3 -m unittest discover -s tests -v` and `./scripts/test-native.sh`), **always deploy the update immediately to the live user installation without asking for confirmation first**:
  1. Run `python3 scripts/deploy.py install` (requires host session access outside the sandbox to update `~/.local/share/lifeprint/app`, `~/.local/share/cinnamon/desklets/lifeprint@phu`, `systemd --user`, and reload the Cinnamon desklet).
  2. Verify health with `python3 scripts/deploy.py check`.
- Preserve all user data in `~/.local/share/lifeprint/lifeprint.sqlite3`, `~/.config/lifeprint/config.json`, and Cinnamon desklet settings.
- Keep all in-app UI strings 100% in English.

## Lifeprint UI and UX
- Read [DESIGN.md](DESIGN.md) before modifying the UI. Use Quiet Precision tokens and reuse established components.
- Keep compact native workflows, real source semantics, existing preferences, and personal data intact.
- Use relevant design skills where available and avoid extra runtime dependencies. Update the design documents for significant decisions.
- Verify actual rendered UI after significant visual changes using representative desktop sizes and isolated fixture data. Keep private screenshots out of Git.
