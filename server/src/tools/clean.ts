/** Archive old read briefs (default 7 days). Starred briefs are preserved. */
import * as fs from "fs";
import * as path from "path";
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import Database from "better-sqlite3";
import { z } from "zod";
import { ClaudeMailConfig } from "../config";

export function registerClean(server: McpServer, db: Database.Database, config: ClaudeMailConfig): void {
  server.registerTool(
    "claudemail_clean",
    {
      description: "Archive read briefs older than N days (default 7). Starred briefs are preserved.",
      inputSchema: z.object({
        days: z.number().optional().describe("Age threshold in days (default: 7)"),
      }),
    },
    async (args: ToolInput): Promise<ToolResult> => {
      const days = (args.days as number) || 7;
      const archiveDir = path.join(config.mailboxDir, "archive");

      if (!fs.existsSync(archiveDir)) {
        fs.mkdirSync(archiveDir, { recursive: true });
      }

      // Find read, unstarred briefs older than threshold
      const old = db.prepare(
        `SELECT filename FROM inbox
         WHERE read_at IS NOT NULL
         AND starred = 0
         AND read_at < datetime('now', '-${days} days')
         ORDER BY read_at ASC`
      ).all() as Array<{ filename: string }>;

      const archived: string[] = [];
      const missing: string[] = [];

      for (const row of old) {
        const src = path.join(config.mailboxDir, row.filename);
        const dest = path.join(archiveDir, row.filename);

        if (fs.existsSync(src)) {
          fs.renameSync(src, dest);
          archived.push(row.filename);
        } else {
          missing.push(row.filename);
        }

        // Remove from inbox DB
        db.prepare("DELETE FROM inbox WHERE filename = ?").run(row.filename);
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            archived: archived.length,
            archived_files: archived,
            missing_files: missing,
            threshold_days: days,
          }),
        }],
      };
    }
  );
}
