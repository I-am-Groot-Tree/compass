"use client";

import { Modal } from "@/components/ui/dialog";
import { UiButton } from "@/components/ui/button";
import { UiCodeBlock } from "@/components/ui/code-block";
import type { PluginCheckResult, PluginDiscoveredToolSummary } from "./api";

export type ToolSchemaTarget = {
  title: string;
  summary?: string;
  endpoint: string;
  authType: "none" | "bearer";
  tools: readonly (PluginDiscoveredToolSummary & { effect?: string; enabled?: boolean })[];
  lastCheck?: PluginCheckResult | null;
};

export function ToolSchemaDrawer({
  target,
  onClose,
}: {
  target: ToolSchemaTarget | null;
  onClose: () => void;
}) {
  if (!target) return null;
  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      placement="right"
      wide
      title={`${target.title} · 工具契约`}
      description={target.summary || "Streamable HTTP MCP 工具清单与输入 JSON Schema"}
      footer={
        <UiButton variant="secondary" onClick={onClose}>
          关闭
        </UiButton>
      }
    >
      <div className="plugins-drawer-stack">
        <div>
          <span className="ui-field-hint">Streamable HTTP Endpoint</span>
          <div className="plugins-endpoint-pill" style={{ marginTop: 4 }}>
            {target.endpoint}
          </div>
          <div className="plugins-conn-badges" style={{ marginTop: 8 }}>
            <span className="plugins-badge" data-tone="primary">
              {target.authType === "bearer" ? "个人 Bearer Token" : "免密访问"}
            </span>
            <span className="plugins-badge">{target.tools.length} 个工具</span>
          </div>
        </div>

        {target.lastCheck && (
          <div className="ui-notice" data-tone={target.lastCheck.passed ? "success" : "error"}>
            <div>
              <strong>
                {target.lastCheck.passed ? "自动化机审质检通过" : "自动化机审质检未通过"}
              </strong>{" "}
              <span>
                （耗时 {target.lastCheck.elapsedMs} ms
                {target.lastCheck.protocolVersion
                  ? ` · 协议 ${target.lastCheck.protocolVersion}`
                  : ""}
                ）
              </span>
              {(target.lastCheck.findings ?? []).length > 0 && (
                <ul className="plugins-findings" style={{ marginTop: 6 }}>
                  {(target.lastCheck.findings ?? []).map((f, idx) => (
                    <li key={`${f.code}-${idx}`}>
                      [{f.severity}] {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {target.tools.length === 0 ? (
          <p className="ui-notice">当前暂无已缓存的工具 Schema，个人接入探测后将自动补齐。</p>
        ) : (
          target.tools.map((tool) => (
            <div key={tool.name} className="ui-panel" style={{ padding: 14 }}>
              <div className="plugins-card-head">
                <strong className="plugins-mono" style={{ fontSize: "0.875rem" }}>
                  {tool.name}
                </strong>
                <div className="plugins-conn-badges">
                  {tool.effect === "external_write" ? (
                    <span className="plugins-badge" data-tone="warning">
                      外部写操作
                    </span>
                  ) : (
                    <span className="plugins-badge">只读查询</span>
                  )}
                  {tool.enabled === false && (
                    <span className="plugins-badge" data-tone="warning">
                      未启用
                    </span>
                  )}
                </div>
              </div>
              {tool.description && (
                <p className="ui-panel-description" style={{ marginBottom: 10 }}>
                  {tool.description}
                </p>
              )}
              <UiCodeBlock
                title={`${tool.name} inputSchema`}
                language="json"
                code={JSON.stringify(
                  tool.inputSchema ?? { type: "object", properties: {} },
                  null,
                  2,
                )}
              />
            </div>
          ))
        )}
      </div>
    </Modal>
  );
}
