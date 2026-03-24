/** Check inbox — returns unread count and list without marking read. */
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import Database from "better-sqlite3";
import { ClaudeMailConfig, getAllCallsigns } from "../config";
import { getUnread, getUnreadCount, syncMailbox } from "../db";

export function registerCheck(server: McpServer, db: Database.Database, config: ClaudeMailConfig): void {
  server.registerTool(
    "claudemail_check",
    { description: "Show unread brief count and list without marking read" },
    async (_args: ToolInput): Promise<ToolResult> => {
      const allCallsigns = getAllCallsigns();
      const allInstanceIds = config.instances.map((i) => i.id);
      const allNodeIds = config.nodes.map((n) => n.id);
      syncMailbox(db, config.mailboxDir, config.localNodeId, allCallsigns, allInstanceIds, allNodeIds);

      const unread = getUnread(db);
      const count = getUnreadCount(db);

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            unread_count: count,
            briefs: unread.map((b) => ({
              filename: b.filename,
              source: b.source,
              received_at: b.received_at,
              from_instance: b.from_instance,
              to_instance: b.to_instance,
              starred: b.starred === 1,
            })),
          }),
        }],
      };
    }
  );
}
