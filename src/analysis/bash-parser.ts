/**
 * Paths that are clearly not real files and should be filtered out.
 */
const IGNORED_PATHS = new Set(["-", "--", "/dev/null", "/dev/stdin", "/dev/stdout", "/dev/stderr"]);

/**
 * Strip matching surrounding quotes (single or double) from a string.
 */
function unquote(s: string): string {
  if (s.length >= 2) {
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
      return s.slice(1, -1);
    }
  }
  return s;
}

/**
 * Return true when `token` looks like a CLI flag (starts with `-`).
 */
function isFlag(token: string): boolean {
  return token.startsWith("-");
}

/**
 * Return true when `path` should be kept as a meaningful file reference.
 */
function isValidPath(path: string): boolean {
  if (!path || IGNORED_PATHS.has(path)) return false;
  // Reject bare flags that slipped through
  if (path.startsWith("-")) return false;
  return true;
}

// ── Regex-based token extraction helpers ────────────────────────────────────

/**
 * A quoted-or-unquoted path token. Handles single quotes, double quotes, and
 * bare tokens (no whitespace).
 */
const PATH_TOKEN = `(?:"[^"]*"|'[^']*'|[^\\s;|&>]+)`;

/**
 * Match redirect operators `>` or `>>` followed by a path.
 */
const REDIRECT_RE = new RegExp(`>>?\\s*(${PATH_TOKEN})`, "g");

// ── Per-command parsers ─────────────────────────────────────────────────────

function parseRm(args: string[]): string[] {
  // rm [-rfiv...] <paths...>
  return args.filter((a) => !isFlag(a)).map(unquote).filter(isValidPath);
}

function parseMv(args: string[]): string[] {
  // mv [-fiv...] <src> <dest>
  const paths = args.filter((a) => !isFlag(a)).map(unquote).filter(isValidPath);
  return paths; // both source and destination are affected
}

function parseCp(args: string[]): string[] {
  // cp [-r...] <src...> <dest>  – only destination is "affected" (written to)
  const paths = args.filter((a) => !isFlag(a)).map(unquote).filter(isValidPath);
  if (paths.length >= 2) {
    return [paths[paths.length - 1]];
  }
  return paths;
}

function parseTouch(args: string[]): string[] {
  return args.filter((a) => !isFlag(a)).map(unquote).filter(isValidPath);
}

function parseChmod(args: string[]): string[] {
  // chmod <mode> <path...>  – skip mode token then collect paths
  const nonFlags = args.filter((a) => !isFlag(a)).map(unquote);
  // First non-flag is the mode (e.g. "755", "u+x"), rest are paths
  return nonFlags.slice(1).filter(isValidPath);
}

function parseChown(args: string[]): string[] {
  // chown <owner[:group]> <path...>  – skip owner token then collect paths
  const nonFlags = args.filter((a) => !isFlag(a)).map(unquote);
  return nonFlags.slice(1).filter(isValidPath);
}

function parseTee(args: string[]): string[] {
  // tee [-a] <path>
  return args.filter((a) => !isFlag(a)).map(unquote).filter(isValidPath);
}

function parseSed(args: string[]): string[] {
  // sed -i[suffix] [expression] <file...>
  // We only care about in-place edits (-i or --in-place)
  let hasInPlace = false;
  let skipNext = false;

  for (let i = 0; i < args.length; i++) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    const arg = args[i];
    if (arg === "-i" || arg === "--in-place") {
      hasInPlace = true;
      continue;
    }
    // -i with suffix attached (e.g. -i.bak, -i'')
    if (arg.startsWith("-i") && arg.length > 2) {
      hasInPlace = true;
      continue;
    }
    // -e expression or -f file: skip the next token
    if (arg === "-e" || arg === "-f") {
      skipNext = true;
      continue;
    }
    // Other flags
    if (isFlag(arg)) continue;
    // Non-flag tokens: first is the expression (if no -e was given), rest are files.
    // Heuristic: collect all non-flag tokens, then take from index 1 onward as files
    // (index 0 is the expression unless -e was already used).
  }

  if (!hasInPlace) return [];

  // Re-walk to collect file operands (skip expressions)
  const nonFlags: string[] = [];
  let skip = false;
  let hadExplicitExpr = false;
  for (let i = 0; i < args.length; i++) {
    if (skip) {
      skip = false;
      continue;
    }
    const arg = args[i];
    if (arg === "-e" || arg === "-f") {
      skip = true;
      hadExplicitExpr = true;
      continue;
    }
    if (arg === "-i" || arg === "--in-place") continue;
    if (arg.startsWith("-i") && arg.length > 2) continue;
    if (isFlag(arg)) continue;
    nonFlags.push(unquote(arg));
  }

  // If no explicit -e, first non-flag is the expression
  if (!hadExplicitExpr && nonFlags.length > 0) {
    return nonFlags.slice(1).filter(isValidPath);
  }
  return nonFlags.filter(isValidPath);
}

