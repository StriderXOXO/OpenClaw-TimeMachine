import { resolve, isAbsolute } from "node:path";
import { parseBashCommand } from "./bash-parser.js";

/**
 * Normalize a file path: resolve relative paths against `cwd`, trim whitespace.
 * Returns an empty string for values that are not usable as file paths.
 */
function normalizePath(raw: unknown, cwd: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return isAbsolute(trimmed) ? trimmed : resolve(cwd, trimmed);
}

/**
 * Extract a file path string from params, checking common key names.
 */
function extractPathParam(params: Record<string, unknown>): unknown {
  return params.file_path ?? params.path ?? undefined;
}

/**
 * Given a tool invocation (tool name + parameters), return the list of file
 * paths that the tool call would affect (create, modify, or delete).
 *
 * Read-only tools and unrecognized tools return an empty array.
 *
 * @param toolName  - The tool name (case-insensitive matching)
 * @param params    - The parameters passed to the tool
 * @param cwd       - Working directory for resolving relative paths (defaults to `process.cwd()`)
 * @returns Deduplicated array of absolute file paths
 */
export function detectAffectedFiles(
  toolName: string,
  params: Record<string, unknown>,
  cwd: string = process.cwd(),
): string[] {
  const name = toolName.toLowerCase();
  const raw: string[] = [];

  switch (name) {
    case "write":
    case "edit": {
      const p = extractPathParam(params);
      if (typeof p === "string" && p.trim()) {
        raw.push(p.trim());
      }
      break;
    }

    case "bash": {
      const cmd = params.command;
      if (typeof cmd === "string") {
        raw.push(...parseBashCommand(cmd));
      }
      break;
    }

    case "apply_patch": {
      const p = extractPathParam(params);
      if (typeof p === "string" && p.trim()) {
        raw.push(p.trim());
      }
      break;
    }

    case "read":
      // Read-only: no snapshot needed.
      return [];

    case "browser":
    default:
      // Unrecognized or non-file tools: no snapshot needed.
      return [];
  }

  // Normalize, filter, and deduplicate
  const normalized = raw
    .map((p) => normalizePath(p, cwd))
    .filter((p): p is string => p.length > 0);

  return [...new Set(normalized)];
}
