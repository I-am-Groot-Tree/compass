import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export class EndpointDeniedError extends Error {
  readonly code = "mcp_endpoint_denied";
  constructor(message: string) {
    super(message);
    this.name = "EndpointDeniedError";
  }
}

export function isForbiddenTargetIp(rawIp: string, allowLoopbackFixture: boolean): boolean {
  const normalized = rawIp.toLowerCase().startsWith("::ffff:")
    ? rawIp.slice(7)
    : rawIp.toLowerCase();
  const version = net.isIP(normalized);
  if (version === 4) {
    const [a, b] = normalized.split(".").map(Number);
    // Cloud metadata (169.254.0.0/16), unspecified (0.0.0.0/8), multicast/reserved (>=224) always denied
    if ((a === 169 && b === 254) || a === 0 || a >= 224) return true;
    if (a === 127) return !allowLoopbackFixture;
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return true;
    return false;
  }
  if (version === 6) {
    if (normalized === "::1") return !allowLoopbackFixture;
    if (
      normalized === "::" ||
      normalized.startsWith("fe80:") ||
      normalized.startsWith("fc") ||
      normalized.startsWith("fd") ||
      normalized.startsWith("ff")
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export function createPinnedLookup(
  allowLoopbackFixture: boolean,
): http.ClientRequestArgs["lookup"] {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) {
        callback(err, "", 4);
        return;
      }
      const list = Array.isArray(addresses) ? addresses : [addresses];
      if (
        list.length === 0 ||
        list.some((entry) => isForbiddenTargetIp(entry.address, allowLoopbackFixture))
      ) {
        callback(
          new EndpointDeniedError(`Resolved address for ${hostname} is forbidden by SSRF policy`),
          "",
          4,
        );
        return;
      }
      if (options.all) {
        (callback as (e: Error | null, a: dns.LookupAddress[]) => void)(null, list);
        return;
      }
      callback(null, list[0].address, list[0].family);
    });
  };
}

export class EndpointPolicy {
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly localFixtureOrigins: ReadonlySet<string>;
  private readonly enforceAllowlist: boolean;

  constructor(options: {
    allowedOrigins: ReadonlySet<string>;
    localFixtureOrigins: ReadonlySet<string>;
    enforceAllowlist?: boolean;
  }) {
    this.allowedOrigins = options.allowedOrigins;
    this.localFixtureOrigins = options.localFixtureOrigins;
    this.enforceAllowlist = options.enforceAllowlist ?? true;
  }

  validateUrl(endpoint: string): { url: URL; isLocalFixture: boolean } {
    if (
      !endpoint ||
      endpoint.length > 2048 ||
      Array.from(endpoint).some((ch) => ch.charCodeAt(0) < 33)
    ) {
      throw new EndpointDeniedError("Endpoint contains invalid characters or exceeds length limit");
    }
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new EndpointDeniedError("Invalid URL syntax");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new EndpointDeniedError(
        "Only https:// or approved local http:// endpoints are allowed",
      );
    }
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.host.includes("%") ||
      !url.pathname.startsWith("/") ||
      url.pathname.includes("..")
    ) {
      throw new EndpointDeniedError("Credentials, query, fragment or path traversal are forbidden");
    }

    const rawHost = url.hostname.replace(/^\[|\]$/g, "");
    const origin = url.origin;
    const isLocalFixture = this.localFixtureOrigins.has(origin);

    if (net.isIP(rawHost) && isForbiddenTargetIp(rawHost, isLocalFixture)) {
      throw new EndpointDeniedError(`Target IP ${rawHost} is blocked by SSRF protection`);
    }
    if (url.protocol !== "https:" && !isLocalFixture) {
      throw new EndpointDeniedError("Remote MCP endpoints must use HTTPS");
    }
    if (
      this.enforceAllowlist &&
      this.allowedOrigins.size > 0 &&
      !isLocalFixture &&
      !this.allowedOrigins.has(origin)
    ) {
      throw new EndpointDeniedError(`Origin ${origin} is not in MCP_GATEWAY_ALLOWED_ORIGINS`);
    }
    if (this.enforceAllowlist && this.allowedOrigins.size === 0 && !isLocalFixture) {
      throw new EndpointDeniedError(`Origin ${origin} is not in allowed origins whitelist`);
    }
    return { url, isLocalFixture };
  }

  async postJsonRpc(
    endpoint: string,
    body: Record<string, unknown>,
    headers: Record<string, string>,
    timeoutMs = 15000,
  ): Promise<{ status: number; json: Record<string, unknown>; headers: http.IncomingHttpHeaders }> {
    const { url, isLocalFixture } = this.validateUrl(endpoint);
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const isHttps = url.protocol === "https:";
    const lookup = createPinnedLookup(isLocalFixture);
    const agent = isHttps
      ? new https.Agent({ lookup, keepAlive: false, servername: url.hostname })
      : new http.Agent({ lookup, keepAlive: false });
    const transport = isHttps ? https : http;

    return new Promise((resolve, reject) => {
      const req = transport.request(
        url,
        {
          method: "POST",
          agent,
          timeout: timeoutMs,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            "Mcp-Protocol-Version": "2025-06-18",
            ...headers,
            "Content-Length": String(payload.byteLength),
          },
        },
        (res) => {
          const status = res.statusCode ?? 500;
          if (status >= 300 && status < 400) {
            res.resume();
            reject(new EndpointDeniedError("Upstream HTTP redirects are forbidden"));
            return;
          }
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on("data", (chunk: Buffer) => {
            totalBytes += chunk.byteLength;
            if (totalBytes > 1024 * 1024) {
              req.destroy(new Error("mcp_response_limit"));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const rawText = Buffer.concat(chunks).toString("utf8");
            const contentType = String(res.headers["content-type"] ?? "");
            try {
              if (contentType.includes("text/event-stream")) {
                const dataLines = rawText
                  .split(/\r?\n/)
                  .filter((line) => line.startsWith("data:"))
                  .map((line) => line.slice(5).trim())
                  .filter(Boolean);
                const lastPayload = dataLines.at(-1);
                if (!lastPayload) {
                  reject(new Error("Empty SSE stream from upstream MCP server"));
                  return;
                }
                resolve({
                  status,
                  json: JSON.parse(lastPayload) as Record<string, unknown>,
                  headers: res.headers,
                });
                return;
              }
              resolve({
                status,
                json: rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {},
                headers: res.headers,
              });
            } catch (err) {
              reject(err);
            }
          });
        },
      );
      req.on("timeout", () => {
        req.destroy(new Error("upstream_timeout"));
      });
      req.on("error", (err) => {
        reject(err);
      });
      req.write(payload);
      req.end();
    });
  }
}
