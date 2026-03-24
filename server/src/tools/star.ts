/** Toggle star on a brief. Starred briefs survive clean/archive. */
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import Database from "better-sqlite3";
import { z } from "zod";
import { toggleStar } from "../db";

export function registerStar(server: McpServer, db: Database.Database): void {
  server.registerTool(
    "claudemail_star",
    {
      description: "Toggle star on a brief (starred briefs survive clean)",
      inputSchema: z.object({
        filename: z.string().describe("Brief filename"),
      }),
    },
    async (args: ToolInput): Promise<ToolResult> => {
      const filename = args.filename as string;
      const starred = toggleStar(db, filename);
      return { content: [{ type: "text", text: JSON.stringify({ filename, starred }) }] };
    }
  );
}
