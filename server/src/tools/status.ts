/** Dashboard — local file count, remote node reachability, inbox stats. */
import * as fs from "fs";
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import Database from "better-sqlite3";
import { ClaudeMailConfig, getRemoteNodes, getGatewayUrl } from "../config";
import { getInboxStats } from "../db";
import { getActiveCallsign } from "../callsign";
import { gatewayCall, GatewayConfig } from "../http-transport";

export function registerStatus(server: McpServer, db: Database.Database, config: ClaudeMailConfig): void {
  server.registerTool(
    "claudemail_status",
    { description: "Dashboard: local instance info, all node reachability, inbox stats" },
    async (_args: ToolInput): Promise<ToolResult> => {
      const localFiles = fs.readdirSync(config.mailboxDir)
        .filter((f) => !f.startsWith(".") && f !== "server" && f !== "archive" && (f.endsWith(".md") || f.endsWith(".txt")));

      const remoteNodes = getRemoteNodes(config.localNodeId);
      const nodeStatus: { id: string; reachable: boolean; files: number }[] = [];

      for (const node of remoteNodes) {
        try {
          const gw: GatewayConfig = { url: getGatewayUrl(node) };
          const result = await gatewayCall(gw, "claudemail_brief_list", {}) as { files: string[] };
          nodeStatus.push({ id: node.id, reachable: true, files: result.files.length });
        } catch {
          nodeStatus.push({ id: node.id, reachable: false, files: 0 });
        }
      }

      const stats = getInboxStats(db);
      const callsign = getActiveCallsign();

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            instance: config.localInstanceId,
            callsign,
            node: config.localNodeId,
            local: { files: localFiles.length },
            remoteNodes: nodeStatus,
            inbox: stats,
            mesh: config.nodes.map((n) => n.id),
          }),
        }],
      };
    }
  );
}
