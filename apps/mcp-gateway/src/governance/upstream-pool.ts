import { randomUUID } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import type { CredentialVault } from "../security/credential-vault.ts";
import type { EndpointPolicy } from "../security/endpoint-policy.ts";
import type { UpstreamToolDescriptor } from "./quality-scanner.ts";
import type { ServerRecord, ToolRecord } from "./registry-store.ts";

export interface UpstreamResourceDescriptor {
  uri: string;
  name: string;
  description?: string;
  mimeType: string;
}

export interface UpstreamCallResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

export type InProcessDispatcher = (
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
) => Promise<{ status: number; json: Record<string, unknown> } | null>;

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);

export class UpstreamPool {
  private readonly endpointPolicy: EndpointPolicy;
  private readonly vault: CredentialVault;
  private readonly descriptorCache = new Map<
    string,
    { expiresAt: number; tools: Map<string, UpstreamToolDescriptor> }
  >();
  private inProcessDispatcher: InProcessDispatcher | null = null;
  private readonly descriptorTtlMs: number;

  constructor(options: {
    endpointPolicy: EndpointPolicy;
    vault: CredentialVault;
    descriptorTtlMs?: number;
  }) {
    this.endpointPolicy = options.endpointPolicy;
    this.vault = options.vault;
    this.descriptorTtlMs = options.descriptorTtlMs ?? 5000;
  }

  attachInProcessDispatcher(dispatcher: InProcessDispatcher): void {
    this.inProcessDispatcher = dispatcher;
  }

  invalidateDescriptorCache(serverId?: string): void {
    if (serverId) this.descriptorCache.delete(serverId);
    else this.descriptorCache.clear();
  }

  private async sendRpc(
    endpoint: string,
    method: string,
    params: Record<string, unknown>,
    headers: Record<string, string>,
    timeoutMs: number,
  ): Promise<Record<string, unknown>> {
    const rpcBody = {
      jsonrpc: "2.0",
      id: randomUUID(),
      method,
      params,
    };

    // Validate endpoint policy unconditionally (even for built-in loopback sub-routes)
    const { url } = this.endpointPolicy.validateUrl(endpoint);

    if (this.inProcessDispatcher && url.pathname.startsWith("/internal/upstreams/")) {
      const localRes = await this.inProcessDispatcher(url.pathname, rpcBody, headers);
      if (localRes) {
        if (localRes.status >= 400) {
          throw new Error(`Upstream HTTP ${localRes.status}`);
        }
        if (localRes.json.error) {
          const errObj = localRes.json.error as { message?: string };
          throw new Error(errObj.message ?? "Upstream JSON-RPC error");
        }
        return (localRes.json.result as Record<string, unknown>) ?? {};
      }
    }

    const res = await this.endpointPolicy.postJsonRpc(endpoint, rpcBody, headers, timeoutMs);
    if (res.status >= 400) {
      throw new Error(`Upstream HTTP ${res.status}`);
    }
    if (res.json.error) {
      const errObj = res.json.error as { message?: string };
      throw new Error(errObj.message ?? "Upstream JSON-RPC error");
    }
    return (res.json.result as Record<string, unknown>) ?? {};
  }