function parseCurl(args: string[]): string[] {
  const paths: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if ((arg === "-o" || arg === "--output") && i + 1 < args.length) {
      const p = unquote(args[i + 1]);
      if (isValidPath(p)) paths.push(p);
      i++;
    }
  }
  return paths;
}

function parseWget(args: string[]): string[] {
  const paths: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if ((arg === "-O" || arg === "--output-document") && i + 1 < args.length) {
      const p = unquote(args[i + 1]);
      if (isValidPath(p)) paths.push(p);
      i++;
    }
    // --output-document=<path>
    if (arg.startsWith("--output-document=")) {
      const p = unquote(arg.slice("--output-document=".length));
      if (isValidPath(p)) paths.push(p);
    }
  }
  return paths;
}

function parseGitCheckout(args: string[]): string[] {
  // git checkout -- <path...>
  const ddIdx = args.indexOf("--");
  if (ddIdx === -1) return [];
  return args
    .slice(ddIdx + 1)
    .map(unquote)
    .filter(isValidPath);
}

// ── Tokenizer ───────────────────────────────────────────────────────────────

/**
 * Tokenize a shell command string, respecting single and double quotes.
 * This is intentionally simple: it does not handle escape sequences inside
 * double quotes beyond `\"`.
 */
function tokenize(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let i = 0;

  while (i < command.length) {
    const ch = command[i];

    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        current += ch;
      }
    } else if (inDouble) {
      if (ch === "\\") {
        // Escaped char inside double quotes
        if (i + 1 < command.length) {
          current += command[i + 1];
          i += 2;
          continue;
        }
      }
      if (ch === '"') {
        inDouble = false;
      } else {
        current += ch;
      }
    } else {
      if (ch === "'") {
        inSingle = true;
      } else if (ch === '"') {
        inDouble = true;
      } else if (/\s/.test(ch)) {
        if (current.length > 0) {
          tokens.push(current);
          current = "";
        }
      } else {
        current += ch;
      }
    }
    i++;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

// ── Redirect extraction ─────────────────────────────────────────────────────

/**
 * Extract redirect targets (`>file`, `>> file`) from a raw command string.
 */
