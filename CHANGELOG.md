# Changelog

## 1.0.0 (2026-03-12)

### Features

- Automatic before/after file snapshots for every AI tool call
- SQLite-backed timeline database with WAL mode and prepared statements
- Content-addressable gzip-compressed blob storage (SHA-256 hashed)
- Revert engine with smart conflict detection (backup / force / skip)
- Neo-brutalist web UI with timeline view, diff viewer, and revert dialog
- RPC gateway methods for programmatic access (list, get, diff, preview, revert, stats, fileHistory)
- Background retention service with configurable purge interval (default: 30 days)
- Comprehensive bash command parser (rm, mv, cp, touch, chmod, tee, sed, curl, wget, git checkout)
- Configurable exclude patterns and max snapshot size
- Slash commands: `/timemachine`, `/timemachine undo`, `/timemachine status`
- 157 tests across 11 test files with 100% self-contained temp directory isolation
