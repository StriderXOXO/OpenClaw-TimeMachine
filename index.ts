import path from "node:path";
import fs from "node:fs";

import type { OpenClawPluginApi, OpenClawPluginDefinition } from "openclaw/plugin-sdk/core";

import { ContentStore } from "./src/db/content-store.js";
import { TimelineDb } from "./src/db/timeline-db.js";
import { createBeforeToolCallHook } from "./src/hooks/before-tool-call.js";
import { createAfterToolCallHook } from "./src/hooks/after-tool-call.js";
import { createRpcMethods } from "./src/gateway/rpc-methods.js";
import { createRetentionService } from "./src/service/retention-service.js";

const DEFAULT_RETENTION_DAYS = 30;
const DEFAULT_MAX_SNAPSHOT_SIZE_MB = 50;
const DEFAULT_EXCLUDE_PATTERNS = [
  "node_modules/**",
  ".git/**",
  "*.lock",
  "dist/**",
];

const timeMachinePlugin: OpenClawPluginDefinition = {
  id: "time-machine",
  name: "Time Machine",
  description: "Visual undo for AI actions. Snapshot, browse, and revert.",

  register(api: OpenClawPluginApi) {
    const pluginConfig = (api.pluginConfig ?? {}) as Record<string, unknown>;

    if (pluginConfig.enabled === false) return;

    const retentionDays =
      typeof pluginConfig.retentionDays === "number"
        ? pluginConfig.retentionDays
        : DEFAULT_RETENTION_DAYS;

    const maxSnapshotSizeMb =
      typeof pluginConfig.maxSnapshotSizeMb === "number"
        ? pluginConfig.maxSnapshotSizeMb
        : DEFAULT_MAX_SNAPSHOT_SIZE_MB;

    const excludePatterns = Array.isArray(pluginConfig.excludePatterns)
      ? (pluginConfig.excludePatterns as string[])
      : DEFAULT_EXCLUDE_PATTERNS;

    // Resolve storage paths
    const stateDir =
      process.env.OPENCLAW_STATE_DIR ?? `${process.env.HOME}/.openclaw`;
    const tmDir = path.join(stateDir, "time-machine");
    const dbPath = path.join(tmDir, "timeline.db");
    const blobDir = path.join(tmDir, "blobs");

    // Ensure directories exist
    fs.mkdirSync(tmDir, { recursive: true });
    fs.mkdirSync(blobDir, { recursive: true });

    // Initialize core services
    const db = new TimelineDb(dbPath);
    const contentStore = new ContentStore(blobDir, maxSnapshotSizeMb);

    // ── Hooks ──────────────────────────────────────────────────────────
    api.on("before_tool_call", createBeforeToolCallHook(db, contentStore, excludePatterns), {
      priority: 100,
    });

    api.on("after_tool_call", createAfterToolCallHook(db, contentStore), {
      priority: 100,
    });

    // ── Gateway RPC methods ────────────────────────────────────────────
    const rpcMethods = createRpcMethods(db, contentStore);
    for (const [method, handler] of Object.entries(rpcMethods)) {
      api.registerGatewayMethod(method, handler as (...args: unknown[]) => unknown);
    }

    // ── HTTP route for web UI ──────────────────────────────────────────
    const uiDir = path.resolve(
      new URL(".", import.meta.url).pathname,
      "src",
      "ui",
    );

    api.registerHttpRoute({
      path: "/time-machine",
      match: "prefix",
      auth: "gateway",
      handler: async (req, res) => {
        const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
        let filePath = url.pathname.replace(/^\/time-machine\/?/, "");

        // Default to index page
        if (!filePath || filePath === "/") {
          filePath = "time-machine-page.html";
        }

        const fullPath = path.join(uiDir, filePath);

        // Security: prevent directory traversal
        if (!fullPath.startsWith(uiDir)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }

        try {
          const content = fs.readFileSync(fullPath);
          const ext = path.extname(filePath);
          const contentType =
            ext === ".html"
              ? "text/html"
              : ext === ".css"
                ? "text/css"
                : ext === ".js" || ext === ".ts"
                  ? "application/javascript"
                  : "application/octet-stream";

          res.writeHead(200, { "Content-Type": contentType });
          res.end(content);
        } catch {
          res.writeHead(404);
          res.end("Not found");
        }
      },
    });

    // ── Slash command: /timemachine ─────────────────────────────────────
    api.registerCommand({
      name: "timemachine",
      description: "View AI action history and revert changes",
      acceptsArgs: true,
      handler: async (ctx) => {
        const args = ctx.args?.trim() ?? "";

        if (args === "undo") {
          // Revert the most recent action
          const { entries } = db.listEntries({ limit: 1 });
          if (entries.length === 0) {
            return { text: "No actions to undo." };
          }

          const latest = entries[0];
          const { RevertEngine } = await import("./src/revert/revert-engine.js");
          const revertEngine = new RevertEngine(db, contentStore);
          const result = await revertEngine.revert(latest.id, "backup");

          if (result.success) {
            return {
              text: `Reverted "${latest.description}" — restored ${result.filesRestored} file(s).`,
            };
          }
          return { text: `Revert failed: ${result.error ?? "unknown error"}` };
        }

        if (args === "status") {
          const stats = db.getStats();
          return {
            text: [
              `Time Machine: ${stats.totalEntries} actions, ${stats.totalSnapshots} snapshots`,
              stats.oldestEntry
                ? `Oldest: ${new Date(stats.oldestEntry).toLocaleString()}`
                : "",
              stats.newestEntry
                ? `Latest: ${new Date(stats.newestEntry).toLocaleString()}`
                : "",
            ]
              .filter(Boolean)
              .join("\n"),
          };
        }

        // Default: show last 5 actions + link to UI
        const { entries } = db.listEntries({ limit: 5 });

        if (entries.length === 0) {
          return { text: "No actions recorded yet." };
        }

        const lines = entries.map((e, i) => {
          const time = new Date(e.created_at ?? 0).toLocaleTimeString();
          const status = e.status === "reverted" ? " (reverted)" : "";
          return `${i + 1}. [${time}] ${e.description}${status}`;
        });

        lines.push("");
        lines.push("Open /time-machine in your browser for the full timeline.");
        lines.push("Commands: /timemachine undo | /timemachine status");

        return { text: lines.join("\n") };
      },
    });

    // ── Retention service ──────────────────────────────────────────────
    const retention = createRetentionService(db, contentStore, retentionDays);
    api.registerService(retention);
  },
};

export default timeMachinePlugin;