function extractRedirectTargets(command: string): string[] {
  const results: string[] = [];
  let match: RegExpExecArray | null;
  REDIRECT_RE.lastIndex = 0;
  while ((match = REDIRECT_RE.exec(command)) !== null) {
    const p = unquote(match[1]);
    if (isValidPath(p)) results.push(p);
  }
  return results;
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Split a compound command string on `&&`, `||`, and `;` delimiters, respecting
 * quotes so that delimiters inside strings are not split on.
 */
function splitChainedCommands(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let i = 0;

  while (i < command.length) {
    const ch = command[i];

    if (inSingle) {
      current += ch;
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      current += ch;
      if (ch === "\\") {
        if (i + 1 < command.length) {
          current += command[i + 1];
          i += 2;
          continue;
        }
      }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      current += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      current += ch;
      i++;
      continue;
    }

    // Check for && or ||
    if ((ch === "&" && command[i + 1] === "&") || (ch === "|" && command[i + 1] === "|")) {
      parts.push(current);
      current = "";
      i += 2;
      continue;
    }

    // Check for ;
    if (ch === ";") {
      parts.push(current);
      current = "";
      i++;
      continue;
    }

    current += ch;
    i++;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

/**
 * For a single (non-chained) command, strip pipes and return only the last
 * segment (for redirect detection) while also returning the full command
 * for non-redirect analysis.
 */
function lastPipeSegment(command: string): string {
  // Split on unquoted `|` (but not `||`)
  let inSingle = false;
  let inDouble = false;
  let lastStart = 0;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "|" && command[i + 1] !== "|") {
      lastStart = i + 1;
    }
  }
  return command.slice(lastStart).trim();
}

/**
 * Parse a single simple command (no chains, already pipe-resolved for redirects)
 * and return the list of affected file paths.
 */
function parseSingleCommand(rawCommand: string): string[] {
  const paths: string[] = [];
  const trimmed = rawCommand.trim();
  if (!trimmed) return paths;

  // Handle redirects from the last pipe segment
  const lastSeg = lastPipeSegment(trimmed);
  paths.push(...extractRedirectTargets(lastSeg));

  // Strip redirects before tokenizing so `>file` doesn't confuse the tokenizer
  const withoutRedirects = trimmed.replace(REDIRECT_RE, "").trim();
  const tokens = tokenize(withoutRedirects);
  if (tokens.length === 0) return paths;

  // Handle env prefixes like KEY=VAL before the actual command
  let cmdIdx = 0;
  while (cmdIdx < tokens.length && tokens[cmdIdx].includes("=") && !tokens[cmdIdx].startsWith("-")) {
    cmdIdx++;
  }

  const cmdName = tokens[cmdIdx];
  if (!cmdName) return paths;

  const args = tokens.slice(cmdIdx + 1);
  const base = cmdName.includes("/") ? cmdName.split("/").pop()! : cmdName;

  switch (base) {
    case "rm":
      paths.push(...parseRm(args));
      break;
    case "mv":
      paths.push(...parseMv(args));
      break;
    case "cp":
      paths.push(...parseCp(args));
      break;
    case "touch":
      paths.push(...parseTouch(args));
      break;
    case "chmod":
      paths.push(...parseChmod(args));
      break;
    case "chown":
      paths.push(...parseChown(args));
      break;
    case "tee":
      paths.push(...parseTee(args));
      break;
    case "sed":
      paths.push(...parseSed(args));
      break;
    case "curl":
      paths.push(...parseCurl(args));
      break;
    case "wget":
      paths.push(...parseWget(args));
      break;
    case "git":
      if (args[0] === "checkout") {
        paths.push(...parseGitCheckout(args.slice(1)));
      }
      break;
    // echo, printf, cat: handled by redirect extraction above
    default:
      break;
  }

  return paths;
}

/**
 * Parse a bash command string and return all file paths that the command
 * would affect (write, delete, move, etc.).
 *
 * Handles chained commands (`&&`, `||`, `;`), pipe chains (only considers
 * the last segment for redirects), quoted paths, and common CLI tools.
 */
export function parseBashCommand(command: string): string[] {
  if (!command || typeof command !== "string") return [];

  const parts = splitChainedCommands(command);
  const allPaths: string[] = [];

  for (const part of parts) {
    allPaths.push(...parseSingleCommand(part));
  }

  // Deduplicate
  return [...new Set(allPaths)];
}

/**
 * Categorize a bash command by its primary side-effect.
 *
 * For chained commands, returns the "most destructive" category found:
 *   file_delete > file_create > file_edit > command
 */
export function categorizeCommand(command: string): "file_edit" | "file_create" | "file_delete" | "command" {
  if (!command || typeof command !== "string") return "command";

  const parts = splitChainedCommands(command);
  let worst: "file_edit" | "file_create" | "file_delete" | "command" = "command";
  const severity = { command: 0, file_edit: 1, file_create: 2, file_delete: 3 } as const;

  for (const part of parts) {
    const cat = categorizeSingle(part.trim());
    if (severity[cat] > severity[worst]) {
      worst = cat;
    }
  }

  return worst;
}

function categorizeSingle(command: string): "file_edit" | "file_create" | "file_delete" | "command" {
  if (!command) return "command";

  const lastSeg = lastPipeSegment(command);

  // Check for redirects (creates/overwrites files)
  REDIRECT_RE.lastIndex = 0;
  if (REDIRECT_RE.test(lastSeg)) return "file_create";

  const withoutRedirects = command.replace(REDIRECT_RE, "").trim();
  const tokens = tokenize(withoutRedirects);

  // Skip env prefixes
  let cmdIdx = 0;
  while (cmdIdx < tokens.length && tokens[cmdIdx].includes("=") && !tokens[cmdIdx].startsWith("-")) {
    cmdIdx++;
  }

  const cmdName = tokens[cmdIdx];
  if (!cmdName) return "command";

  const base = cmdName.includes("/") ? cmdName.split("/").pop()! : cmdName;

  switch (base) {
    case "rm":
      return "file_delete";
    case "mv":
      return "file_delete"; // source is deleted, dest is created
    case "touch":
    case "tee":
    case "curl":
    case "wget":
      return "file_create";
    case "cp":
      return "file_create";
    case "sed": {
      const args = tokens.slice(cmdIdx + 1);
      for (const arg of args) {
        if (arg === "-i" || arg === "--in-place" || (arg.startsWith("-i") && arg.length > 2)) {
          return "file_edit";
        }
      }
      return "command";
    }
    case "chmod":
    case "chown":
      return "file_edit";
    case "git":
      if (tokens[cmdIdx + 1] === "checkout") return "file_edit";
      return "command";
    default:
      return "command";
  }
}
