/** Read a specific brief by filename, mark as read. */
import * as fs from "fs";
import * as path from "path";
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import Database from "better-sqlite3";
import { z } from "zod";
import { ClaudeMailConfig, getRemoteNodes, getGatewayUrl } from "../config";
import { markRead } from "../db";
import { getActiveCallsign } from "../callsign";
import { gatewayCall, GatewayConfig } from "../http-transport";

export function registerRead(server: McpServer, db: Database.Database, config: ClaudeMailConfig): void {
  server.registerTool(
    "claudemail_read",
    {
      description: "Read a specific brief and mark it as read",
      inputSchema: z.object({
        filename: z.string().describe("Brief filename"),
      }),
    },
    async (args: ToolInput): Promise<ToolResult> => {
      const filename = args.filename as string;
      const localPath = path.join(config.mailboxDir, filename);
      let content: string;

      if (fs.existsSync(localPath)) {
        content = fs.readFileSync(localPath, "utf-8");
      } else {
        // Try fetching from any remote node
        let found = false;
        content = "";
        for (const node of getRemoteNodes(config.localNodeId)) {
          try {
            const gw: GatewayConfig = { url: getGatewayUrl(node) };
            const result = await gatewayCall(gw, "claudemail_brief_read", { filename }) as { content: string };
            content = result.content;
            found = true;
            break;
          } catch {}
        }
        if (!found) {
          return { content: [{ type: "text", text: JSON.stringify({ error: `Brief not found: ${filename}` }) }], isError: true };
        }
      }

      markRead(db, filename);

      const callsign = getActiveCallsign();
      if (callsign) {
        // Record read on all remote nodes
        for (const node of getRemoteNodes(config.localNodeId)) {
          const gw: GatewayConfig = { url: getGatewayUrl(node) };
          gatewayCall(gw, "claudemail_cnet_query", {
            operation: "record_read",
            params: { filename, instance_id: callsign },
          }).catch(() => {});
        }
      }

      return { content: [{ type: "text", text: JSON.stringify({ filename, content, marked_read: true }) }] };
    }
  );
}
