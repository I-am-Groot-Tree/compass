import { randomUUID } from "node:crypto";
import type { GatewayConfig } from "../config.ts";
import {
  verifyUpstreamSubjectAssertion,
  type SubjectAssertionPayload,
} from "../security/credential-vault.ts";
import { buildDashboardViewerBundleHtml } from "./ui-bundles/dashboard-viewer.ts";

export const BUILTIN_DASHBOARD_SERVER_ID = "31000000-0000-4000-8000-000000000001";
export const BUILTIN_DASHBOARD_SLUG = "compass-dynamic-dashboard-mcp";
export const BUILTIN_DASHBOARD_SECRET = "managed_secret_dashboard_mcp_v1";

const YUANSHAN_TENANTS = new Set([
  "99500000-0000-4000-8000-000000000010",
  "00000000-0000-4000-8000-000000000001",
]);

interface CustomDashboardDraft {
  id: string;
  tenantId: string;
  workspaceId: string;
  title: string;
  category: string;
  kpis: Array<{ label: string; value: string; note: string; tone: "up" | "down" }>;
  channels: Array<{ name: string; metric: string }>;
  summaryText: string;
  refreshedAt: string;
}

const customBoards = new Map<string, CustomDashboardDraft>();

function presetBoardsForTenant(tenantId: string): CustomDashboardDraft[] {
  if (YUANSHAN_TENANTS.has(tenantId)) {
    return [
      {
        id: "east_overview",
        tenantId,
        workspaceId: "all",
        title: "华东经营总览",
        category: "overview",
        refreshedAt: "2026-12-03 08:00",
        kpis: [
          { label: "月累计 GMV", value: "¥1.42亿", note: "达成 104.2%", tone: "up" },
          { label: "综合毛利率", value: "28.4%", note: "目标 30.0% (-1.6 pp)", tone: "down" },
          { label: "客单价", value: "¥318", note: "环比 +4.1%", tone: "up" },
          { label: "异常预警", value: "2 项", note: "直播 / 护肤礼盒", tone: "down" },
        ],
        channels: [
          { name: "货架电商", metric: "¥6,120万 · 毛利 31.2%" },
          { name: "直播电商", metric: "¥4,880万 · 毛利 24.1%" },
          { name: "私域小程序", metric: "¥2,040万 · 毛利 34.8%" },
          { name: "门店 O2O", metric: "¥1,160万 · 毛利 29.0%" },
        ],
        summaryText:
          "远山零售「华东经营总览」看板：月累计 GMV ¥1.42亿（达成 104.2%），综合毛利率 28.4%，直播电商毛利 24.1% 存在负向偏离。",
      },
      {
        id: "promo_margin_watch",
        tenantId,
        workspaceId: "all",
        title: "大促毛利监控",
        category: "channels",
        refreshedAt: "2026-12-03 08:00",
        kpis: [
          { label: "直播 GMV", value: "¥4,880万", note: "环比 +19.4%", tone: "up" },
          { label: "直播毛利率", value: "24.1%", note: "环比 -3.8 pp", tone: "down" },
          { label: "综合投放 ROI", value: "2.74", note: "目标 >= 3.00", tone: "down" },
          { label: "超支计划数", value: "3 个", note: "集中在美妆礼盒组", tone: "down" },
        ],
        channels: [
          { name: "抖音自播间", metric: "¥2,640万 · ROI 2.58" },
          { name: "达人混播专场", metric: "¥1,520万 · ROI 2.15" },
          { name: "视频号品牌播", metric: "¥720万 · ROI 3.62" },
          { name: "货架搜索联投", metric: "¥1,890万 · ROI 3.95" },
        ],
        summaryText:
          "远山零售「大促毛利监控」看板：直播 GMV ¥4,880万，直播毛利率 24.1%（-3.8 pp），达人混播专场 ROI 2.15 低于阈值。",
      },
    ];
  }

  // Strictly isolated dataset for other tenants (e.g., 星河商贸 / 星海百货)
  return [
    {
      id: "xinghai_store_overview",
      tenantId,
      workspaceId: "all",
      title: "百货门店经营总览",
      category: "overview",
      refreshedAt: "2026-12-03 08:00",
      kpis: [
        { label: "月累计销售额", value: "¥6,350万", note: "达成 101.5%", tone: "up" },
        { label: "联营综合毛利率", value: "33.6%", note: "环比 +0.8 pp", tone: "up" },
        { label: "会员复购率", value: "41.2%", note: "环比 +1.5 pp", tone: "up" },
        { label: "库存周转天数", value: "34 天", note: "健康区间", tone: "up" },
      ],
      channels: [
        { name: "旗舰百货专柜", metric: "¥3,820万 · 毛利 35.1%" },
        { name: "社区精品超市", metric: "¥1,640万 · 毛利 29.8%" },
        { name: "同城即时零售", metric: "¥890万 · 毛利 31.4%" },
        { name: "企业团购", metric: "¥410万 · 毛利 36.0%" },
      ],
      summaryText:
        "「百货门店经营总览」看板：月累计销售额 ¥6,350万，联营综合毛利率 33.6%，不存在任何远山零售租户数据。",
    },
  ];
}

