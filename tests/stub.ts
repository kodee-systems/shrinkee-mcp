import { createServer, type Server } from "node:http";
import sharp from "sharp";

export type Stub = {
  url: string;
  requests: Array<{ method: string; path: string; key: string; bytes: number }>;
  close(): Promise<void>;
  delayMs: number;
  /** Runs while a picture is being "processed", before the answer goes out. */
  onImage?: () => void | Promise<void>;
  /** Pictures answered, whether or not the caller still waited: what an account would pay for. */
  billed: number;
};

/** The type the API answers with: the asked format, else the format of the input. */
function answerType(body: Buffer): string {
  const asked = body.toString("latin1").match(/name="format"\r\n\r\n([a-z]+)/)?.[1];
  if (asked) return `image/${asked}`;
  if (body.includes(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "image/png";
  if (body.includes("WEBPVP8")) return "image/webp";
  return "image/jpeg";
}

/** A stand-in for the API: keys name the behaviour. */
export async function startStub(): Promise<Stub> {
  const requests: Stub["requests"] = [];
  const webp = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#789" } }).webp().toBuffer();
  const stub = { requests, delayMs: 0, billed: 0 } as Stub;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const key = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
      requests.push({ method: req.method ?? "", path: req.url ?? "", key, bytes: Buffer.concat(chunks).length });
      if (stub.delayMs) await new Promise((r) => setTimeout(r, stub.delayMs));
      const send = (status: number, headers: Record<string, string>, body: Buffer | string) => {
        res.writeHead(status, headers);
        res.end(body);
      };
      const error = (status: number, code: string, message: string, extra: Record<string, string> = {}) =>
        send(status, { "content-type": "application/json", "x-request-id": "req_stub", ...extra }, JSON.stringify({ error: { code, message } }));
      if (key === "key-401") return error(401, "INVALID_API_KEY", "bad key");
      if (key === "key-402") return error(402, "API_SUBSCRIPTION_REQUIRED", "no plan");
      if (key === "key-429") return error(429, "RATE_LIMITED", "slow down", { "retry-after": "1" });
      if (req.url === "/v1/whoami") {
        return send(200, { "content-type": "application/json" }, JSON.stringify({ userId: "u", apiKeyId: "k", accountId: "a", organization: "o", workspaceId: "w1", workspaceName: "Test workspace" }));
      }
      if (key === "key-kept") return send(200, { "content-type": "image/jpeg", "x-shrinkee-result": "original-kept", "x-request-id": "req_kept" }, Buffer.concat(chunks).subarray(0, 4));
      if (key === "key-daily") return error(429, "DAILY_CAP_REACHED", "daily cap", { "retry-after": "3600" });
      await stub.onImage?.();
      stub.billed += 1;
      // "key-fallback" stands for an API that could not write the asked format and wrote PNG.
      return send(200, { "content-type": key === "key-fallback" ? "image/png" : answerType(Buffer.concat(chunks)), "x-request-id": "req_ok" }, webp);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  stub.url = `http://127.0.0.1:${port}`;
  stub.close = () => new Promise((resolve) => server.close(() => resolve()));
  return stub;
}
