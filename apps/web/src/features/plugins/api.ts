import type { DocumentSession } from "@/client/request-scope";
import type { components } from "@/generated/api";

export type S = components["schemas"];
export type PluginMarketplaceItemView = S["PluginMarketplaceItemView"];
export type PluginMarketplaceResponse = S["PluginMarketplaceResponse"];
export type PluginCatalogItemView = S["PluginCatalogItemView"];
export type PluginCatalogListResponse = S["PluginCatalogListResponse"];
export type PluginCatalogCreate = S["PluginCatalogCreate"];
export type PluginCatalogUpdate = S["PluginCatalogUpdate"];
export type PluginCheckResult = S["PluginCheckResult"];
export type PluginDiscoveredToolSummary = S["PluginDiscoveredToolSummary"];
export type PluginConnectionView = S["PluginConnectionView"];
export type PluginConnectionToolView = S["PluginConnectionToolView"];
export type PluginConnectionListResponse = S["PluginConnectionListResponse"];
export type PluginConnectionSaveInput = S["PluginConnectionSaveInput"];
export type PluginConnectionPatchInput = S["PluginConnectionPatchInput"];
export type PluginConnectionProbeInput = S["PluginConnectionProbeInput"];
export type PluginConnectionProbeResponse = S["PluginConnectionProbeResponse"];
export type PluginToolSearchStatsView = S["PluginToolSearchStatsView"];
export type PluginLoadingMode = PluginConnectionView["loadingMode"];
export type PluginAuthType = PluginConnectionView["authType"];
export type PluginVisibility = PluginCatalogItemView["visibility"];

export type PluginScope = { tenantId: string; workspaceId: string };

export function createPluginsApi(session: DocumentSession, scope: PluginScope) {
  const qs = new URLSearchParams(scope).toString();
  const path = (suffix: string) => `plugins/${suffix}?${qs}`;
  const opts = { retainOnNotFound: true, retainOnForbidden: true };

  return {
    listMarketplace(signal?: AbortSignal) {
      return session.request<PluginMarketplaceResponse>(path("marketplace"), "GET", undefined, {
        ...opts,
        signal,
      });
    },
    listConnections(signal?: AbortSignal) {
      return session.request<PluginConnectionListResponse>(path("connections"), "GET", undefined, {
        ...opts,
        signal,
      });
    },
    probeConnection(input: Partial<PluginConnectionProbeInput>) {
      return session.request<PluginConnectionProbeResponse>(
        path("connections/probe"),
        "POST",
        input,
        {
          ...opts,
          timeoutMs: 15_000,
        },
      );
    },
    saveConnection(
      input: Omit<PluginConnectionSaveInput, "catalogItemId" | "token"> & {
        catalogItemId?: string | null;
        token?: string | null;
      },
    ) {
      return session.request<PluginConnectionView>(path("connections"), "POST", input, {
        ...opts,
        timeoutMs: 15_000,
      });
    },
    patchConnection(
      id: string,
      input: { revision: number } & Partial<Omit<PluginConnectionPatchInput, "revision">>,
    ) {
      return session.request<PluginConnectionView>(path(`connections/${id}`), "PATCH", input, {
        ...opts,
        timeoutMs: 15_000,
      });
    },
    deleteConnection(id: string, revision: number) {
      return session.request<void>(path(`connections/${id}`), "DELETE", { revision }, opts);
    },
    listCatalog(signal?: AbortSignal) {
      return session.request<PluginCatalogListResponse>(path("catalog"), "GET", undefined, {
        ...opts,
        signal,
      });
    },
    createCatalogDraft(
      input: Omit<PluginCatalogCreate, "fromConnectionId"> & { fromConnectionId?: string | null },
    ) {
      return session.request<PluginCatalogItemView>(path("catalog"), "POST", input, opts);
    },
    updateCatalogDraft(id: string, input: PluginCatalogUpdate) {
      return session.request<PluginCatalogItemView>(path(`catalog/${id}`), "PATCH", input, opts);
    },
    checkCatalogDraft(id: string, token?: string) {
      return session.request<PluginCatalogItemView>(
        path(`catalog/${id}/check`),
        "POST",
        token ? { token } : {},
        { ...opts, timeoutMs: 15_000 },
      );
    },
    submitCatalogDraft(id: string, revision: number) {
      return session.request<PluginCatalogItemView>(
        path(`catalog/${id}/submit`),
        "POST",
        { revision },
        opts,
      );
    },
    reviewCatalogItem(
      id: string,
      input: { revision: number; decision: "approve" | "reject" | "restore"; comment?: string },
    ) {
      return session.request<PluginCatalogItemView>(
        path(`catalog/${id}/review`),
        "POST",
        input,
        opts,
      );
    },
    disableCatalogItem(id: string, input: { revision: number; reason: string }) {
      return session.request<PluginCatalogItemView>(
        path(`catalog/${id}/disable`),
        "POST",
        input,
        opts,
      );
    },
  };
}