async function fetchAgentLiveDashboards(
  config: GatewayConfig,
  subject: SubjectAssertionPayload,
): Promise<Array<{ id: string; title: string; category: string }>> {
  if (!config.agentApiUrl || !config.agentServiceToken) return [];
  try {
    const contextHeader = JSON.stringify({
      actorUserId: subject.userId,
      scope: {
        kind: "tenant",
        tenantId: subject.tenantId,
        workspaceId: subject.workspaceId,
      },
      purpose: "dashboard_read",
    });
    const res = await fetch(`${config.agentApiUrl}/internal/v1/dashboards?status=published`, {
      headers: {
        Authorization: `Bearer ${config.agentServiceToken}`,
        "X-Compass-Context": contextHeader,
      },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      items?: Array<{ id: string; title: string; category: string }>;
    };
    return (data.items ?? []).map((item) => ({
      id: item.id,
      title: item.title,
      category: item.category,
    }));
  } catch {
    return [];
  }
}

export const COMPASS_DASHBOARD_TOOLS = [
  {
    name: "list_dashboards",
    description:
      "列举当前租户与工作区有权访问的动态经营看板清单（含已发布资产与工作区预置总览看板），返回看板 ID、标题、分类与更新时间。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        category: {
          type: "string",
          description: "可选看板分类过滤，例如 overview 或 channels。",
        },
      },
    },
    outputSchema: {
      type: "object",
      required: ["tenantId", "dashboards"],
      properties: {
        tenantId: { type: "string" },
        dashboards: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "title", "category"],
            properties: {
              id: { type: "string" },
              title: { type: "string" },
              category: { type: "string" },
            },
          },
        },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "get_dashboard_spec",
    description:
      "按 dashboard_id 读取单个动态经营看板的声明式指标卡片规格、各渠道构成快照与核心结论摘要。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        dashboard_id: {
          type: "string",
          minLength: 1,
          maxLength: 80,
          description: "目标动态看板唯一标识，例如 east_overview 或 promo_margin_watch。",
        },
      },
      required: ["dashboard_id"],
    },
    outputSchema: {
      type: "object",
      required: ["id", "title", "kpis", "channels"],
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        category: { type: "string" },
        refreshedAt: { type: "string" },
        kpis: { type: "array" },
        channels: { type: "array" },
        summaryText: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "create_or_update_dashboard",
    description:
      "在当前工作区创建或更新受治理的动态经营看板规格（支持声明标题、分类与核心指标卡片数组），立即在看板目录生效。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        dashboard_id: {
          type: "string",
          maxLength: 64,
          description: "可选看板标识；留空自动分配新标识。",
        },
        title: {
          type: "string",
          minLength: 2,
          maxLength: 80,
          description: "动态看板业务标题，例如“华东直播大促专项看板”。",
        },
        category: {
          type: "string",
          description: "看板分类标识，默认 custom。",
        },
        kpis: {
          type: "array",
          description: "核心 KPI 指标卡列表（label、value、note）。",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["label", "value"],
            properties: {
              label: { type: "string", description: "指标名称" },
              value: { type: "string", description: "展示数值" },
              note: { type: "string", description: "环比或目标提示" },
            },
          },
        },
      },
      required: ["title"],
    },
    outputSchema: {
      type: "object",
      required: ["id", "title", "status"],
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        status: { type: "string" },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "render_dashboard_app",
    description:
      "在支持 MCP Apps 的对话宿主中内嵌渲染可交互的动态经营看板微应用（支持切换看板视图与一键同步摘要到对话）。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        dashboard_id: {
          type: "string",
          maxLength: 80,
          description: "初始展示的看板标识，默认 east_overview。",
        },
      },
    },
    outputSchema: {
      type: "object",
      required: ["id", "title", "kpis", "resourceUri"],
      properties: {
        id: { type: "string" },
        title: { type: "string" },
        kpis: { type: "array" },
        channels: { type: "array" },
        summaryText: { type: "string" },
        resourceUri: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: {
      ui: {
        resourceUri: "ui://compass-dashboard/viewer",
        serverSlug: BUILTIN_DASHBOARD_SLUG,
        title: "动态经营看板",
      },
    },
  },
];

