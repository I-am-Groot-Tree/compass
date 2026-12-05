import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const SENSITIVE_KEY_RE =
  /(?:token|secret|password|passwd|authorization|api[_-]?key|credential|cookie|private[_-]?key)/i;
const SENSITIVE_VALUE_RE = /^(?:Bearer\s+\S+|cgw_(?:live|obo)_\S+|sk-[A-Za-z0-9_-]{12,})/i;

export interface SubjectAssertionPayload {
  iss: "compass-mcp-gateway";
  aud: string;
  tenantId: string;
  workspaceId: string;
  userId: string;
  actorLabel: string;
  roles: readonly string[];
  traceId: string;
  idempotencyKey?: string;
  iat: number;
  exp: number;
}

export interface ManagedUpstreamAuthTarget {
  id: string;
  slug: string;
  sourceKind: "builtin_data" | "custom_remote";
  authType: "none" | "bearer" | "hmac_obo";
  credentialCiphertext: string | null;
}

function deriveAesKey(rawKey: string): Buffer {
  if (!rawKey) throw new Error("MCP_GATEWAY_ENCRYPTION_KEY is required for credential vault");
  if (/^[0-9a-fA-F]{64}$/.test(rawKey)) {
    return Buffer.from(rawKey, "hex");
  }
  return createHash("sha256").update(rawKey, "utf8").digest();
}

export function deriveUpstreamAssertionKey(serviceSecret: string, serverId: string): Buffer {
  if (!serviceSecret) throw new Error("MCP_GATEWAY_SERVICE_SECRET is required");
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(serviceSecret, "utf8"),
      Buffer.from(serverId, "utf8"),
      Buffer.from("compass-upstream-assertion", "utf8"),
      32,
    ),
  );
}

export class CredentialVault {
  private readonly encryptionKeyHex: string;
  private readonly serviceSecret: string;

  constructor(encryptionKeyHex: string, serviceSecret: string) {
    this.encryptionKeyHex = encryptionKeyHex;
    this.serviceSecret = serviceSecret;
  }

  sealSecret(plaintext: string): { ciphertext: string; hint: string } {
    const clean = plaintext.trim();
    if (!clean) throw new Error("Empty credential cannot be sealed");
    const key = deriveAesKey(this.encryptionKeyHex);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    const prefix = clean.slice(0, Math.min(4, clean.length));
    return {
      ciphertext: `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`,
      hint: `${prefix}••••••••`,
    };
  }

  openSecret(ciphertext: string): string {
    const parts = ciphertext.split(":");
    if (parts.length !== 4 || parts[0] !== "v1") {
      throw new Error("Unsupported credential ciphertext format");
    }
    const key = deriveAesKey(this.encryptionKeyHex);
    const iv = Buffer.from(parts[1], "hex");
    const tag = Buffer.from(parts[2], "hex");
    const data = Buffer.from(parts[3], "hex");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }

  redactSensitive(value: unknown, depth = 0): unknown {
    if (depth > 8) return "[truncated_depth]";
    if (typeof value === "string") {
      if (SENSITIVE_VALUE_RE.test(value.trim())) return "[REDACTED]";
      return value.length > 4096 ? `${value.slice(0, 4096)}…[truncated]` : value;
    }
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      return value.slice(0, 100).map((item) => this.redactSensitive(item, depth + 1));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = this.redactSensitive(v, depth + 1);
      }
    }
    return out;
  }

  buildUpstreamHeaders(
    server: ManagedUpstreamAuthTarget,
    options?: {
      subject?: {
        tenantId: string;
        workspaceId: string;
        userId: string;
        actorLabel: string;
        roles: readonly string[];
        traceId: string;
      };
      idempotencyKey?: string;
    },
  ): Record<string, string> {
    // Anti-Token-Passthrough (BR-01): never forward caller Authorization; construct fresh headers.
    const headers: Record<string, string> = {};
    if (options?.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }
    if (server.authType === "bearer" && server.credentialCiphertext) {
      const secret = this.openSecret(server.credentialCiphertext);
      headers["Authorization"] = `Bearer ${secret}`;
    }
    if (
      options?.subject &&
      (server.sourceKind === "builtin_data" || server.authType === "hmac_obo")
    ) {
      const now = Math.floor(Date.now() / 1000);
      const assertionPayload: SubjectAssertionPayload = {
        iss: "compass-mcp-gateway",
        aud: server.slug,
        tenantId: options.subject.tenantId,
        workspaceId: options.subject.workspaceId,
        userId: options.subject.userId,
        actorLabel: options.subject.actorLabel,
        roles: options.subject.roles,
        traceId: options.subject.traceId,
        idempotencyKey: options.idempotencyKey,
        iat: now,
        exp: now + 120,
      };
      const subkey = deriveUpstreamAssertionKey(this.serviceSecret, server.id);
      const encoded = Buffer.from(JSON.stringify(assertionPayload), "utf8").toString("base64url");
      const sig = createHmac("sha256", subkey).update(encoded, "ascii").digest("hex");
      headers["X-MCP-Subject-Assertion"] = `${encoded}.${sig}`;
    }
    return headers;
  }
}

export function verifyUpstreamSubjectAssertion(
  rawHeader: string | undefined,
  serviceSecret: string,
  expectedServerId: string,
  expectedServerSlug: string,
): SubjectAssertionPayload {
  if (!rawHeader) throw new Error("Missing X-MCP-Subject-Assertion");
  const dot = rawHeader.indexOf(".");
  if (dot <= 0) throw new Error("Malformed X-MCP-Subject-Assertion");
  const encoded = rawHeader.slice(0, dot);
  const sigHex = rawHeader.slice(dot + 1);
  const subkey = deriveUpstreamAssertionKey(serviceSecret, expectedServerId);
  const expectedSig = createHmac("sha256", subkey).update(encoded, "ascii").digest();
  const actualSig = Buffer.from(sigHex, "hex");
  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    throw new Error("Invalid X-MCP-Subject-Assertion signature");
  }
  const parsed = JSON.parse(
    Buffer.from(encoded, "base64url").toString("utf8"),
  ) as SubjectAssertionPayload;
  const now = Math.floor(Date.now() / 1000);
  if (
    parsed.iss !== "compass-mcp-gateway" ||
    parsed.aud !== expectedServerSlug ||
    parsed.exp <= now ||
    parsed.iat > now + 30
  ) {
    throw new Error("Expired or audience-mismatched X-MCP-Subject-Assertion");
  }
  return parsed;
}
