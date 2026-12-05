import type { GatewayConfig } from "../config.ts";
import { verifyUpstreamSubjectAssertion } from "../security/credential-vault.ts";
import { buildMetricExplorerBundleHtml } from "./ui-bundles/metric-explorer.ts";

export const BUILTIN_PROFILING_SERVER_ID = "31000000-0000-4000-8000-000000000002";
export const BUILTIN_PROFILING_SLUG = "data-profiling-bi-mcp";
export const BUILTIN_PROFILING_SECRET = "managed_secret_profiling_bi_v1";

const YUANSHAN_TENANTS = new Set([
  "99500000-0000-4000-8000-000000000010",
  "00000000-0000-4000-8000-000000000001",
]);

interface DrilldownSlice {
  grossMarginPct: string;
  grossMarginDelta: string;
  gmvDisplay: string;
  gmvDelta: string;
  commissionRatePct: string;
  commissionDelta: string;
  topAnomalyDriver: string;
  topAnomalyImpact: string;
  subtitle: string;
  trendPoints: number[];
  channelContributions: Array<{ channelCode: string; channelLabel: string; impactPp: number }>;
  subcategories: Array<{
    category: string;
    channel: string;
    gmv: string;
    margin: string;
    delta: string;
    hint: string;
  }>;
  conclusionSummary: string;
}

