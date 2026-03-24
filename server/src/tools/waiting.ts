/** Show briefs you sent that recipients have not read yet. */
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import Database from "better-sqlite3";
import { ClaudeMailConfig, getRemoteNodes, getGatewayUrl } from "../config";
import { getActiveCallsign } from "../callsign";
import { gatewayCall, GatewayConfig } from "../http-transport";

interface WaitingBrief {
  filename: string;
  sent_at: string;
  to_instance: string | null;
  read_by: string[];
}

export function registerWaiting(server: McpServer, db: Database.Database, config: ClaudeMailConfig): void {
  server.registerTool(
    "claudemail_waiting",
    { description: "Show briefs you sent that recipients haven't read yet" },
    async (_args: ToolInput): Promise<ToolResult> => {
      const callsign = getActiveCallsign() || config.localCallsign;

      // Get briefs sent by this instance (source = local node, from_instance = our callsign)
      const sent = db.prepare(
        "SELECT filename, received_at, to_instance FROM inbox WHERE source = ? AND from_instance = ? ORDER BY received_at DESC LIMIT 20"
      ).all(config.localNodeId, callsign) as Array<{
        filename: string;
        received_at: string;
        to_instance: string | null;
      }>;

      if (sent.length === 0) {
        return { content: [{ type: "text", text: JSON.stringify({ waiting: [], sent_count: 0 }) }] };
      }

      // Check reads on all remote nodes
      const remoteNodes = getRemoteNodes(config.localNodeId);
      const readMap = new Map<string, string[]>();

      for (const node of remoteNodes) {
        try {
          const gw: GatewayConfig = { url: getGatewayUrl(node) };
          const result = await gatewayCall(gw, "claudemail_cnet_query", {
            operation: "get_roster",
            params: {},
          }) as { instances: Array<{ instanceId: string }>; reads?: Array<{ instance_id: string; filename: string }> };

          // Also try to get reads for specific files
          for (const brief of sent) {
            try {
              const readResult = await gatewayCall(gw, "claudemail_cnet_query", {
                operation: "get_reads",
                params: { filename: brief.filename },
              }) as { readers: string[] };
              const existing = readMap.get(brief.filename) || [];
              readMap.set(brief.filename, [...existing, ...readResult.readers]);
            } catch {}
          }
        } catch {}
      }

      const waiting: WaitingBrief[] = [];
      for (const brief of sent) {
        const readers = readMap.get(brief.filename) || [];
        // Filter out self
        const otherReaders = readers.filter((r) => r !== callsign);
        waiting.push({
          filename: brief.filename,
          sent_at: brief.received_at,
          to_instance: brief.to_instance,
          read_by: otherReaders,
        });
      }

      // Only show briefs that haven't been fully read
      const unread = waiting.filter((w) => w.read_by.length === 0);
      const partiallyRead = waiting.filter((w) => w.read_by.length > 0);

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            unread_by_recipient: unread,
            read_by_some: partiallyRead,
            sent_count: sent.length,
          }),
        }],
      };
    }
  );
}
