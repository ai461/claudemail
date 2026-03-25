/** Send a brief to one or all instances, deliver via HTTP mesh. */
import * as fs from "fs";
import * as path from "path";
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import Database from "better-sqlite3";
import { z } from "zod";
import { ClaudeMailConfig, getDeliveryNodes, getGatewayUrl, getSignature } from "../config";
import { insertBrief } from "../db";
import { getActiveCallsign } from "../callsign";
import { gatewayCall, GatewayConfig } from "../http-transport";

function slugify(text: string): string {
  return text.toLowerCase().trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/[\s]+/g, "-")
    .slice(0, 60);
}

export function registerSend(server: McpServer, db: Database.Database, config: ClaudeMailConfig): void {
  server.registerTool(
    "claudemail_send",
    {
      description: "Write a ClaudeMail brief and deliver to target node(s) in the mesh",
      inputSchema: z.object({
        title: z.string().describe("Brief title"),
        body: z.string().describe("Markdown body content"),
        to: z.string().optional().describe("Target instance/callsign or 'all' (default: all)"),
      }),
    },
    async (args: ToolInput): Promise<ToolResult> => {
      const title = args.title as string;
      const body = args.body as string;
      const to = (args.to as string) || "all";
      const callsign = getActiveCallsign() || config.localCallsign;

      const slug = slugify(title) || "unnamed-brief";
      let filename = `${slug}.md`;
      let counter = 2;
      while (fs.existsSync(path.join(config.mailboxDir, filename))) {
        filename = `${slug}-${counter}.md`;
        counter++;
      }

      const date = new Date().toISOString().split("T")[0];
      const sig = getSignature(callsign);
      const content = `# ClaudeMail Brief: ${title}\n\nDate: ${date}\nFrom: ${callsign} (${config.localNodeId})\nTo: ${to}\n\n---\n\n${body}\n\n---\n${sig}\n`;

      const localPath = path.join(config.mailboxDir, filename);
      fs.writeFileSync(localPath, content);

      const now = new Date().toISOString();
      insertBrief(db, {
        filename,
        source: config.localNodeId,
        received_at: now,
        read_at: now,
        from_instance: config.localInstanceId,
        to_instance: to,
        from_node: config.localNodeId,
        to_node: to === "all" ? "all" : undefined,
      });

      // Deliver to target nodes via mesh
      const targetNodes = getDeliveryNodes(to, config.localNodeId);
      const deliveryResults: { nodeId: string; ok: boolean; error?: string }[] = [];

      for (const node of targetNodes) {
        try {
          const gw: GatewayConfig = { url: getGatewayUrl(node) };
          await gatewayCall(gw, "claudemail_receive", {
            filename,
            content,
            from_instance: config.localInstanceId,
            to_instance: to,
            from_node: config.localNodeId,
          });
          await gatewayCall(gw, "claudemail_cnet_query", {
            operation: "record_read",
            params: { filename, instance_id: config.localInstanceId },
          }).catch(() => {});
          deliveryResults.push({ nodeId: node.id, ok: true });
        } catch (err) {
          deliveryResults.push({ nodeId: node.id, ok: false, error: String(err) });
        }
      }

      const allOk = deliveryResults.every((r) => r.ok);
      const delivered = deliveryResults.filter((r) => r.ok).map((r) => r.nodeId);
      const failed = deliveryResults.filter((r) => !r.ok).map((r) => r.nodeId);

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            delivered: allOk,
            filename,
            to,
            nodes_delivered: delivered,
            nodes_failed: failed,
          }),
        }],
        isError: !allOk && delivered.length === 0,
      };
    }
  );
}