export type PluginsApi = ReturnType<typeof createPluginsApi>;

export type SimulatedSearchHit = {
  runtimeName: string;
  toolName: string;
  serverName: string;
  description: string;
  score: number;
};

export type SimulatedSearchResult = {
  mode: "bm25" | "select";
  elapsedMs: number;
  deferredUniverseCount: number;
  hits: SimulatedSearchHit[];
  availableServers: string[];
};

function tokenizeText(text: string): string[] {
  const expanded = text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-./:]+/g, " ")
    .toLowerCase();
  const tokens: string[] = [];
  const asciiMatches = expanded.match(/[a-z0-9]{2,}/g);
  if (asciiMatches) tokens.push(...asciiMatches);
  const cjkRuns = expanded.match(/[\u4e00-\u9fff]+/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length === 1) tokens.push(run);
      else {
        for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

export function simulateLocalToolSearch(
  connections: readonly PluginConnectionView[],
  rawQuery: string,
  maxResults = 5,
): SimulatedSearchResult {
  const t0 = performance.now();
  const activeConns = connections.filter(
    (c) => c.enabled && !c.catalogDisabled && c.checkStatus !== "failed",
  );
  const totalAutoTools = activeConns
    .filter((c) => c.loadingMode === "auto")
    .reduce((sum, c) => sum + (c.tools ?? []).filter((t) => t.enabled).length, 0);
  const autoDefers = totalAutoTools > 6;

  const pool = activeConns.flatMap((c) => {
    const isDeferred = c.loadingMode === "deferred" || (c.loadingMode === "auto" && autoDefers);
    if (!isDeferred) return [];
    const prefix = c.id.replaceAll("-", "").slice(0, 8);
    return (c.tools ?? [])
      .filter((t) => t.enabled)
      .map((t) => ({
        runtimeName: `mcp_${prefix}_${t.name}`,
        toolName: t.name,
        serverName: c.name,
        description: t.description,
      }));
  });

  const availableServers = [...new Set(pool.map((p) => p.serverName))];
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return {
      mode: "bm25",
      elapsedMs: Math.max(0.1, Number((performance.now() - t0).toFixed(2))),
      deferredUniverseCount: pool.length,
      hits: [],
      availableServers,
    };
  }

  if (trimmed.toLowerCase().startsWith("select:")) {
    const targets = trimmed
      .slice(7)
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const hits = pool
      .filter((item) =>
        targets.some(
          (target) =>
            item.toolName.toLowerCase() === target ||
            item.runtimeName.toLowerCase() === target ||
            `${item.serverName}/${item.toolName}`.toLowerCase() === target,
        ),
      )
      .slice(0, maxResults)
      .map((item) => ({ ...item, score: 10 }));
    return {
      mode: "select",
      elapsedMs: Math.max(0.1, Number((performance.now() - t0).toFixed(2))),
      deferredUniverseCount: pool.length,
      hits,
      availableServers,
    };
  }

  const queryTokens = tokenizeText(trimmed);
  const docs = pool.map((item) => {
    const nameTokens = tokenizeText(`${item.toolName} ${item.serverName}`);
    const descTokens = tokenizeText(item.description);
    return { item, tokens: [...nameTokens, ...nameTokens, ...descTokens] };
  });
  const avgDl = docs.reduce((s, d) => s + d.tokens.length, 0) / Math.max(1, docs.length);
  const df = new Map<string, number>();
  for (const q of new Set(queryTokens)) {
    df.set(q, docs.filter((d) => d.tokens.includes(q)).length);
  }
  const scored: SimulatedSearchHit[] = [];
  for (const doc of docs) {
    let score = 0;
    for (const q of queryTokens) {
      const tf = doc.tokens.filter((t) => t === q).length;
      if (!tf) continue;
      const docFreq = df.get(q) ?? 0;
      const idf = Math.log(1 + (docs.length - docFreq + 0.5) / (docFreq + 0.5));
      const denom = tf + 1.2 * (1 - 0.75 + (0.75 * doc.tokens.length) / Math.max(1, avgDl));
      score += idf * ((tf * 2.2) / denom);
    }
    if (score > 0) {
      scored.push({ ...doc.item, score: Number(score.toFixed(3)) });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.toolName.localeCompare(b.toolName));
  return {
    mode: "bm25",
    elapsedMs: Math.max(0.1, Number((performance.now() - t0).toFixed(2))),
    deferredUniverseCount: pool.length,
    hits: scored.slice(0, maxResults),
    availableServers,
  };
}

export function slugifyPluginName(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (/^[a-z][a-z0-9_]{2,39}$/.test(ascii)) return ascii;
  const padded = `mcp_${ascii || "custom_plugin"}`.slice(0, 40).replace(/_+$/, "");
  return padded.length >= 3 ? padded : "mcp_plugin";
}
