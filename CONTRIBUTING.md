# Contributing

Issues and pull requests are welcome.

1. Fork the repository and create a branch.
2. Install dependencies with `npm install`.
3. Run `npm test` (it builds first).
4. Add or update tests for behavior changes.
5. Keep changes focused; do not commit credentials, site URLs, or local `.dsh` files.
6. Open a pull request describing the behavior change and its verification.

The plugin intentionally uses only deterministic ranking and safe HTML injection. Features that download external images, call third-party image search/generation services, or weaken the credential handling need an explicit design discussion first.

For security reports, see [SECURITY.md](SECURITY.md).
