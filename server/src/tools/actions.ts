/** Action management — list, create, update, filter actions. Health checkup for stale/overdue. */
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HyperNet } from "../hypernet";
import { ActionRow, ActionUpdate } from "../db";

export function registerActions(server: McpServer, net: HyperNet): void {
  // List pending/wip actions
  server.registerTool(
    "claudemail_actions",
    { description: "List pending and in-progress action items grouped by project" },
    async (_args: ToolInput): Promise<ToolResult> => {
      const actions = await net.getActions(["pending", "wip"]);
      const groups: Record<string, ActionRow[]> = {};
      for (const a of actions) {
        const key = a.slug || "unassigned";
        if (!groups[key]) groups[key] = [];
        groups[key].push(a);
      }
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ total: actions.length, groups }),
        }],
      };
    }
  );

  // Update action status + fields
  server.registerTool(
    "claudemail_action_update",
    {
      description: "Update an action — status, priority, assignee, due date, notes, or slug",
      inputSchema: z.object({
        id: z.number().describe("Action ID"),
        status: z.string().optional().describe("New status: pending, wip, done, or skip"),
        priority: z.string().optional().describe("Priority: critical, high, normal, or low"),
        assignee: z.string().optional().describe("Callsign or name of assignee (empty to unassign)"),
        due_date: z.string().optional().describe("Due date in YYYY-MM-DD format (empty to clear)"),
        notes: z.string().optional().describe("Free-text notes (empty to clear)"),
        slug: z.string().optional().describe("Project slug"),
      }),
    },
    async (args: ToolInput): Promise<ToolResult> => {
      const id = args.id as number;
      const updates: ActionUpdate = {};

      if (args.status !== undefined) {
        const status = args.status as string;
        if (!["wip", "done", "skip", "pending"].includes(status)) {
          return { content: [{ type: "text", text: JSON.stringify({ error: "Status must be pending, wip, done, or skip" }) }], isError: true };
        }
        updates.status = status;
      }
      if (args.priority !== undefined) {
        const priority = args.priority as string;
        if (!["critical", "high", "normal", "low"].includes(priority)) {
          return { content: [{ type: "text", text: JSON.stringify({ error: "Priority must be critical, high, normal, or low" }) }], isError: true };
        }
        updates.priority = priority;
      }
      if (args.assignee !== undefined) updates.assignee = (args.assignee as string) || null;
      if (args.due_date !== undefined) updates.due_date = (args.due_date as string) || null;
      if (args.notes !== undefined) updates.notes = (args.notes as string) || null;
      if (args.slug !== undefined) updates.slug = (args.slug as string) || null;

      await net.updateAction(id, updates);
      return { content: [{ type: "text", text: JSON.stringify({ updated: true, id, ...updates }) }] };
    }
  );

  // Create an action directly
  server.registerTool(
    "claudemail_action_create",
    {
      description: "Create a new action item — can be brief-extracted or standalone",
      inputSchema: z.object({
        action: z.string().describe("Action description"),
        slug: z.string().optional().describe("Project slug (e.g. my-project, backend-api)"),
        priority: z.string().optional().describe("Priority: critical, high, normal, low (default: normal)"),
        assignee: z.string().optional().describe("Callsign or name of assignee"),
        due_date: z.string().optional().describe("Due date in YYYY-MM-DD format"),
        notes: z.string().optional().describe("Additional context or notes"),
        brief_filename: z.string().optional().describe("Source brief filename (default: manual)"),
      }),
    },
    async (args: ToolInput): Promise<ToolResult> => {
      if (args.priority !== undefined) {
        const priority = args.priority as string;
        if (!["critical", "high", "normal", "low"].includes(priority)) {
          return { content: [{ type: "text", text: JSON.stringify({ error: "Priority must be critical, high, normal, or low" }) }], isError: true };
        }
      }

      const id = await net.insertAction({
        action: args.action as string,
        slug: (args.slug as string) || null,
        brief_filename: (args.brief_filename as string) || "manual",
        priority: (args.priority as string) || "normal",
        assignee: (args.assignee as string) || null,
        due_date: (args.due_date as string) || null,
        notes: (args.notes as string) || null,
      });

      return { content: [{ type: "text", text: JSON.stringify({ created: true, id }) }] };
    }
  );

  // Filtered action list with sorting
  server.registerTool(
    "claudemail_action_list",
    {
      description: "List actions with filters — by status, project, assignee, or priority",
      inputSchema: z.object({
        status: z.array(z.string()).optional().describe("Filter by status(es): pending, wip, done, skip (default: pending, wip)"),
        slug: z.string().optional().describe("Filter by project slug"),
        assignee: z.string().optional().describe("Filter by assignee callsign"),
        priority: z.string().optional().describe("Filter by priority level"),
      }),
    },
    async (args: ToolInput): Promise<ToolResult> => {
      const filter = {
        status: (args.status as string[] | undefined) || ["pending", "wip"],
        slug: args.slug as string | undefined,
        assignee: args.assignee as string | undefined,
        priority: args.priority as string | undefined,
      };

      const actions = await net.listActions(filter);
      const groups: Record<string, ActionRow[]> = {};
      for (const a of actions) {
        const key = a.slug || "unassigned";
        if (!groups[key]) groups[key] = [];
        groups[key].push(a);
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({ total: actions.length, filter, groups }),
        }],
      };
    }
  );

  // Check-up: surfaces stale WIP actions and overdue items
  server.registerTool(
    "claudemail_checkup",
    {
      description: "Action health check — shows stale WIP actions (forgot to mark done?), overdue items, and workload summary",
      inputSchema: z.object({
        stale_hours: z.number().optional().describe("Hours before a WIP action is considered stale (default: 4)"),
      }),
    },
    async (args: ToolInput): Promise<ToolResult> => {
      const staleHours = (args.stale_hours as number) || 4;
      const result = await net.getCheckup(staleHours);

      const lines: string[] = [];

      if (result.stale_wip.length > 0) {
        lines.push(`STALE WIP (>${staleHours}h) — did you finish these?`);
        for (const t of result.stale_wip) {
          const hours = Math.round(
            (Date.now() - new Date(t.wip_since + "Z").getTime()) / 3600000
          );
          lines.push(`  #${t.id} [${t.slug || "?"}] ${t.action} (WIP for ${hours}h)`);
        }
      }

      if (result.overdue.length > 0) {
        lines.push("");
        lines.push("OVERDUE");
        for (const t of result.overdue) {
          lines.push(`  #${t.id} [${t.slug || "?"}] ${t.action} (due ${t.due_date}, ${t.status})`);
        }
      }

      if (result.stale_wip.length === 0 && result.overdue.length === 0) {
        lines.push("All clear — no stale or overdue actions.");
      }

      lines.push("");
      lines.push(`Workload: ${result.pending_count} pending, ${result.wip_count} WIP`);

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            stale_wip: result.stale_wip,
            overdue: result.overdue,
            pending_count: result.pending_count,
            wip_count: result.wip_count,
            summary: lines.join("\n"),
          }),
        }],
      };
    }
  );
}
