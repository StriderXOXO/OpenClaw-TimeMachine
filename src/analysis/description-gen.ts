import { statSync } from "node:fs";
import { basename, dirname } from "node:path";
import { homedir } from "node:os";

import type { EntryCategory } from "../db/schema.js";

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

const HOME = homedir();

/**
 * Replace the user's home directory with `~` and trim paths longer than
 * 80 characters so they stay readable in the UI.
 */
export function shortenPath(fullPath: string): string {
  let p = fullPath;

  if (p.startsWith(HOME)) {
    p = "~" + p.slice(HOME.length);
  }

  if (p.length <= 80) return p;

  // Keep the first segment and last 60 chars so context isn't lost.
  const tail = p.slice(-60);
  return p.slice(0, 15) + "..." + tail;
}

// ---------------------------------------------------------------------------
// Category classification
// ---------------------------------------------------------------------------

const TOOL_LOWER_TO_CATEGORY: Record<string, EntryCategory> = {
  write: "file_create",
  edit: "file_edit",
  read: "other",
  bash: "command",
  browser: "browser",
};

/**
 * Classify a tool invocation into one of the timeline categories.
 *
 * For `bash`/`Bash` the category is refined based on the command content:
 *   - `rm` commands -> file_delete
 *   - `mv` commands -> file_edit
 *   - everything else -> command
 *
 * `write`/`Write` defaults to `file_create` (callers who know the file
 * already existed can override).
 */
export function generateCategory(
  toolName: string,
  params: Record<string, unknown>,
): EntryCategory {
  const lower = toolName.toLowerCase();

  if (lower === "bash") {
    const cmd = extractCommand(params);
    if (cmd !== undefined) {
      const trimmed = cmd.trimStart();
      if (trimmed.startsWith("rm ") || trimmed.startsWith("rm\t")) {
        return "file_delete";
      }
      if (trimmed.startsWith("mv ") || trimmed.startsWith("mv\t")) {
        return "file_edit";
      }
    }
    return "command";
  }

  return TOOL_LOWER_TO_CATEGORY[lower] ?? "other";
}

// ---------------------------------------------------------------------------
// Icon mapping
// ---------------------------------------------------------------------------

const CATEGORY_ICONS: Record<string, string> = {
  file_edit: "pencil",
  file_create: "file-plus",
  file_delete: "trash-2",
  command: "terminal",
  message: "message-square",
  browser: "globe",
  other: "circle-dot",
};

/** Return a Lucide icon name appropriate for the given category. */
export function getActionIcon(category: string): string {
  return CATEGORY_ICONS[category] ?? "circle-dot";
}

// ---------------------------------------------------------------------------
// Description generation
// ---------------------------------------------------------------------------

/**
 * Produce a short, human-friendly description of a tool invocation.
 *
 * The descriptions are intentionally non-technical so they can be understood
 * at a glance by anyone reviewing the timeline.
 */
export function generateDescription(
  toolName: string,
  params: Record<string, unknown>,
): string {
  const lower = toolName.toLowerCase();

  switch (lower) {
    case "write":
      return describeWrite(params);
    case "edit":
      return describeEdit(params);
    case "bash":
      return describeBash(params);
    case "read":
      return describeRead(params);
    case "browser":
      return describeBrowser(params);
    default:
      return `Used ${toolName}`;
  }
}

// ---------------------------------------------------------------------------
// Per-tool description helpers
// ---------------------------------------------------------------------------

function describeWrite(params: Record<string, unknown>): string {
  const filePath = extractFilePath(params);
  if (filePath === undefined) return "Created a file";

  const short = shortenPath(filePath);

  // Determine whether the file already exists on disk.
  try {
    statSync(filePath);
    return `Overwrote ${short}`;
  } catch {
    return `Created ${short}`;
  }
}

function describeEdit(params: Record<string, unknown>): string {
  const filePath = extractFilePath(params);
  if (filePath === undefined) return "Edited a file";
  return `Edited ${shortenPath(filePath)}`;
}

function describeRead(params: Record<string, unknown>): string {
  const filePath = extractFilePath(params);
  if (filePath === undefined) return "Read a file";
  return `Read ${shortenPath(filePath)}`;
}

function describeBrowser(params: Record<string, unknown>): string {
  const url = typeof params.url === "string" ? params.url : undefined;
  if (url !== undefined) return `Navigated to ${url}`;
  return "Opened browser";
}

function describeBash(params: Record<string, unknown>): string {
  const cmd = extractCommand(params);
  if (cmd === undefined) return "Ran a command";

  const trimmed = cmd.trim();

  // --- rm ---
  if (trimmed.startsWith("rm ") || trimmed.startsWith("rm\t")) {
    return describeRm(trimmed);
  }

  // --- mv ---
  if (trimmed.startsWith("mv ") || trimmed.startsWith("mv\t")) {
    return describeMv(trimmed);
  }

  // --- npm install ---
  const npmMatch = trimmed.match(/^npm\s+install\s+(.+)/);
  if (npmMatch) {
    return `Ran: npm install ${npmMatch[1].trim().slice(0, 60)}`;
  }

  // --- git <subcommand> ---
  const gitMatch = trimmed.match(/^git\s+(\S+)/);
  if (gitMatch) {
    return `Ran: git ${gitMatch[1]} ...`;
  }

  // --- generic fallback ---
  if (trimmed.length <= 80) return `Ran: ${trimmed}`;
  return `Ran: ${trimmed.slice(0, 80)}...`;
}

// ---------------------------------------------------------------------------
// Bash sub-command helpers
// ---------------------------------------------------------------------------

function describeRm(cmd: string): string {
  // Strip leading `rm` and common flags to find the target operand(s).
  const args = cmd.replace(/^rm\s+/, "").replace(/-[a-zA-Z]+\s*/g, "").trim();

  if (args.length === 0) return "Deleted files";

  // Multiple targets -> describe directory or summarise.
  const targets = args.split(/\s+/);
  if (targets.length === 1) {
    const name = basename(targets[0]);
    return `Deleted ${name}`;
  }

  // Check if all targets share a common directory.
  const dirs = new Set(targets.map((t) => dirname(t)));
  if (dirs.size === 1) {
    return `Deleted files in ${shortenPath([...dirs][0])}`;
  }

  return `Deleted ${targets.length} files`;
}

function describeMv(cmd: string): string {
  const args = cmd.replace(/^mv\s+/, "").replace(/-[a-zA-Z]+\s*/g, "").trim();
  const parts = args.split(/\s+/);
  if (parts.length >= 2) {
    const src = shortenPath(parts[0]);
    const dest = shortenPath(parts[parts.length - 1]);
    return `Moved ${src} to ${dest}`;
  }
  return "Moved files";
}

// ---------------------------------------------------------------------------
// Param extraction utilities
// ---------------------------------------------------------------------------

function extractFilePath(params: Record<string, unknown>): string | undefined {
  if (typeof params.file_path === "string") return params.file_path;
  if (typeof params.filePath === "string") return params.filePath;
  if (typeof params.path === "string") return params.path;
  return undefined;
}

function extractCommand(params: Record<string, unknown>): string | undefined {
  if (typeof params.command === "string") return params.command;
  if (typeof params.cmd === "string") return params.cmd;
  return undefined;
}