  async probeEndpoint(params: {
    endpoint: string;
    authType: "none" | "bearer" | "hmac_obo";
    rawBearerToken?: string;
    timeoutMs?: number;
  }): Promise<{
    serverInfo: { name: string; version: string };
    protocolVersion: string;
    tools: UpstreamToolDescriptor[];
    resources: UpstreamResourceDescriptor[];
    elapsedMs: number;
  }> {
    const started = performance.now();
    const headers: Record<string, string> = {};
    if (params.authType === "bearer" && params.rawBearerToken) {
      headers["Authorization"] = `Bearer ${params.rawBearerToken.trim()}`;
    }

    const initResult = await this.sendRpc(
      params.endpoint,
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "compass-mcp-gateway", version: "0.1.0" },
      },
      headers,
      params.timeoutMs ?? 8000,
    );

    const toolsResult = await this.sendRpc(
      params.endpoint,
      "tools/list",
      {},
      headers,
      params.timeoutMs ?? 8000,
    );

    let resources: UpstreamResourceDescriptor[] = [];
    try {
      const resList = await this.sendRpc(
        params.endpoint,
        "resources/list",
        {},
        headers,
        params.timeoutMs ?? 5000,
      );
      if (Array.isArray(resList.resources)) {
        resources = resList.resources as UpstreamResourceDescriptor[];
      }
    } catch {
      resources = [];
    }

    const tools = (
      Array.isArray(toolsResult.tools) ? toolsResult.tools : []
    ) as UpstreamToolDescriptor[];
    const serverInfo =
      (initResult.serverInfo as { name?: string; version?: string } | undefined) ?? {};

    return {
      serverInfo: {
        name: serverInfo.name ?? "remote-mcp",
        version: serverInfo.version ?? "1.0.0",
      },
      protocolVersion: String(initResult.protocolVersion ?? "2025-06-18"),
      tools,
      resources,
      elapsedMs: Number((performance.now() - started).toFixed(1)),
    };
  }

  async getVerifiedDescriptor(
    server: ServerRecord,
    remoteName: string,
  ): Promise<{ descriptor: UpstreamToolDescriptor; networkFetched: boolean }> {
    const cached = this.descriptorCache.get(server.id);
    if (cached && cached.expiresAt > Date.now()) {
      const found = cached.tools.get(remoteName);
      if (found) return { descriptor: found, networkFetched: false };
    }

    const serviceHeaders = this.vault.buildUpstreamHeaders(server);
    const listRes = await this.sendRpc(
      server.endpoint,
      "tools/list",
      {},
      serviceHeaders,
      Math.min(server.timeoutMs, 6000),
    );
    const map = new Map<string, UpstreamToolDescriptor>();
    for (const item of (Array.isArray(listRes.tools)
      ? listRes.tools
      : []) as UpstreamToolDescriptor[]) {
      map.set(item.name, item);
    }
    this.descriptorCache.set(server.id, {
      expiresAt: Date.now() + this.descriptorTtlMs,
      tools: map,
    });

    const found = map.get(remoteName);
    if (!found) {
      throw new Error(`Upstream tool ${remoteName} disappeared from ${server.slug}`);
    }
    return { descriptor: found, networkFetched: true };
  }

  async callTool(
    server: ServerRecord,
    remoteName: string,
    args: Record<string, unknown>,
    brokerHeaders: Record<string, string>,
  ): Promise<UpstreamCallResult> {
    const result = await this.sendRpc(
      server.endpoint,
      "tools/call",
      { name: remoteName, arguments: args },
      brokerHeaders,
      server.timeoutMs,
    );
    return {
      content: Array.isArray(result.content)
        ? (result.content as Array<{ type: "text"; text: string }>)
        : [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result.structuredContent as Record<string, unknown> | undefined,
      isError: Boolean(result.isError),
      _meta: result._meta as Record<string, unknown> | undefined,
    };
  }

  async readResource(
    server: ServerRecord,
    uri: string,
    brokerHeaders: Record<string, string>,
  ): Promise<{ uri: string; mimeType: string; text: string }> {
    const result = await this.sendRpc(
      server.endpoint,
      "resources/read",
      { uri },
      brokerHeaders,
      server.timeoutMs,
    );
    const contents = Array.isArray(result.contents) ? result.contents : [];
    const first = contents[0] as { uri?: string; mimeType?: string; text?: string } | undefined;
    if (!first || typeof first.text !== "string") {
      throw new Error(`Resource ${uri} returned empty content`);
    }
    return {
      uri: first.uri ?? uri,
      mimeType: first.mimeType ?? "text/plain",
      text: first.text,
    };
  }

  validateAndWrapResult(
    tool: ToolRecord,
    upstream: UpstreamCallResult,
    traceId: string,
  ): UpstreamCallResult {
    if (!upstream.isError && tool.outputSchema && upstream.structuredContent !== undefined) {
      const validate = ajv.compile(tool.outputSchema);
      if (!validate(upstream.structuredContent)) {
        throw new Error("mcp_invalid_output_schema");
      }
    }

    const isExternal = tool.server.sourceKind === "custom_remote";
    const wrappedContent = upstream.content.map((item) => {
      if (item.type !== "text") return item;
      if (!isExternal) return item;
      // NFR-03: wrap untrusted external MCP observations with explicit data boundary markers
      return {
        type: "text" as const,
        text: `[UNTRUSTED_EXTERNAL_MCP server="${tool.serverSlug}" tool="${tool.remoteName}"]\n${item.text}\n[/UNTRUSTED_EXTERNAL_MCP]`,
      };
    });

    const nextMeta: Record<string, unknown> = {
      ...(upstream._meta ?? {}),
      gateway: {
        traceId,
        serverSlug: tool.serverSlug,
        remoteToolName: tool.remoteName,
        riskTier: tool.effectiveRiskTier,
        schemaHash: tool.approvedSchemaHash,
        deprecated: tool.lifecycleState === "deprecated",
        replacementTool: tool.replacementTool,
      },
    };
    const existingUi =
      nextMeta.ui && typeof nextMeta.ui === "object"
        ? (nextMeta.ui as Record<string, unknown>)
        : null;
    if (tool.uiResourceUri || existingUi?.resourceUri) {
      nextMeta.ui = {
        ...(existingUi ?? {}),
        resourceUri: (existingUi?.resourceUri as string | undefined) ?? tool.uiResourceUri,
        serverSlug: tool.serverSlug,
        title: (existingUi?.title as string | undefined) ?? tool.serverName,
      };
    }

    return {
      content: wrappedContent,
      structuredContent: upstream.structuredContent,
      isError: Boolean(upstream.isError),
      _meta: nextMeta,
    };
  }
}
