/** Instance roster — heartbeat status, read coverage, online/offline detection. */
import { McpServer, ToolInput, ToolResult } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HyperNet, RosterEntry } from "../hypernet";

export function registerRoster(server: McpServer, net: HyperNet): void {
  server.registerTool(
    "claudemail_roster",
    { description: "Show all instances in the mesh with liveness (ping-based) and read coverage" },
    async (_args: ToolInput): Promise<ToolResult> => {
      try {
        const { instances } = await net.getRoster();

        const summary = instances.map((inst: RosterEntry) => ({
          instance: inst.instanceId,
          node: inst.nodeId,
          callsign: inst.callsign,
          status: inst.online ? "online" : "offline",
          lastSeen: inst.lastSeen,
          reads: inst.reads,
          lastRead: inst.lastRead,
        }));

        return { content: [{ type: "text", text: JSON.stringify({ instances: summary }) }] };
      } catch (err) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "HyperNet unreachable", detail: String(err) }) }],
          isError: true,
        };
      }
    }
  );
}
