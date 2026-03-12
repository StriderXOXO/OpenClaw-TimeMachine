<div align="center">

# OpenClaw Time Machine

### Ctrl+Z for your AI coding assistant.

Every file change. Every command. Fully automatic.
Browse your timeline. One-click revert. Never lose work again.

[![CI](https://github.com/StriderXOXO/OpenClaw-TimeMachine/actions/workflows/ci.yml/badge.svg)](https://github.com/StriderXOXO/OpenClaw-TimeMachine/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org/)

</div>

---

<table>
<tr>
<td width="50%">

### :camera: Automatic Snapshots
Every AI action — file writes, edits, shell commands — is captured instantly. Zero setup. Just install and forget.

### :rewind: One-Click Revert
See something wrong? Roll back to any point in your session. All affected files are restored automatically.

### :shield: Conflict Protection
Edited a file after the AI touched it? Time Machine detects the conflict and lets you choose: **backup**, **force**, or **skip**.

</td>
<td width="50%">

### :art: Beautiful Web Timeline
A neo-brutalist web UI lets you browse every action, view rich diffs, and trigger reverts — all from your browser.

### :floppy_disk: Smart Storage
Content-addressable blob store with SHA-256 hashing and gzip compression. Same content is never stored twice.

### :broom: Self-Cleaning
Old snapshots are automatically purged after 30 days (configurable). Storage stays lean without manual cleanup.

</td>
</tr>
</table>

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                     OpenClaw Runtime                         │
│                                                             │
│  ┌──────────────┐    ┌──────────────┐                       │
│  │ before_tool   │───▶│ after_tool    │                       │
│  │ _call hook    │    │ _call hook   │                       │
│  └──────┬───────┘    └──────┬───────┘                       │
│         │                   │                               │
│         ▼                   ▼                               │
│  ┌─────────────────────────────────────┐                    │
│  │          Timeline DB (SQLite)        │                    │
│  │  entries · snapshots · revert_log   │                    │
│  └──────────────┬──────────────────────┘                    │
│                 │                                           │
│  ┌──────────────▼──────────────────────┐                    │
│  │     Content Store (Blob Storage)     │                    │
│  │  SHA-256 · gzip · content-addressed │                    │
│  └─────────────────────────────────────┘                    │
│                 │                                           │
│  ┌──────────────▼──────────────────────┐   ┌─────────────┐ │
│  │         RPC Gateway Methods          │──▶│   Web UI     │ │
│  │  list·get·diff·preview·revert·stats │   │  (Lit + CSS) │ │
│  └─────────────────────────────────────┘   └─────────────┘ │
│                                                             │
│  ┌─────────────────────────────────────┐                    │
│  │         Revert Engine                │                    │
│  │  preview · revert · conflict detect │                    │
│  └─────────────────────────────────────┘                    │
│                                                             │
│  ┌─────────────────────────────────────┐                    │
│  │     Retention Service (Background)   │                    │
│  │  purge old entries every 6 hours    │                    │
│  └─────────────────────────────────────┘                    │
└─────────────────────────────────────────────────────────────┘
```

---

## Quick Start

### 1. Install

```bash
# In your OpenClaw extensions directory
git clone https://github.com/StriderXOXO/OpenClaw-TimeMachine.git
cd OpenClaw-TimeMachine
npm install
```

### 2. Configure

Add to your OpenClaw configuration:

```json
{
  "extensions": ["./path/to/OpenClaw-TimeMachine"],
  "time-machine": {
    "enabled": true,
    "retentionDays": 30,
    "maxSnapshotSizeMb": 50,
    "excludePatterns": ["node_modules/**", ".git/**", "*.lock", "dist/**"]
  }
}
```

### 3. Use

Once enabled, Time Machine works automatically in the background. Every AI tool call is recorded.

**Slash commands:**

| Command | Description |
|---------|-------------|
| `/timemachine` | Show last 5 actions |
| `/timemachine undo` | Revert the most recent action |
| `/timemachine status` | Show stats (total actions, snapshots, date range) |

**Web UI:**

Navigate to `/time-machine` in your OpenClaw gateway browser to access the full timeline interface.

---

## Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enabled` | `boolean` | `true` | Enable or disable the plugin |
| `retentionDays` | `number` | `30` | Days to keep snapshots (0 = keep forever) |
| `maxSnapshotSizeMb` | `number` | `50` | Max file size to snapshot (larger files are skipped) |
| `excludePatterns` | `string[]` | `["node_modules/**", ".git/**", "*.lock", "dist/**"]` | Glob patterns for files to exclude from snapshotting |

---

## How It Works

### Snapshot Lifecycle

1. **Before Hook** — When the AI invokes a tool (write, edit, bash, etc.), Time Machine identifies affected files and captures their current state as "before" snapshots
2. **After Hook** — Once the tool completes, it captures "after" snapshots and finalizes the timeline entry with status and result summary
3. **Storage** — File contents are SHA-256 hashed and gzip-compressed into a content-addressable blob store. Identical contents across files or time are stored only once
4. **Timeline** — All entries are recorded in a SQLite database with WAL mode for concurrent read/write safety

### Revert Process

1. **Preview** — Analyzes which entries and files would be affected by reverting to a target point
2. **Conflict Detection** — Checks if any files were modified by the user after the AI last touched them
3. **Restore** — Restores files to their "before" state from the blob store, preserving file permissions and timestamps
4. **Cleanup** — Marks reverted entries in the database with timestamps for audit trail

### Conflict Resolution

When a file has been manually modified after the AI's last change:

| Strategy | Behavior |
|----------|----------|
| `backup` (default) | Creates a `.timemachine-backup` copy of the current file, then restores |
| `force` | Overwrites the current file without backup |
| `skip` | Leaves the conflicted file untouched |

---

## Development

```bash
# Clone
git clone https://github.com/StriderXOXO/OpenClaw-TimeMachine.git
cd OpenClaw-TimeMachine

# Install
npm install

# Test
npm test              # Single run (157 tests)
npm run test:watch    # Watch mode

# Type check
npm run typecheck
```

### Project Structure

```
├── index.ts                 # Plugin entry point (hooks, RPC, routes, commands)
├── src/
│   ├── analysis/            # File detection, bash parsing, description generation
│   ├── db/                  # SQLite timeline DB + content-addressable blob store
│   ├── gateway/             # RPC method handlers for web UI
│   ├── hooks/               # before/after tool call hooks
│   ├── revert/              # Revert engine + conflict resolution
│   ├── service/             # Background retention service
│   └── ui/                  # Web UI (Lit components + CSS)
└── test/                    # 157 tests across 11 files
```

### Test Philosophy

All tests are fully self-contained — they use temporary directories and temp SQLite databases. No mocks. No real user files are ever touched. Tests clean up after themselves in `afterEach`.

---

## Project Stats

| Metric | Value |
|--------|-------|
| Source files | 28 |
| Lines of code | ~5,000 |
| Test files | 11 |
| Test count | 157 |
| Test pass rate | 100% |
| Dependencies | 2 (better-sqlite3, lit) |

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup and guidelines.

---

## License

[MIT](LICENSE) &copy; 2026 StriderXOXO
