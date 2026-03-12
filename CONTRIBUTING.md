# Contributing to OpenClaw Time Machine

Thanks for your interest in contributing! Here's how to get started.

## Development Setup

```bash
git clone https://github.com/StriderXOXO/OpenClaw-TimeMachine.git
cd OpenClaw-TimeMachine
npm install
npm test
```

## Code Style

- **TypeScript** with ESM modules (all imports use `.js` extensions)
- **Strict typing** — avoid `any`, prefer explicit types
- Keep files concise and focused

## Testing

All tests must be fully self-contained:

- Use `os.tmpdir()` + `mkdtemp()` for temporary directories
- Clean up in `afterEach` with `rm -rf`
- Never touch real user files or directories
- Use real SQLite (temp file) and real `ContentStore` (temp blob dir) — no mocks

Run the test suite:

```bash
npm test              # Single run
npm run test:watch    # Watch mode
```

## Pull Requests

1. Fork the repository and create a feature branch
2. Make your changes with clear, focused commits
3. Ensure all tests pass (`npm test`)
4. Open a PR with a clear description of what changed and why

## Reporting Issues

Use [GitHub Issues](https://github.com/StriderXOXO/OpenClaw-TimeMachine/issues) with the provided templates for bug reports and feature requests.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