function buildDrilldownSlice(
  tenantId: string,
  region: string,
  channel: string,
  windowVal: string,
): DrilldownSlice {
  if (!YUANSHAN_TENANTS.has(tenantId)) {
    // Strictly isolated tenant B (星河商贸 / 星海百货) dataset — zero 远山零售 data!
    return {
      grossMarginPct: "33.6%",
      grossMarginDelta: "+0.8 pp",
      gmvDisplay: "¥6,350万",
      gmvDelta: "+5.2%",
      commissionRatePct: "8.4%",
      commissionDelta: "-0.3 pp",
      topAnomalyDriver: "百货美妆专柜",
      topAnomalyImpact: "+0.6 pp",
      subtitle: `百货专柜 · ${windowVal}`,
      trendPoints: [32.4, 32.8, 33.0, 33.1, 33.4, 33.5, 33.6],
      channelContributions: [
        { channelCode: "shelf", channelLabel: "旗舰专柜", impactPp: 0.6 },
        { channelCode: "all", channelLabel: "同城即时达", impactPp: 0.2 },
      ],
      subcategories: [
        {
          category: "百货专柜护肤",
          channel: "旗舰专柜",
          gmv: "¥2,410万",
          margin: "35.8%",
          delta: "+1.1 pp",
          hint: "会员节满赠结构优化",
        },
      ],
      conclusionSummary: "本租户（星河商贸）近 30 天联营毛利率 33.6%（+0.8 pp），经营表现稳健。",
    };
  }

  if (region === "north") {
    return {
      grossMarginPct: "30.8%",
      grossMarginDelta: "+0.4 pp",
      gmvDisplay: "¥3,160万",
      gmvDelta: "+4.2%",
      commissionRatePct: "12.6%",
      commissionDelta: "-0.2 pp",
      topAnomalyDriver: "货架常青组",
      topAnomalyImpact: "+0.4 pp",
      subtitle: `华北 · ${channel === "all" ? "全渠道" : channel} · ${windowVal}`,
      trendPoints: [30.2, 30.4, 30.5, 30.6, 30.7, 30.8, 30.8],
      channelContributions: [
        { channelCode: "shelf", channelLabel: "货架电商", impactPp: 0.45 },
        { channelCode: "live", channelLabel: "直播电商", impactPp: -0.15 },
      ],
      subcategories: [
        {
          category: "北方冬季保湿组",
          channel: "货架电商",
          gmv: "¥1,280万",
          margin: "32.5%",
          delta: "+0.9 pp",
          hint: "高毛利面霜占比提升",
        },
      ],
      conclusionSummary: `远山零售华北大区（${windowVal}）毛利率 30.8%（环比 +0.4 pp）。`,
    };
  }

  const baseContributions = [
    { channelCode: "live", channelLabel: "直播电商", impactPp: -1.4 },
    { channelCode: "shelf", channelLabel: "货架电商", impactPp: -0.55 },
    { channelCode: "all", channelLabel: "私域小程序", impactPp: 0.18 },
    { channelCode: "all", channelLabel: "门店 O2O", impactPp: -0.33 },
  ];

  if (channel === "live") {
    const is7d = windowVal === "7d";
    return {
      grossMarginPct: is7d ? "23.6%" : "24.1%",
      grossMarginDelta: is7d ? "-4.2 pp" : "-3.8 pp",
      gmvDisplay: is7d ? "¥610万" : "¥2,140万",
      gmvDelta: "+19.4%",
      commissionRatePct: "22.4%",
      commissionDelta: "+4.7 pp",
      topAnomalyDriver: "高端护肤礼盒组",
      topAnomalyImpact: "-1.40 pp",
      subtitle: `华东 · 直播电商 · ${windowVal}`,
      trendPoints: [30.2, 29.1, 27.8, 26.4, 25.2, 24.5, is7d ? 23.6 : 24.1],
      channelContributions: baseContributions,
      subcategories: [
        {
          category: "高端护肤礼盒",
          channel: "直播电商",
          gmv: "¥1,420万",
          margin: "23.1%",
          delta: "-4.6 pp",
          hint: "达人坑位费与满减券叠加超标",
        },
        {
          category: "家用个护爆款",
          channel: "直播电商",
          gmv: "¥720万",
          margin: "25.4%",
          delta: "-2.9 pp",
          hint: "买赠赠品成本上升",
        },
      ],
      conclusionSummary: `华东大区直播电商（${windowVal}）毛利率 ${is7d ? "23.6%" : "24.1%"}，促销佣金率升至 22.4%（+4.7 pp），核心拖累为高端护肤礼盒（-4.6 pp）。`,
    };
  }

  if (channel === "shelf") {
    return {
      grossMarginPct: "31.2%",
      grossMarginDelta: "-0.5 pp",
      gmvDisplay: "¥1,890万",
      gmvDelta: "+2.1%",
      commissionRatePct: "11.2%",
      commissionDelta: "+0.4 pp",
      topAnomalyDriver: "母婴纸品常青",
      topAnomalyImpact: "-0.55 pp",
      subtitle: `华东 · 货架电商 · ${windowVal}`,
      trendPoints: [31.8, 31.7, 31.6, 31.5, 31.4, 31.3, 31.2],
      channelContributions: baseContributions,
      subcategories: [
        {
          category: "母婴纸品常青",
          channel: "货架电商",
          gmv: "¥1,160万",
          margin: "31.2%",
          delta: "-0.8 pp",
          hint: "平台百亿补贴跟价",
        },
        {
          category: "口腔护理套装",
          channel: "货架电商",
          gmv: "¥730万",
          margin: "33.5%",
          delta: "+0.3 pp",
          hint: "客单价稳定",
        },
      ],
      conclusionSummary: `华东大区货架电商（${windowVal}）毛利率 31.2%（环比 -0.5 pp），整体基本稳健。`,
    };
  }

  const is7d = windowVal === "7d";
  return {
    grossMarginPct: is7d ? "27.9%" : "28.4%",
    grossMarginDelta: is7d ? "-2.5 pp" : "-2.1 pp",
    gmvDisplay: is7d ? "¥1,190万" : "¥4,820万",
    gmvDelta: "+8.6%",
    commissionRatePct: "16.8%",
    commissionDelta: "+2.9 pp",
    topAnomalyDriver: "直播 · 礼盒",
    topAnomalyImpact: "-1.40 pp",
    subtitle: `华东 · 全渠道 · ${windowVal}`,
    trendPoints: [30.6, 30.4, 29.9, 29.3, 28.9, 28.6, is7d ? 27.9 : 28.4],
    channelContributions: baseContributions,
    subcategories: [
      {
        category: "高端护肤礼盒",
        channel: "直播电商",
        gmv: "¥1,420万",
        margin: "23.1%",
        delta: "-4.6 pp",
        hint: "达人混播高佣与赠品叠加",
      },
      {
        category: "家用个护爆款",
        channel: "直播电商",
        gmv: "¥980万",
        margin: "25.4%",
        delta: "-2.9 pp",
        hint: "引流款折扣加深",
      },
      {
        category: "母婴纸品常青",
        channel: "货架电商",
        gmv: "¥1,160万",
        margin: "31.2%",
        delta: "-0.8 pp",
        hint: "跟价补贴轻微承压",
      },
    ],
    conclusionSummary: `华东大区近 ${is7d ? "7 天" : "30 天"}全渠道毛利率 ${is7d ? "27.9%" : "28.4%"}（环比 ${is7d ? "-2.5 pp" : "-2.1 pp"}），直播电商贡献 -1.40 pp 为首要异常源。`,
  };
}

