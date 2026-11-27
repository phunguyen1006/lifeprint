---
name: Bug Report
about: Create a report to help improve Lifeprint
title: "[BUG] "
labels: bug
assignees: ''
---

**Describe the bug**
A clear and concise description of what the bug is.

**To Reproduce**
Steps to reproduce the behavior:
1. Open Cinnamon desktop / Lifeprint Settings (`...`)
2. Configure or click on `'...'`
3. Run or observe `'...'`
4. See error

**Expected behavior**
A clear and concise description of what you expected to happen.

**Screenshots / Diagnostics**
If applicable, attach screenshots or paste relevant output from:
- `./scripts/check.sh`
- `journalctl --user -u lifeprint.service -n 50 --no-pager`
- `~/.cache/lifeprint/diagnostics.json` *(remove any personal paths or usernames you do not wish to share)*

**Environment:**
- Distro & Desktop: [e.g. Linux Mint 22.3, Cinnamon 6.6]
- Session Type: [e.g. X11 or Wayland]
- Lifeprint Version: [e.g. 1.1.0]
- Python Version: [e.g. Python 3.12]