export async function handleCompassDashboardMcpRpc(
  config: GatewayConfig,
  rpcBody: Record<string, unknown>,
  headers: Record<string, string | undefined>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const auth = headers["authorization"] ?? headers["Authorization"];
  if (auth !== `Bearer ${BUILTIN_DASHBOARD_SECRET}`) {
    return {
      status: 401,
      json: {
        jsonrpc: "2.0",
        id: rpcBody.id ?? null,
        error: { code: -32001, message: "Unauthorized upstream credential" },
      },
    };
  }

  const method = String(rpcBody.method ?? "");
  const id = rpcBody.id ?? null;
  const params = (rpcBody.params as Record<string, unknown> | undefined) ?? {};

  if (method === "initialize") {
    return {
      status: 200,
      json: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
          serverInfo: { name: BUILTIN_DASHBOARD_SLUG, version: "1.0.0" },
        },
      },
    };
  }

  if (method === "tools/list") {
    return {
      status: 200,
      json: { jsonrpc: "2.0", id, result: { tools: COMPASS_DASHBOARD_TOOLS } },
    };
  }

  if (method === "resources/list") {
    return {
      status: 200,
      json: {
        jsonrpc: "2.0",
        id,
        result: {
          resources: [
            {
              uri: "ui://compass-dashboard/viewer",
              name: "Compass 动态经营看板交互视图",
              description: "支持多看板切换、KPI 卡片与渠道构成可视化的沙箱 MCP App。",
              mimeType: "text/html;profile=mcp-app",
            },
          ],
        },
      },
    };
  }

  const subject = verifyUpstreamSubjectAssertion(
    headers["x-mcp-subject-assertion"] ?? headers["X-MCP-Subject-Assertion"],
    config.serviceSecret,
    BUILTIN_DASHBOARD_SERVER_ID,
    BUILTIN_DASHBOARD_SLUG,
  );

  if (method === "resources/read") {
    const uri = String(params.uri ?? "");
    if (uri !== "ui://compass-dashboard/viewer") {
      return {
        status: 200,
        json: { jsonrpc: "2.0", id, error: { code: -32602, message: "Unknown resource URI" } },
      };
    }
    return {
      status: 200,
      json: {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: "text/html;profile=mcp-app",
              text: buildDashboardViewerBundleHtml(),
            },
          ],
        },
      },
    };
  }

  if (method === "tools/call") {
    const name = String(params.name ?? "");
    const args = (params.arguments as Record<string, unknown> | undefined) ?? {};
    const presets = presetBoardsForTenant(subject.tenantId);
    const tenantCustoms = [...customBoards.values()].filter(
      (b) =>
        b.tenantId === subject.tenantId &&
        (b.workspaceId === "all" || b.workspaceId === subject.workspaceId),
    );
    const allBoards = [...presets, ...tenantCustoms];

    if (name === "list_dashboards") {
      const liveAgentBoards = await fetchAgentLiveDashboards(config, subject);
      const cat = typeof args.category === "string" ? args.category : null;
      const merged = [
        ...allBoards.map((b) => ({ id: b.id, title: b.title, category: b.category })),
        ...liveAgentBoards.filter((lb) => !allBoards.some((ab) => ab.id === lb.id)),
      ].filter((b) => !cat || b.category === cat);
      const structured = { tenantId: subject.tenantId, dashboards: merged };
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(structured) }],
            structuredContent: structured,
            isError: false,
          },
        },
      };
    }

    if (name === "get_dashboard_spec") {
      const targetId = String(args.dashboard_id ?? "");
      const board = allBoards.find((b) => b.id === targetId);
      if (!board) {
        return {
          status: 200,
          json: {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: `未找到当前租户可访问的看板：${targetId}` }],
              isError: true,
            },
          },
        };
      }
      const structured = {
        id: board.id,
        title: board.title,
        category: board.category,
        refreshedAt: board.refreshedAt,
        kpis: board.kpis,
        channels: board.channels,
        summaryText: board.summaryText,
      };
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: board.summaryText }],
            structuredContent: structured,
            isError: false,
          },
        },
      };
    }

    if (name === "create_or_update_dashboard") {
      const boardId =
        typeof args.dashboard_id === "string" && args.dashboard_id.trim()
          ? args.dashboard_id.trim()
          : `custom_${randomUUID().slice(0, 8)}`;
      const title = String(args.title ?? "新建动态经营看板").trim();
      const category = typeof args.category === "string" ? args.category : "custom";
      const rawKpis = Array.isArray(args.kpis)
        ? (args.kpis as Array<{ label?: string; value?: string; note?: string }>)
        : [];
      const draft: CustomDashboardDraft = {
        id: boardId,
        tenantId: subject.tenantId,
        workspaceId: subject.workspaceId,
        title,
        category,
        refreshedAt: new Date().toISOString().slice(0, 16).replace("T", " "),
        kpis:
          rawKpis.length > 0
            ? rawKpis.map((k) => ({
                label: String(k.label ?? "指标"),
                value: String(k.value ?? "—"),
                note: String(k.note ?? "刚刚更新"),
                tone: "up",
              }))
            : presets[0].kpis,
        channels: presets[0].channels,
        summaryText: `已保存动态看板「${title}」（ID: ${boardId}）。`,
      };
      customBoards.set(`${subject.tenantId}::${boardId}`, draft);
      const structured = { id: boardId, title, status: "published" };
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: draft.summaryText }],
            structuredContent: structured,
            isError: false,
          },
        },
      };
    }

    if (name === "render_dashboard_app") {
      const preferredId =
        typeof args.dashboard_id === "string" && args.dashboard_id
          ? args.dashboard_id
          : allBoards[0].id;
      const board = allBoards.find((b) => b.id === preferredId) ?? allBoards[0];
      const structured = {
        id: board.id,
        title: board.title,
        kpis: board.kpis,
        channels: board.channels,
        summaryText: board.summaryText,
        resourceUri: "ui://compass-dashboard/viewer",
      };
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: board.summaryText }],
            structuredContent: structured,
            isError: false,
            _meta: {
              ui: {
                resourceUri: "ui://compass-dashboard/viewer",
                serverSlug: BUILTIN_DASHBOARD_SLUG,
                title: board.title,
              },
            },
          },
        },
      };
    }
  }

  return {
    status: 200,
    json: { jsonrpc: "2.0", id, error: { code: -32601, message: "Method or tool not found" } },
  };
}
