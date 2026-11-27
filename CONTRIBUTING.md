# Contributing to Lifeprint

Thank you for your interest in contributing to Lifeprint!

## Development Setup

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/phunguyen1006/lifeprint.git
   cd lifeprint
   ```

2. Run the Python backend & adapter test suite (standard library only, Python 3.10+):
   ```bash
   python3 -m unittest discover -s tests -v
   ```

3. On Linux Mint / Cinnamon, run the native CJS + Cairo + St test suite:
   ```bash
   ./scripts/test-native.sh
   ```

4. Install and test live on a Cinnamon desktop session:
   ```bash
   ./scripts/install.sh
   ./scripts/check.sh
   ```

5. Package release archives (`releases/`):
   ```bash
   ./scripts/package-release.sh
   ```

## Pull Request Guidelines

- Ensure `python3 -m unittest discover -s tests -v` passes with zero failures.
- If modifying `desklet/lifeprint@phu/`, verify `./scripts/test-native.sh` passes and every new setting in `settings-schema.json` appears in `layout` and binds cleanly.
- Keep the Python backend strictly dependency-free (Python standard library + SQLite WAL).
- Never log tokens, API keys, or private user content in diagnostics or error messages.
- Describe the motivation and changes clearly in the PR description.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
