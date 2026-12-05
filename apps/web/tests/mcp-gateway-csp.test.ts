import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { injectStrictMcpAppCsp } from "../src/server/http/mcp-gateway-handler";
import { ExecutionSequence } from "../src/contracts/execution-node";

describe("MCP Gateway BFF CSP & ExecutionNode mcpApp contract", () => {
  it("strips untrusted CSP tags and injects strict connect-src none CSP into head", () => {
    const raw =
      '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><title>Demo</title></head><body>ok</body></html>';
    const secured = injectStrictMcpAppCsp(raw);
    expect(secured).not.toContain("default-src *");
    expect(secured).toContain("default-src 'none'");
    expect(secured).toContain("connect-src 'none'");
    expect(secured).toContain("form-action 'none'");
  });

  it("accepts mcpApp on tool ExecutionNodes and rejects mcpApp on model nodes", () => {
    const seq = new ExecutionSequence();
    const stepId = "96500000-0000-4000-8000-000000000001";
    const toolId = "96500000-0000-4000-8000-000000000002";
    seq.accept(
      {
        id: stepId,
        revision: 1,
        kind: "model",
        status: "running",
        title: "分析请求",
        startedAtMs: 100,
        dependsOn: [],
        display: { policy: "summary", language: "text" },
      },
      { executionNodes: 64, executionDepth: 8 },
    );
    seq.accept(
      {
        id: toolId,
        parentId: stepId,
        revision: 1,
        kind: "tool",
        status: "completed",
        title: "explore_metric_drilldown",
        startedAtMs: 110,
        endedAtMs: 140,
        dependsOn: [],
        display: { policy: "summary", language: "text" },
        mcpApp: {
          resourceUri: "ui://data-explorer/metric-drilldown",
          serverSlug: "data-profiling-bi-mcp",
          title: "经营数据下钻分析服务",
          initialArgs: { region: "east" },
        },
      },
      { executionNodes: 64, executionDepth: 8 },
    );
    expect(() =>
      seq.accept(
        {
          id: "96500000-0000-4000-8000-000000000003",
          revision: 1,
          kind: "model",
          status: "running",
          title: "非法节点",
          startedAtMs: 200,
          dependsOn: [],
          display: { policy: "summary", language: "text" },
          mcpApp: {
            resourceUri: "ui://data-explorer/metric-drilldown",
            serverSlug: "data-profiling-bi-mcp",
            title: "非法",
            initialArgs: {},
          },
        },
        { executionNodes: 64, executionDepth: 8 },
      ),
    ).toThrow(/execution_node_order_or_shape/);
  });
});
