"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, CircleAlert, RefreshCw, ShieldCheck, Terminal } from "lucide-react";
import type { components } from "@/generated/api";
import type { AnalysisRunScope } from "@/client/analysis-run";
import { useDocumentSession } from "./shell/session-boundary";
import { UiCodeBlock } from "./ui/code-block";

export type McpAppRefDto = components["schemas"]["McpAppRef"];

type BridgeLogItem = {
  id: string;
  direction: "app->host" | "host->app";
  method: string;
  status: "ok" | "denied";
  summary: string;
  at: string;
};

export function McpAppHostCard({
  mcpApp,
  scope,
}: {
  mcpApp: McpAppRefDto;
  scope: AnalysisRunScope;
}) {
  const api = useDocumentSession();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [bundleHtml, setBundleHtml] = useState<string | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [frameHeight, setFrameHeight] = useState(390);
  const [syncFeedback, setSyncFeedback] = useState("");
  const [showLogs, setShowLogs] = useState(false);
  const [bridgeLogs, setBridgeLogs] = useState<BridgeLogItem[]>([]);

  const appendLog = useCallback((entry: Omit<BridgeLogItem, "id" | "at">) => {
    const stamp = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    setBridgeLogs((prev) => [
      ...prev.slice(-19),
      {
        ...entry,
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        at: stamp,
      },
    ]);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const qs = new URLSearchParams({
      tenantId: scope.tenantId,
      workspaceId: scope.workspaceId,
      uri: mcpApp.resourceUri,
      serverSlug: mcpApp.serverSlug,
    });
    api
      .request<{ uri: string; mimeType: string; html: string; traceId: string | null }>(
        `mcp-gateway/resources?${qs}`,
        "GET",
        undefined,
        { signal: controller.signal },
      )
      .then((res) => {
        if (controller.signal.aborted) return;
        setBundleHtml(res.html);
        setLoadError("");
        setLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : "MCP App 视图资源加载失败。");
        setLoading(false);
      });
    return () => controller.abort();
  }, [api, mcpApp.resourceUri, mcpApp.serverSlug, scope.tenantId, scope.workspaceId, reloadNonce]);

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      const targetWin = iframeRef.current?.contentWindow;
      if (!targetWin || event.source !== targetWin) return;
      const msg = event.data as
        | {
            jsonrpc?: unknown;
            id?: string | number;
            method?: unknown;
            params?: Record<string, unknown>;
          }
        | null
        | undefined;
      if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return;

      const rpcId = msg.id;
      const method = msg.method;
      const params = msg.params ?? {};

      const reply = (result: unknown) => {
        if (rpcId === undefined || rpcId === null) return;
        targetWin.postMessage({ jsonrpc: "2.0", id: rpcId, result }, "*");
      };

      const replyError = (code: number, message: string) => {
        if (rpcId === undefined || rpcId === null) return;
        targetWin.postMessage({ jsonrpc: "2.0", id: rpcId, error: { code, message } }, "*");
      };

      if (method === "ui/resize") {
        const rawHeight = Number(params.height);
        if (Number.isFinite(rawHeight)) {
          setFrameHeight(Math.min(680, Math.max(260, Math.round(rawHeight))));
        }
        return;
      }

      if (method === "ui/initialize") {
        appendLog({
          direction: "app->host",
          method: "ui/initialize",
          status: "ok",
          summary: `挂载 ${mcpApp.resourceUri}`,
        });
        reply({
          locale: "zh-CN",
          theme: "light",
          traceId: mcpApp.traceId ?? null,
          initialArgs: mcpApp.initialArgs ?? {},
          capabilities: ["tools/call", "ui/resize", "ui/syncContext"],
        });
        return;
      }

      if (method === "ui/syncContext") {
        const summary =
          typeof params.summary === "string" ? params.summary.trim().slice(0, 600) : "";
        if (summary) {
          window.dispatchEvent(
            new CustomEvent("compass:mcp-app-sync", {
              detail: { summary, serverSlug: mcpApp.serverSlug, resourceUri: mcpApp.resourceUri },
            }),
          );
          setSyncFeedback("已将当前探索结论填入对话输入框。");
          appendLog({
            direction: "app->host",
            method: "ui/syncContext",
            status: "ok",
            summary: summary.slice(0, 80),
          });
          reply({ ok: true });
        } else {
          replyError(-32602, "缺少可同步的结论摘要");
        }
        return;
      }

      if (method === "tools/call") {
        const toolName = typeof params.name === "string" ? params.name : "";
        const toolArgs =
          params.arguments && typeof params.arguments === "object"
            ? (params.arguments as Record<string, unknown>)
            : {};
        appendLog({
          direction: "app->host",
          method: `tools/call (${toolName})`,
          status: "ok",
          summary: JSON.stringify(toolArgs).slice(0, 120),
        });
        void api
          .request<{
            isError: boolean;
            structuredContent: Record<string, unknown> | null;
            message: string;
          }>("mcp-gateway/app-bridge", "POST", {
            tenantId: scope.tenantId,
            workspaceId: scope.workspaceId,
            serverSlug: mcpApp.serverSlug,
            toolName,
            arguments: toolArgs,
          })
          .then((bridgeRes) => {
            appendLog({
              direction: "host->app",
              method: `tools/call (${toolName})`,
              status: bridgeRes.isError ? "denied" : "ok",
              summary: bridgeRes.isError ? bridgeRes.message.slice(0, 120) : "返回受治理结构化结果",
            });
            reply({
              isError: bridgeRes.isError,
              content: [{ type: "text", text: bridgeRes.message }],
              structuredContent: bridgeRes.structuredContent,
            });
          })
          .catch((err) => {
            const errMsg = err instanceof Error ? err.message : "Host Bridge 请求失败";
            appendLog({
              direction: "host->app",
              method: `tools/call (${toolName})`,
              status: "denied",
              summary: errMsg,
            });
            reply({
              isError: true,
              content: [
                { type: "text", text: `网关治理策略已拦截本次工具调用（原因：${errMsg}）。` },
              ],
            });
          });
        return;
      }

      replyError(-32601, `不支持的 Host Bridge 方法: ${method}`);
    }

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [api, appendLog, mcpApp, scope.tenantId, scope.workspaceId]);

  function requestSyncToComposer() {
    setSyncFeedback("");
    const targetWin = iframeRef.current?.contentWindow;
    if (!targetWin) return;
    targetWin.postMessage({ jsonrpc: "2.0", method: "host/requestSyncSummary", params: {} }, "*");
  }

  return (
    <section
      className="mcp-app-host-card"
      data-mcp-app-uri={mcpApp.resourceUri}
      aria-label={`MCP App 交互视图：${mcpApp.title}`}
    >
      <header className="mcp-app-host-head">
        <div className="mcp-app-host-meta">
          <span className="mcp-app-badge">
            <ShieldCheck size={14} aria-hidden="true" />
            MCP App 沙箱
          </span>
          <strong>{mcpApp.title}</strong>
          <code className="mono muted">{mcpApp.resourceUri}</code>
        </div>
        <div className="mcp-app-host-actions">
          <button
            type="button"
            className="secondary"
            onClick={() => setShowLogs((prev) => !prev)}
            aria-expanded={showLogs}
          >
            <Terminal size={14} aria-hidden="true" />
            协议日志 ({bridgeLogs.length})
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setLoading(true);
              setLoadError("");
              setReloadNonce((n) => n + 1);
            }}
            disabled={loading}
          >
            <RefreshCw size={14} aria-hidden="true" />
            重载视图
          </button>
          <button
            type="button"
            onClick={requestSyncToComposer}
            disabled={loading || Boolean(loadError)}
          >
            <ArrowUpRight size={14} aria-hidden="true" />
            同步到对话
          </button>
        </div>
      </header>

      {syncFeedback && (
        <p role="status" className="mcp-app-sync-status">
          {syncFeedback}
        </p>
      )}

      {loading ? (
        <div className="mcp-app-fallback" role="status">
          正在通过企业 MCP 网关加载受控沙箱视图…
        </div>
      ) : loadError || !bundleHtml ? (
        <div className="mcp-app-fallback mcp-app-fallback-error" role="alert">
          <p>
            <CircleAlert size={16} aria-hidden="true" />
            <span>
              MCP App 交互视图暂不可用（{loadError || "资源为空"}
              ）。文字分析结论不受影响，可点击重试加载。
            </span>
          </p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setLoading(true);
              setLoadError("");
              setReloadNonce((n) => n + 1);
            }}
          >
            重试加载视图
          </button>
        </div>
      ) : (
        <iframe
          ref={iframeRef}
          className="mcp-app-iframe"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={bundleHtml}
          title={`${mcpApp.title} (${mcpApp.resourceUri})`}
          style={{ height: `${frameHeight}px` }}
        />
      )}

      {showLogs && (
        <div className="mcp-app-log-drawer">
          <UiCodeBlock
            title="Host Bridge JSON-RPC 2.0 审计轨迹"
            language="json"
            code={
              bridgeLogs.length
                ? JSON.stringify(bridgeLogs, null, 2)
                : "// 尚未产生 postMessage 桥接调用"
            }
          />
        </div>
      )}
    </section>
  );
}