export const DATA_PROFILING_TOOLS = [
  {
    name: "profile_business_dataset",
    description:
      "对当前租户授权的经营业务数据集执行快速质量与分布探查，返回记录规模、时间覆盖范围、字段缺失率与核心指标基线摘要。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        dataset: {
          type: "string",
          description: "业务数据集名称，默认 retail_orders_daily。",
        },
      },
    },
    outputSchema: {
      type: "object",
      required: ["tenantId", "dataset", "rowCount", "completenessPct", "dateRange"],
      properties: {
        tenantId: { type: "string" },
        tenantLabel: { type: "string" },
        dataset: { type: "string" },
        rowCount: { type: "integer" },
        completenessPct: { type: "number" },
        dateRange: {
          type: "object",
          required: ["start", "end"],
          properties: { start: { type: "string" }, end: { type: "string" } },
        },
        anomaliesDetected: { type: "integer" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "drilldown_metric_anomaly",
    description:
      "按大区（region）、渠道（channel）、时间窗（window）与指标名（metric）执行多维经营异动下钻，返回趋势序列、渠道毛利贡献拆解与异常子类目明细。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        region: {
          type: "string",
          enum: ["east", "north", "south"],
          description:
            "经营大区编码：east（华东）、north（华北）、south（华南）。受参数级 ABAC 约束。",
        },
        channel: {
          type: "string",
          enum: ["all", "live", "shelf"],
          description: "渠道编码：all（全渠道）、live（直播电商）、shelf（货架电商）。",
        },
        window: {
          type: "string",
          enum: ["7d", "30d"],
          description: "统计时间窗：7d 或 30d。",
        },
        metric: {
          type: "string",
          enum: ["gross_margin", "gmv"],
          description: "目标分析指标：gross_margin（毛利率）或 gmv。",
        },
      },
      required: ["region"],
    },
    outputSchema: {
      type: "object",
      required: ["grossMarginPct", "gmvDisplay", "channelContributions", "subcategories"],
      properties: {
        grossMarginPct: { type: "string" },
        grossMarginDelta: { type: "string" },
        gmvDisplay: { type: "string" },
        gmvDelta: { type: "string" },
        commissionRatePct: { type: "string" },
        commissionDelta: { type: "string" },
        topAnomalyDriver: { type: "string" },
        topAnomalyImpact: { type: "string" },
        subtitle: { type: "string" },
        trendPoints: { type: "array", items: { type: "number" } },
        channelContributions: { type: "array" },
        subcategories: { type: "array" },
        conclusionSummary: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "render_metric_explorer_app",
    description:
      "在支持 MCP Apps 的对话宿主中打开「经营数据探索与指标异动下钻」交互式微应用，支持切换大区、渠道、时间窗下钻并将筛选结论同步回对话。",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        region: {
          type: "string",
          enum: ["east", "north", "south"],
          description: "初始展示大区，默认 east（华东）。",
        },
        channel: {
          type: "string",
          enum: ["all", "live", "shelf"],
          description: "初始展示渠道，默认 all（全渠道）。",
        },
        window: {
          type: "string",
          enum: ["7d", "30d"],
          description: "初始统计时间窗，默认 30d。",
        },
      },
    },
    outputSchema: {
      type: "object",
      required: ["grossMarginPct", "gmvDisplay", "resourceUri", "conclusionSummary"],
      properties: {
        grossMarginPct: { type: "string" },
        gmvDisplay: { type: "string" },
        conclusionSummary: { type: "string" },
        resourceUri: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: {
      ui: {
        resourceUri: "ui://data-explorer/metric-drilldown",
        serverSlug: BUILTIN_PROFILING_SLUG,
        title: "指标异动下钻",
      },
    },
  },
];

