// Minimal type declarations for @modelcontextprotocol/sdk
// The full SDK types cause OOM on low-memory machines (2GB)
// These stubs cover only the APIs we use.

declare module "@modelcontextprotocol/sdk/server/mcp.js" {
  export interface ToolInput {
    [key: string]: unknown;
  }

  export interface TextContent {
    type: "text";
    text: string;
  }

  export interface ToolResult {
    content: TextContent[];
    isError?: boolean;
  }

  export type ToolCallback = (args: ToolInput) => Promise<ToolResult>;

  export interface ToolRegistration {
    description: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    inputSchema?: any;
  }

  export interface Implementation {
    name: string;
    version: string;
  }

  export interface Transport {
    start(): Promise<void>;
    close(): Promise<void>;
  }

  export class McpServer {
    constructor(info: Implementation);
    registerTool(
      name: string,
      config: ToolRegistration,
      callback: ToolCallback
    ): void;
    connect(transport: Transport): Promise<void>;
    close(): Promise<void>;
  }
}

declare module "@modelcontextprotocol/sdk/server/stdio.js" {
  import { Transport } from "@modelcontextprotocol/sdk/server/mcp.js";

  export class StdioServerTransport implements Transport {
    constructor();
    start(): Promise<void>;
    close(): Promise<void>;
  }
}
