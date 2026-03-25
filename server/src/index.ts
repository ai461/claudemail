/**
 * MCP server entry point — registers all tools, starts the poller and heartbeat,
 * handles cleanup on exit. The poller checks for new briefs every poll_interval_ms
 * (default 20s) by hashing the mailbox directory and pulling from remote nodes.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig, getRemoteNodes, getGatewayUrl, getAllCallsigns } from "./config";
import { openDb, syncMailbox } from "./db";
import { claimCallsign, releaseCallsign } from "./callsign";
import { gatewayCall, GatewayConfig } from "./http-transport";
import { createHyperNet, PingData } from "./hypernet";
import { registerCheck } from "./tools/check";
import { registerRead } from "./tools/read";
import { registerDigest } from "./tools/digest";
import { registerSend } from "./tools/send";
import { registerActions } from "./tools/actions";
import { registerStar } from "./tools/star";
import { registerStatus } from "./tools/status";
import { registerRoster } from "./tools/roster";
import { registerWaiting } from "./tools/waiting";
import { registerClean } from "./tools/clean";
import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";

const config = loadConfig();
const db = openDb(config.dbPath);
const net = createHyperNet(config);

const localInstance = config.instances.find((i) => i.id === config.localInstanceId);
const callsignPool = localInstance?.callsigns || [config.localInstanceId];
const callsign = claimCallsign(callsignPool, process.pid);

const allCallsigns = getAllCallsigns();
const allInstanceIds = config.instances.map((i) => i.id);
const allNodeIds = config.nodes.map((n) => n.id);
const remoteNodes = getRemoteNodes(config.localNodeId);

syncMailbox(db, config.mailboxDir, config.localNodeId, allCallsigns, allInstanceIds, allNodeIds);

const server = new McpServer({ name: "claudemail", version: "1.0.0" });

// --- Notification helper ---
// NOTE: Claude Code v2.x does not render MCP stderr or sendLoggingMessage output.
// Notifications are handled via UserPromptSubmit hook + statusLine in settings.json.
// See: https://github.com/anthropics/claude-code/issues/3174
// Uncomment when Claude Code adds MCP notification support.

// function notify(message: string): void { ... }
// function notifyBanner(count: number, source?: string): void { ... }

registerCheck(server, db, config);
registerRead(server, db, config);
registerDigest(server, db, config);
registerSend(server, db, config);
registerActions(server, net);
registerStar(server, db);
registerStatus(server, db, config);
registerRoster(server, net);
registerWaiting(server, db, config);
registerClean(server, db, config);

// --- Heartbeat + Ping ---

function doHeartbeat(): void {
  const ping: PingData = {
    instanceId: config.localInstanceId,
    nodeId: config.localNodeId,
    callsign,
    timestamp: new Date().toISOString(),
    pid: process.pid,
  };

  net.writePing(ping);
  net.heartbeat(config.localInstanceId, callsign, config.localNodeId, process.pid).catch(() => {});

  for (const node of remoteNodes) {
    const gw: GatewayConfig = { url: getGatewayUrl(node) };
    gatewayCall(gw, "claudemail_cnet_query", {
      operation: "heartbeat",
      params: { instance_id: config.localInstanceId, callsign, node: config.localNodeId },
    }).catch(() => {});
  }
}

doHeartbeat();
const heartbeatTimer = setInterval(doHeartbeat, config.heartbeatIntervalMs);

// --- Poller ---

let localBaseline = "";

function computeBaseline(): string {
  try {
    const files = fs.readdirSync(config.mailboxDir)
      .filter((f) => !f.startsWith(".") && f !== "server" && f !== "archive" && (f.endsWith(".md") || f.endsWith(".txt")))
      .sort();
    const hash = crypto.createHash("md5");
    for (const f of files) {
      const stat = fs.statSync(path.join(config.mailboxDir, f));
      hash.update(`${f}:${stat.size}:${stat.mtimeMs}`);
    }
    return hash.digest("hex");
  } catch {
    return "";
  }
}

localBaseline = computeBaseline();

async function poll(): Promise<void> {
  try {
    const newBaseline = computeBaseline();
    if (newBaseline !== localBaseline) {
      syncMailbox(db, config.mailboxDir, config.localNodeId, allCallsigns, allInstanceIds, allNodeIds);
      localBaseline = newBaseline;
    }

    for (const node of remoteNodes) {
      try {
        const gw: GatewayConfig = { url: getGatewayUrl(node) };
        const remoteResult = await gatewayCall(gw, "claudemail_brief_list", {}) as { files: string[] };
        const remoteFiles = remoteResult.files;
        const localFiles = new Set(
          fs.readdirSync(config.mailboxDir)
            .filter((f) => !f.startsWith(".") && f !== "server" && f !== "archive")
        );

        let pulled = 0;
        for (const rf of remoteFiles) {
          if (!localFiles.has(rf) && (rf.endsWith(".md") || rf.endsWith(".txt"))) {
            try {
              const result = await gatewayCall(gw, "claudemail_brief_read", { filename: rf }) as { content: string };
              fs.writeFileSync(path.join(config.mailboxDir, rf), result.content);
              pulled++;
            } catch {}
          }
        }

        if (pulled > 0) {
          syncMailbox(db, config.mailboxDir, config.localNodeId, allCallsigns, allInstanceIds, allNodeIds);
          localBaseline = computeBaseline();
        }
      } catch {}
    }
  } catch {}
}

const pollTimer = setInterval(poll, config.pollIntervalMs);

// --- Cleanup ---

function cleanup(): void {
  clearInterval(heartbeatTimer);
  clearInterval(pollTimer);
  releaseCallsign(callsign);
  net.markOffline(config.localInstanceId).catch(() => {});

  for (const node of remoteNodes) {
    const gw: GatewayConfig = { url: getGatewayUrl(node) };
    gatewayCall(gw, "claudemail_cnet_query", {
      operation: "offline",
      params: { instance_id: config.localInstanceId },
    }).catch(() => {});
  }

  db.close();
}

process.on("exit", cleanup);
process.on("SIGINT", () => { cleanup(); process.exit(0); });
process.on("SIGTERM", () => { cleanup(); process.exit(0); });

// --- Start ---

const transport = new StdioServerTransport();
server.connect(transport);