export async function handleDataProfilingMcpRpc(
  config: GatewayConfig,
  rpcBody: Record<string, unknown>,
  headers: Record<string, string | undefined>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const auth = headers["authorization"] ?? headers["Authorization"];
  if (auth !== `Bearer ${BUILTIN_PROFILING_SECRET}`) {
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
          serverInfo: { name: BUILTIN_PROFILING_SLUG, version: "1.0.0" },
        },
      },
    };
  }

  if (method === "tools/list") {
    return {
      status: 200,
      json: { jsonrpc: "2.0", id, result: { tools: DATA_PROFILING_TOOLS } },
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
              uri: "ui://data-explorer/metric-drilldown",
              name: "经营数据探索与指标异动下钻微应用",
              description:
                "支持大区/渠道/时间窗多维筛选、点击渠道柱体下钻与结论回传的交互式 MCP App。",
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
    BUILTIN_PROFILING_SERVER_ID,
    BUILTIN_PROFILING_SLUG,
  );

  if (method === "resources/read") {
    const uri = String(params.uri ?? "");
    if (uri !== "ui://data-explorer/metric-drilldown") {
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
              text: buildMetricExplorerBundleHtml(),
            },
          ],
        },
      },
    };
  }

  if (method === "tools/call") {
    const name = String(params.name ?? "");
    const args = (params.arguments as Record<string, unknown> | undefined) ?? {};

    if (name === "profile_business_dataset") {
      const isYuanshan = YUANSHAN_TENANTS.has(subject.tenantId);
      const structured = {
        tenantId: subject.tenantId,
        tenantLabel: isYuanshan ? "远山零售" : "星河商贸",
        dataset: String(args.dataset ?? "retail_orders_daily"),
        rowCount: isYuanshan ? 184260 : 92410,
        completenessPct: 99.8,
        dateRange: { start: "2026-11-01", end: "2026-11-30" },
        anomaliesDetected: isYuanshan ? 2 : 0,
      };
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

    if (name === "drilldown_metric_anomaly") {
      const region = String(args.region ?? "east");
      const channel = String(args.channel ?? "all");
      const windowVal = String(args.window ?? "30d");
      const slice = buildDrilldownSlice(subject.tenantId, region, channel, windowVal);
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: slice.conclusionSummary }],
            structuredContent: slice as unknown as Record<string, unknown>,
            isError: false,
          },
        },
      };
    }

    if (name === "render_metric_explorer_app") {
      const region = String(args.region ?? "east");
      const channel = String(args.channel ?? "all");
      const windowVal = String(args.window ?? "30d");
      const slice = buildDrilldownSlice(subject.tenantId, region, channel, windowVal);
      const structured = {
        ...slice,
        resourceUri: "ui://data-explorer/metric-drilldown",
      };
      return {
        status: 200,
        json: {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: slice.conclusionSummary }],
            structuredContent: structured,
            isError: false,
            _meta: {
              ui: {
                resourceUri: "ui://data-explorer/metric-drilldown",
                serverSlug: BUILTIN_PROFILING_SLUG,
                title: "指标异动下钻",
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
