/**
 * HTTP transport for cross-node communication.
 * Each node runs an HTTP gateway. This module sends tool calls to remote gateways.
 */
/**
 * HTTP transport layer for cross-node communication.
 * All calls go through the remote node's HTTP MCP gateway.
 */

export interface GatewayConfig {
  url: string; // e.g. http://10.0.0.1:3300/api/tool
  timeout?: number;
}

export async function gatewayCall(
  config: GatewayConfig,
  tool: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  const res = await fetch(config.url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: tool, arguments: args }),
    signal: AbortSignal.timeout(config.timeout || 10000),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Gateway ${res.status}: ${body.slice(0, 300)}`);
  }

  return res.json();
}
