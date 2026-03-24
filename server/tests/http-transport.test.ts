import { describe, it, expect, afterAll } from "vitest";
import * as http from "http";
import { gatewayCall, GatewayConfig } from "../src/http-transport";

let testServer: http.Server;
let serverPort: number;

// Spin up a tiny HTTP server for testing
function startServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<number> {
  return new Promise((resolve) => {
    testServer = http.createServer(handler);
    testServer.listen(0, () => {
      const addr = testServer.address();
      if (addr && typeof addr === "object") {
        serverPort = addr.port;
        resolve(addr.port);
      }
    });
  });
}

afterAll(() => {
  if (testServer) testServer.close();
});

describe("gatewayCall", () => {
  it("sends POST with correct JSON body and returns response", async () => {
    let receivedBody = "";
    const port = await startServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        receivedBody = body;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ result: "ok" }));
      });
    });

    const gw: GatewayConfig = { url: `http://127.0.0.1:${port}/api/tool`, timeout: 5000 };
    const result = await gatewayCall(gw, "test_tool", { key: "value" });

    expect(result).toEqual({ result: "ok" });

    const parsed = JSON.parse(receivedBody);
    expect(parsed.name).toBe("test_tool");
    expect(parsed.arguments).toEqual({ key: "value" });
  });

  it("throws on non-200 response", async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(500);
      res.end("Internal Server Error");
    });

    const gw: GatewayConfig = { url: `http://127.0.0.1:${port}/api/tool`, timeout: 5000 };
    await expect(gatewayCall(gw, "bad_tool")).rejects.toThrow("Gateway 500");
  });

  it("throws on timeout", async () => {
    const port = await startServer((_req, _res) => {
      // Never respond
    });

    const gw: GatewayConfig = { url: `http://127.0.0.1:${port}/api/tool`, timeout: 100 };
    await expect(gatewayCall(gw, "slow_tool")).rejects.toThrow();
  });

  it("sends empty arguments when none provided", async () => {
    let receivedBody = "";
    const port = await startServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        receivedBody = body;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    const gw: GatewayConfig = { url: `http://127.0.0.1:${port}/api/tool`, timeout: 5000 };
    await gatewayCall(gw, "no_args");

    const parsed = JSON.parse(receivedBody);
    expect(parsed.arguments).toEqual({});
  });

  it("sends Content-Type application/json header", async () => {
    let contentType = "";
    const port = await startServer((req, res) => {
      contentType = req.headers["content-type"] || "";
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({}));
      });
    });

    const gw: GatewayConfig = { url: `http://127.0.0.1:${port}/api/tool`, timeout: 5000 };
    await gatewayCall(gw, "header_test");

    expect(contentType).toBe("application/json");
  });
});
