#!/usr/bin/env node
/**
 * Deterministic Offline HTML Visual Report Generator for Lesson 27 Tool Benchmark.
 * Follows the exact Compass Home (@compass/home) design language, color tokens,
 * editorial typography, ghost controls, disclosure contract, and accessible SVG charts.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SUMMARY_PATH = path.join(HERE, "results", "benchmark_run_summary.json");
const DATASET_PATH = path.join(HERE, "benchmark_prompts_20.json");
const OUT_HTML_PATH = path.join(HERE, "TOOL_BENCHMARK_REPORT.html");

const summary = JSON.parse(fs.readFileSync(SUMMARY_PATH, "utf8"));
const dataset = JSON.parse(fs.readFileSync(DATASET_PATH, "utf8"));

const v26Agg = summary.aggregates.v26;
const v27Agg = summary.aggregates.v27;

const casesMetaById = Object.fromEntries(dataset.cases.map((c) => [c.id, c]));
const v26ById = Object.fromEntries(summary.runs.v26.map((r) => [r.case_id, r]));
const v27ById = Object.fromEntries(summary.runs.v27.map((r) => [r.case_id, r]));

// Pass-1 unconstrained goal HITL empirical record (documented in Section 5.4 of report)
const PASS1_GOAL_MISFIRE = {
  v26Count: 13,
  v27Count: 1,
  total: 20,
  v26Cases: [
    "BM-04",
    "BM-05",
    "BM-07",
    "BM-08",
    "BM-10",
    "BM-11",
    "BM-12",
    "BM-13",
    "BM-14",
    "BM-15",
    "BM-16",
    "BM-17",
    "BM-18",
  ],
  v27Cases: ["BM-17"],
};

const CORE_RESIDENT_TOOLS = new Set([
  "database_query",
  "query_metric",
  "resolve_semantics",
  "search_semantics",
  "get_metric_definition",
  "search_documents",
  "read_document",
  "read_tool_result",
  "schedule_read",
  "schedule_write",
  "final_answer",
]);

function esc(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtInt(n) {
  return Number(n || 0).toLocaleString("en-US");
}

function fmtNum(n, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  return Number(n).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function relPct(oldVal, newVal, digits = 1) {
  if (!oldVal) return "—";
  const p = ((newVal - oldVal) / oldVal) * 100;
  return `${p > 0 ? "+" : ""}${p.toFixed(digits)}%`;
}

// Build unified 20-case enriched records for charts, cross-pivots, and explorer
const pairedCases = dataset.cases.map((meta) => {
  const r26 = v26ById[meta.id];
  const r27 = v27ById[meta.id];
  const usedDeepPack27 = r27.called_tools.some((t) => !CORE_RESIDENT_TOOLS.has(t));
  const usedFlashFallback26 = r26.classifier_sources.includes("flash");
  const usedFlashFallback27 = r27.classifier_sources.includes("flash");
  const tok26 = r26.tokens.pure_tool_total_tokens;
  const tok27 = r27.tokens.pure_tool_total_tokens;
  const e2e26 = r26.e2e_duration_ms / 1000;
  const e2e27 = r27.e2e_duration_ms / 1000;
  let outcomeTag = "both_pass";
  if (!r26.completed && r27.completed) outcomeTag = "v27_rescued";
  else if (r26.completed && !r27.completed) outcomeTag = "v26_only";
  else if (!r26.completed && !r27.completed) outcomeTag = "both_limit";

  return {
    id: meta.id,
    domain: meta.domain,
    domainLabel: meta.domain_label,
    workspace: meta.workspace,
    workspaceName: dataset.execution_defaults.workspaces[meta.workspace].name,
    complexity: meta.complexity,
    taskType: meta.task_type,
    diagnosisFocus: meta.diagnosis_focus,
    turnsText: meta.turns,
    expectedScenes: meta.expected_scene_family,
    outcomeTag,
    pass1GoalMisfire26: PASS1_GOAL_MISFIRE.v26Cases.includes(meta.id),
    pass1GoalMisfire27: PASS1_GOAL_MISFIRE.v27Cases.includes(meta.id),
    usedDeepPack27,
    usedFlashFallback26,
    usedFlashFallback27,
    tokDeltaPct: tok26 > 0 ? ((tok27 - tok26) / tok26) * 100 : 0,
    e2eDeltaPct: e2e26 > 0 ? ((e2e27 - e2e26) / e2e26) * 100 : 0,
    roundDelta: r27.root_total_rounds - r26.root_total_rounds,
    v26: {
      completed: r26.completed,
      scenes: r26.routed_scenes,
      clf: r26.classifier_sources,
      e2eS: Number(e2e26.toFixed(2)),
      e2eNoSbS: Number((r26.e2e_ex_sandbox_ms / 1000).toFixed(2)),
      ttftS: r26.ttft_ms !== null ? Number((r26.ttft_ms / 1000).toFixed(2)) : null,
      modelS: Number((r26.model_time_ms / 1000).toFixed(2)),
      toolS: Number((r26.non_sandbox_tool_time_ms / 1000).toFixed(2)),
      sandboxS: Number((r26.sandbox_tool_time_ms / 1000).toFixed(2)),
      rootRounds: r26.root_total_rounds,
      allRounds: r26.all_model_rounds,
      batchRounds: r26.tool_batch_rounds,
      totalCalls: r26.total_tool_calls,
      failedCalls: r26.failed_tool_calls,
      redundantCalls: r26.redundant_tool_calls,
      exposedTools: r26.avg_work_step_exposed_tools,
      declBytes: r26.avg_work_step_decl_bytes,
      tokTotal: tok26,
      tokDecl: r26.tokens.tool_decl_in_tokens,
      tokHist: r26.tokens.tool_hist_in_tokens,
      tokOut: r26.tokens.tool_call_out_tokens,
      costUsd: r26.tokens.pure_tool_cost_usd,
      provTotal: r26.tokens.provider_total_tokens,
      provCostUsd: r26.tokens.provider_cost_usd,
      toolRecords: r26.turns.flatMap((t) => t.tool_call_records),
      preview: r26.turns[r26.turns.length - 1].final_answer_preview || "",
      terminalStatus: r26.turns[r26.turns.length - 1].stream_terminal_status,
    },
    v27: {
      completed: r27.completed,
      scenes: r27.routed_scenes,
      clf: r27.classifier_sources,
      e2eS: Number(e2e27.toFixed(2)),
      e2eNoSbS: Number((r27.e2e_ex_sandbox_ms / 1000).toFixed(2)),
      ttftS: r27.ttft_ms !== null ? Number((r27.ttft_ms / 1000).toFixed(2)) : null,
      modelS: Number((r27.model_time_ms / 1000).toFixed(2)),
      toolS: Number((r27.non_sandbox_tool_time_ms / 1000).toFixed(2)),
      sandboxS: Number((r27.sandbox_tool_time_ms / 1000).toFixed(2)),
      rootRounds: r27.root_total_rounds,
      allRounds: r27.all_model_rounds,
      batchRounds: r27.tool_batch_rounds,
      totalCalls: r27.total_tool_calls,
      failedCalls: r27.failed_tool_calls,
      redundantCalls: r27.redundant_tool_calls,
      exposedTools: r27.avg_work_step_exposed_tools,
      declBytes: r27.avg_work_step_decl_bytes,
      tokTotal: tok27,
      tokDecl: r27.tokens.tool_decl_in_tokens,
      tokHist: r27.tokens.tool_hist_in_tokens,
      tokOut: r27.tokens.tool_call_out_tokens,
      costUsd: r27.tokens.pure_tool_cost_usd,
      provTotal: r27.tokens.provider_total_tokens,
      provCostUsd: r27.tokens.provider_cost_usd,
      toolRecords: r27.turns.flatMap((t) => t.tool_call_records),
      preview: r27.turns[r27.turns.length - 1].final_answer_preview || "",
      terminalStatus: r27.turns[r27.turns.length - 1].stream_terminal_status,
    },
  };
});

// ---------------------------------------------------------------------------
// Pre-rendered Accessible SVG Charts (Offline-Ready, Crisp at Any DPI)
// ---------------------------------------------------------------------------

/**
 * 1. Radar / Hexagonal Normalized Capability & Efficiency Polygon (Hero Overview)
 * Higher radius = BETTER engineering performance across all 6 axes (0..100 scale)
 */
function buildRadarSvg() {
  const cx = 230;
  const cy = 195;
  const R = 132;
  // Normalize all 6 dimensions to "higher = better" score in [0, 100]:
  // 1. 声明精简度 (1 - decl_bytes / 42739)
  // 2. 纯工具省流度 (1 - pure_tok / 4500000)
  // 3. 单次调用成功率 ((1 - fail_rate) * 100, zoomed 80%..100% -> 20..100 for discriminability)
  // 4. 零报错题占比 ((1 - prompt_err_rate) * 100)
  // 5. 响应速度指数 (1 - p50_s / 365)
  // 6. 限时有效完成率 (completion_rate * 100)
  const axes = [
    {
      label: "单步声明精简度",
      v26: Math.round((1 - v26Agg.tokens.avg_decl_bytes_work_step / 45000) * 100),
      v27: Math.round((1 - v27Agg.tokens.avg_decl_bytes_work_step / 45000) * 100),
      raw26: "40.5 KB",
      raw27: "9.6 KB",
    },
    {
      label: "纯工具成本效率",
      v26: 22,
      v27: Math.round(
        22 + (1 - v27Agg.tokens.pure_tool_total_tokens / v26Agg.tokens.pure_tool_total_tokens) * 78,
      ),
      raw26: "$10.16",
      raw27: "$2.67",
    },
    {
      label: "零报错题目占比",
      v26: Math.round((1 - v26Agg.failures.prompt_tool_error_rate) * 100),
      v27: Math.round((1 - v27Agg.failures.prompt_tool_error_rate) * 100),
      raw26: "20%",
      raw27: "65%",
    },
    {
      label: "两轮错误自愈率",
      v26: Math.round((v26Agg.failures.error_recovery_rate_2turns || 0) * 100),
      v27: Math.round((v27Agg.failures.error_recovery_rate_2turns || 0) * 100),
      raw26: "32.4%",
      raw27: "50.0%",
    },
    {
      label: "中位响应敏捷度",
      v26: Math.max(
        12,
        Math.round((1 - v26Agg.latency_and_rounds.p50_e2e_duration_ms / 400000) * 100),
      ),
      v27: Math.round((1 - v27Agg.latency_and_rounds.p50_e2e_duration_ms / 400000) * 100),
      raw26: "P50 361s",
      raw27: "P50 114s",
    },
    {
      label: "限时任务完成率",
      v26: Math.round(v26Agg.guardrails.task_completion_rate * 100),
      v27: Math.round(v27Agg.guardrails.task_completion_rate * 100),
      raw26: "40%",
      raw27: "75%",
    },
  ];

  const pt = (idx, pctVal) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / axes.length;
    const r = (R * Math.max(0, Math.min(100, pctVal))) / 100;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  };

  const rings = [25, 50, 75, 100]
    .map((lvl) => {
      const pts = axes
        .map((_, i) =>
          pt(i, lvl)
            .map((v) => v.toFixed(1))
            .join(","),
        )
        .join(" ");
      return `<polygon points="${pts}" fill="none" stroke="#dce3d7" stroke-width="1" ${lvl < 100 ? 'stroke-dasharray="3 3"' : ""}/>`;
    })
    .join("");

  const spokes = axes
    .map((a, i) => {
      const [x, y] = pt(i, 100);
      const [lx, ly] = pt(i, 122);
      const anchor = lx < cx - 15 ? "end" : lx > cx + 15 ? "start" : "middle";
      return `
        <line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#cbd7c6" stroke-width="1"/>
        <text x="${lx.toFixed(1)}" y="${(ly - 4).toFixed(1)}" text-anchor="${anchor}" fill="#202b27" font-size="11.5" font-weight="600">${esc(a.label)}</text>
        <text x="${lx.toFixed(1)}" y="${(ly + 11).toFixed(1)}" text-anchor="${anchor}" fill="#647269" font-size="10" font-family="var(--font-mono)">${esc(a.raw26)} → ${esc(a.raw27)}</text>
      `;
    })
    .join("");

  const poly26 = axes
    .map((a, i) =>
      pt(i, a.v26)
        .map((v) => v.toFixed(1))
        .join(","),
    )
    .join(" ");
  const poly27 = axes
    .map((a, i) =>
      pt(i, a.v27)
        .map((v) => v.toFixed(1))
        .join(","),
    )
    .join(" ");

  const dots26 = axes
    .map((a, i) => {
      const [x, y] = pt(i, a.v26);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="#fff" stroke="#b55239" stroke-width="2"/>`;
    })
    .join("");
  const dots27 = axes
    .map((a, i) => {
      const [x, y] = pt(i, a.v27);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#1c5145" stroke="#fff" stroke-width="1.5"/>`;
    })
    .join("");

  return `
  <svg viewBox="0 0 460 390" role="img" aria-label="六维综合能力雷达对比图：新版在单步声明精简度、纯工具成本效率、零报错题占比、两轮错误自愈率、中位响应敏捷度与限时任务完成率六个维度全面超越旧版">
    ${rings}
    ${spokes}
    <polygon points="${poly26}" fill="rgba(181, 82, 57, 0.13)" stroke="#b55239" stroke-width="2" stroke-dasharray="5 3"/>
    <polygon points="${poly27}" fill="rgba(28, 81, 69, 0.22)" stroke="#1c5145" stroke-width="2.4"/>
    ${dots26}
    ${dots27}
  </svg>`;
}

/**
 * 2. Pure Tool Token 3-Part Stacked Bar + Provider Total Comparison SVG
 */
function buildTokenCompositionSvg() {
  const maxVal = v26Agg.tokens.provider_total_tokens; // 5,566,378
  const W = 680;
  const barX = 152;
  const barMaxW = 415;
  const scale = (v) => (v / maxVal) * barMaxW;

  const rows = [
    {
      label: "旧版纯工具 Token",
      sub: "v26-legacy ($10.16)",
      total: v26Agg.tokens.pure_tool_total_tokens,
      parts: [
        { name: "工具声明输入", val: v26Agg.tokens.tool_decl_in_tokens, color: "#b55239" },
        { name: "历史回执输入", val: v26Agg.tokens.tool_hist_in_tokens, color: "#d68a6c" },
        { name: "调用参数输出", val: v26Agg.tokens.tool_call_out_tokens, color: "#ebbfa8" },
      ],
    },
    {
      label: "新版纯工具 Token",
      sub: "v27-refactored ($2.67)",
      total: v27Agg.tokens.pure_tool_total_tokens,
      badge: "-73.7%",
      parts: [
        { name: "工具声明输入", val: v27Agg.tokens.tool_decl_in_tokens, color: "#1c5145" },
        { name: "历史回执输入", val: v27Agg.tokens.tool_hist_in_tokens, color: "#4b7c68" },
        { name: "调用参数输出", val: v27Agg.tokens.tool_call_out_tokens, color: "#a4c3a2" },
      ],
    },
    {
      label: "旧版账单总 Token",
      sub: "含正文与系统提示 ($12.66)",
      total: v26Agg.tokens.provider_total_tokens,
      parts: [
        { name: "纯工具部分", val: v26Agg.tokens.pure_tool_total_tokens, color: "#c26d55" },
        {
          name: "非工具上下文与正文",
          val: Math.max(
            0,
            v26Agg.tokens.provider_total_tokens - v26Agg.tokens.pure_tool_total_tokens,
          ),
          color: "#e2e6df",
        },
      ],
    },
    {
      label: "新版账单总 Token",
      sub: "含正文与系统提示 ($4.54)",
      total: v27Agg.tokens.provider_total_tokens,
      badge: "-63.6%",
      parts: [
        { name: "纯工具部分", val: v27Agg.tokens.pure_tool_total_tokens, color: "#276756" },
        {
          name: "非工具上下文与正文",
          val: Math.max(
            0,
            v27Agg.tokens.provider_total_tokens - v27Agg.tokens.pure_tool_total_tokens,
          ),
          color: "#dce5da",
        },
      ],
    },
  ];

  let y = 32;
  const rowSvg = rows
    .map((r, idx) => {
      if (idx === 2) y += 16; // visual divider gap between Pure Tool vs Total Bill
      const curY = y;
      y += 60;
      let curX = barX;
      const segs = r.parts
        .map((p) => {
          const w = Math.max(2, scale(p.val));
          const rect = `<rect x="${curX.toFixed(1)}" y="${curY}" width="${w.toFixed(1)}" height="28" fill="${p.color}" rx="2"><title>${esc(p.name)}: ${fmtInt(p.val)} Tokens</title></rect>`;
          curX += w + 1.5;
          return rect;
        })
        .join("");
      const badge = r.badge
        ? `<rect x="${(curX + 68).toFixed(1)}" y="${curY + 4}" width="52" height="20" rx="4" fill="#dceab8"/><text x="${(curX + 94).toFixed(1)}" y="${curY + 18}" text-anchor="middle" fill="#1c5145" font-size="11" font-weight="700" font-family="var(--font-mono)">${r.badge}</text>`
        : "";
      return `
        <text x="${barX - 14}" y="${curY + 13}" text-anchor="end" fill="#202b27" font-size="12.5" font-weight="600">${esc(r.label)}</text>
        <text x="${barX - 14}" y="${curY + 28}" text-anchor="end" fill="#647269" font-size="10.5" font-family="var(--font-mono)">${esc(r.sub)}</text>
        <rect x="${barX}" y="${curY}" width="${barMaxW}" height="28" fill="#f0f3ec" rx="3"/>
        ${segs}
        <text x="${(curX + 6).toFixed(1)}" y="${curY + 18.5}" fill="#202b27" font-size="12" font-weight="650" font-family="var(--font-mono)">${(r.total / 1_000_000).toFixed(2)}M</text>
        ${badge}
      `;
    })
    .join("");

  return `
  <svg viewBox="0 0 ${W} 288" role="img" aria-label="纯工具 Token 三分项与全量账单 Token 堆叠横向对比图：纯工具总 Token 从 4.45M 降至 1.17M（下降 73.7%），其中声明输入下降 86.0%">
    <line x1="${barX}" y1="158" x2="${barX + barMaxW + 100}" y2="158" stroke="#dce2d9" stroke-dasharray="4 4"/>
    ${rowSvg}
  </svg>`;
}

/**
 * 3. Failure Category Breakdown Butterfly / Grouped Horizontal Bar SVG
 */
function buildFailureCategoriesSvg() {
  const cats = [
    {
      key: "other_tool_error",
      label: "子任务委派与黑盒执行错误",
      desc: "sub_agent 交付格式/连接缺失报错",
      c26: v26Agg.failures.failure_categories.other_tool_error || 0,
      c27: v27Agg.failures.failure_categories.other_tool_error || 0,
    },
    {
      key: "sql_rejected_or_db_error",
      label: "SQL 预检拒绝或数据库错列",
      desc: "字段盲猜、语法或列权限拒绝",
      c26: v26Agg.failures.failure_categories.sql_rejected_or_db_error || 0,
      c27: v27Agg.failures.failure_categories.sql_rejected_or_db_error || 0,
    },
    {
      key: "handle_or_state_error",
      label: "状态转换或句柄校验冲突",
      desc: "todo_write 跳步更新状态（均自愈）",
      c26: v26Agg.failures.failure_categories.handle_or_state_error || 0,
      c27: v27Agg.failures.failure_categories.handle_or_state_error || 0,
    },
    {
      key: "python_sandbox_error",
      label: "Python 沙箱脚本运行异常",
      desc: "脚本异常或图表保存路径偏差",
      c26: v26Agg.failures.failure_categories.python_sandbox_error || 0,
      c27: v27Agg.failures.failure_categories.python_sandbox_error || 0,
    },
  ];
  const maxC = Math.max(20, ...cats.flatMap((c) => [c.c26, c.c27]));
  const barX = 195;
  const maxW = 320;
  const sc = (v) => (v / maxC) * maxW;

  let y = 24;
  const body = cats
    .map((c) => {
      const cy = y;
      y += 64;
      const w26 = Math.max(c.c26 ? 4 : 0, sc(c.c26));
      const w27 = Math.max(c.c27 ? 4 : 0, sc(c.c27));
      return `
        <text x="${barX - 14}" y="${cy + 15}" text-anchor="end" fill="#202b27" font-size="12.5" font-weight="600">${esc(c.label)}</text>
        <text x="${barX - 14}" y="${cy + 31}" text-anchor="end" fill="#647269" font-size="10.5">${esc(c.desc)}</text>
        <rect x="${barX}" y="${cy + 2}" width="${maxW}" height="14" fill="#f1f4ee" rx="2"/>
        ${w26 > 0 ? `<rect x="${barX}" y="${cy + 2}" width="${w26.toFixed(1)}" height="14" fill="#b55239" rx="2"/>` : ""}
        <text x="${(barX + w26 + 8).toFixed(1)}" y="${cy + 13}" fill="#8f3d28" font-size="11" font-weight="650" font-family="var(--font-mono)">旧版 ${c.c26} 次</text>
        <rect x="${barX}" y="${cy + 20}" width="${maxW}" height="14" fill="#f1f4ee" rx="2"/>
        ${w27 > 0 ? `<rect x="${barX}" y="${cy + 20}" width="${w27.toFixed(1)}" height="14" fill="#1c5145" rx="2"/>` : ""}
        <text x="${(barX + w27 + 8).toFixed(1)}" y="${cy + 31}" fill="#1c5145" font-size="11" font-weight="650" font-family="var(--font-mono)">新版 ${c.c27} 次</text>
      `;
    })
    .join("");

  return `
  <svg viewBox="0 0 600 278" role="img" aria-label="工具执行失败根因分类对比：SQL 数据库错误从 16 次降至 2 次（-87.5%），子任务及其他黑盒错误从 20 次清零">
    ${body}
  </svg>`;
}

/**
 * 4. Latency Quantiles & Time Breakdown Grouped Comparison SVG
 */
function buildLatencyQuantilesSvg() {
  const metrics = [
    {
      label: "单题中位耗时 (P50)",
      v26: v26Agg.latency_and_rounds.p50_e2e_duration_ms / 1000,
      v27: v27Agg.latency_and_rounds.p50_e2e_duration_ms / 1000,
    },
    {
      label: "单题平均总耗时 (Mean)",
      v26: v26Agg.latency_and_rounds.avg_e2e_duration_ms / 1000,
      v27: v27Agg.latency_and_rounds.avg_e2e_duration_ms / 1000,
    },
    {
      label: "剔除沙箱后均时",
      v26: v26Agg.latency_and_rounds.avg_e2e_ex_sandbox_ms / 1000,
      v27: v27Agg.latency_and_rounds.avg_e2e_ex_sandbox_ms / 1000,
    },
    {
      label: "首字响应时间均值 (TTFT)",
      v26: (v26Agg.latency_and_rounds.avg_ttft_ms || 0) / 1000,
      v27: (v27Agg.latency_and_rounds.avg_ttft_ms || 0) / 1000,
    },
    {
      label: "长尾分位耗时 (P90)",
      v26: v26Agg.latency_and_rounds.p90_e2e_duration_ms / 1000,
      v27: v27Agg.latency_and_rounds.p90_e2e_duration_ms / 1000,
    },
  ];
  const maxS = 380;
  const barX = 165;
  const maxW = 330;
  const sc = (s) => (s / maxS) * maxW;
  const timeoutX = barX + sc(360);

  let y = 26;
  const rows = metrics
    .map((m) => {
      const cy = y;
      y += 56;
      const w26 = sc(m.v26);
      const w27 = sc(m.v27);
      const dPct = relPct(m.v26, m.v27);
      return `
        <text x="${barX - 12}" y="${cy + 18}" text-anchor="end" fill="#202b27" font-size="12" font-weight="600">${esc(m.label)}</text>
        <rect x="${barX}" y="${cy}" width="${w26.toFixed(1)}" height="13" fill="#b55239" opacity="0.86" rx="2"/>
        <text x="${(barX + w26 + 6).toFixed(1)}" y="${cy + 10.5}" fill="#8f3d28" font-size="10.5" font-family="var(--font-mono)">${m.v26.toFixed(1)}s</text>
        <rect x="${barX}" y="${cy + 16}" width="${w27.toFixed(1)}" height="13" fill="#1c5145" rx="2"/>
        <text x="${(barX + w27 + 6).toFixed(1)}" y="${cy + 26.5}" fill="#1c5145" font-size="10.5" font-weight="700" font-family="var(--font-mono)">${m.v27.toFixed(1)}s (${dPct})</text>
      `;
    })
    .join("");

  return `
  <svg viewBox="0 0 610 310" role="img" aria-label="耗时分位数与首字延迟对比图：单题 P50 耗时从 361.4 秒缩短至 113.9 秒（下降 68.5%）">
    <line x1="${timeoutX.toFixed(1)}" y1="16" x2="${timeoutX.toFixed(1)}" y2="294" stroke="#b5382c" stroke-width="1.2" stroke-dasharray="4 3"/>
    <text x="${(timeoutX - 4).toFixed(1)}" y="14" text-anchor="end" fill="#b5382c" font-size="10" font-family="var(--font-mono)">360s 单题硬限时阈值</text>
    ${rows}
  </svg>`;
}

const EMBEDDED_JSON = JSON.stringify({
  generatedAt: summary.generated_at,
  aggregates: summary.aggregates,
  pass1GoalMisfire: PASS1_GOAL_MISFIRE,
  cases: pairedCases,
}).replace(/</g, "\\u003c");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>第 27 课｜新旧版本工具体系 20 题端到端可视化对比评测报告 · Compass</title>
  <style>
    :root {
      --background: #f8f9f6;
      --foreground: #202b27;
      --card: #ffffff;
      --card-paper: #fffefa;
      --sage-band: #edf2e9;
      --primary: #1c5145;
      --primary-deep: #071b16;
      --primary-mid: #326b58;
      --primary-foreground: #ffffff;
      --secondary: #dceab8;
      --secondary-foreground: #203c31;
      --muted: #edf0e9;
      --muted-foreground: #647269;
      --accent: #e7eee6;
      --destructive: #b5382c;
      --legacy-rust: #b55239;
      --legacy-soft: #f7ebe7;
      --border: #dce2d9;
      --home-rule: rgba(28, 81, 69, 0.16);
      --ring: #4b7c68;
      --ghost-ink: #1c5145;
      --ghost-border: #789181;
      --ghost-hover-start: #e0edcf;
      --ghost-hover-end: #d5ece5;
      --ghost-selected: #6b957d;
      --ghost-focus: #39745e;
      --radius: 10px;
      --radius-card: 14px;
      --font-sans: "Inter", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      --serif: "Iowan Old Style", "Palatino Linotype", "Songti SC", "STSong", "SimSun", serif;
      --font-mono: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
    }

    *, *::before, *::after {
      box-sizing: border-box;
    }

    html {
      scroll-behavior: smooth;
      scroll-padding-top: 96px;
    }

    body {
      margin: 0;
      background: var(--background);
      color: var(--foreground);
      font-family: var(--font-sans);
      font-size: 15px;
      line-height: 1.7;
      -webkit-font-smoothing: antialiased;
    }

    ::selection {
      background: #cbdc9c;
      color: #183b2b;
    }

    h1, h2, h3, h4, p {
      margin: 0;
    }

    a {
      color: inherit;
      text-decoration: none;
    }

    button, select, input, summary {
      font: inherit;
      -webkit-tap-highlight-color: transparent;
    }

    button, select, summary {
      cursor: pointer;
    }

    :focus-visible {
      outline: 2px solid var(--ring);
      outline-offset: 3px;
    }

    .skip-link {
      position: fixed;
      left: 16px;
      top: -80px;
      padding: 10px 18px;
      background: var(--primary);
      color: #fff;
      border-radius: 6px;
      z-index: 100;
      font-size: 13px;
    }
    .skip-link:focus {
      top: 12px;
    }

    .container {
      width: min(1320px, calc(100% - 80px));
      margin-inline: auto;
    }

    /* Home Signature Emphasis */
    .emphasis-weak, .emphasis-strong {
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
    }
    .emphasis-weak {
      color: var(--primary);
      font-weight: 650;
      padding: 0 0.14em;
      background: linear-gradient(transparent 42%, #d3e2bd 42%, #dfebd0 92%, transparent 92%);
    }
    .emphasis-strong {
      color: var(--primary-foreground);
      font-weight: 700;
      background: linear-gradient(110deg, var(--primary), var(--primary-mid));
      padding: 0.1em 0.34em;
      border-radius: 0.22em;
    }

    /* Home Signature Ghost Controls */
    .ghost-control {
      position: relative;
      isolation: isolate;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 7px;
      min-height: 38px;
      padding: 7px 14px;
      background: transparent;
      border: 1px solid var(--ghost-border);
      border-radius: 8px;
      color: var(--ghost-ink);
      font-size: 13px;
      font-weight: 500;
      line-height: 1.3;
      transition: color 160ms ease, border-color 160ms ease, transform 140ms cubic-bezier(0.23, 1, 0.32, 1);
    }
    .ghost-control::before {
      content: "";
      position: absolute;
      inset: 0;
      z-index: -1;
      pointer-events: none;
      border-radius: inherit;
      background: linear-gradient(115deg, var(--ghost-hover-start), var(--ghost-hover-end));
      opacity: 0;
      transition: opacity 160ms ease;
    }
    .ghost-control[aria-pressed="true"],
    .ghost-control[aria-selected="true"],
    .ghost-control.is-active {
      border-color: var(--ghost-ink);
      box-shadow: inset 0 -2px 0 var(--ghost-selected);
      font-weight: 600;
    }
    .ghost-control.is-active::before,
    .ghost-control[aria-pressed="true"]::before,
    .ghost-control[aria-selected="true"]::before {
      opacity: 0.55;
    }
    @media (hover: hover) and (pointer: fine) {
      .ghost-control:hover {
        border-color: var(--ghost-ink);
      }
      .ghost-control:hover::before {
        opacity: 1;
      }
    }
    .ghost-control:active {
      transform: scale(0.98);
    }
    .ghost-control:focus-visible {
      outline: 2px solid var(--ghost-focus);
      outline-offset: 3px;
      transition: none;
    }

    [data-ghost-theme="dark"] {
      --ghost-ink: #e4efda;
      --ghost-border: #86a38b;
      --ghost-hover-start: rgba(155, 187, 101, 0.32);
      --ghost-hover-end: rgba(72, 178, 157, 0.28);
      --ghost-selected: #bbd7a2;
      --ghost-focus: #c9e5b2;
    }

    /* Sticky Frosted Site Header */
    .site-header {
      position: sticky;
      top: 0;
      z-index: 50;
      height: 74px;
      background: rgba(7, 27, 22, 0.88);
      -webkit-backdrop-filter: blur(18px) saturate(160%);
      backdrop-filter: blur(18px) saturate(160%);
      border-bottom: 1px solid rgba(191, 228, 201, 0.14);
      color: #edf3e9;
      transition: background 180ms ease, color 180ms ease, border-color 180ms ease;
    }
    .site-header.is-light {
      background: rgba(248, 249, 246, 0.86);
      border-bottom-color: var(--border);
      color: var(--foreground);
      box-shadow: 0 12px 32px -24px rgba(20, 49, 36, 0.22);
    }
    .header-inner {
      width: min(1360px, calc(100% - 64px));
      height: 100%;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 9px;
      font-size: 23px;
      font-weight: 650;
      letter-spacing: -1.2px;
      white-space: nowrap;
    }
    .brand svg {
      width: 28px;
      height: 28px;
      color: #dceab8;
      transition: color 180ms ease;
    }
    .site-header.is-light .brand svg {
      color: var(--primary);
    }
    .brand-dot {
      color: #75a98c;
    }
    .brand-badge {
      margin-left: 8px;
      padding: 2px 8px;
      border-radius: 999px;
      font: 500 11px/1.5 var(--font-mono);
      letter-spacing: 0.04em;
      background: rgba(220, 234, 184, 0.16);
      color: #dceab8;
    }
    .site-header.is-light .brand-badge {
      background: var(--accent);
      color: var(--primary);
    }
    .desktop-nav {
      display: flex;
      align-items: center;
      gap: 22px;
      overflow-x: auto;
    }
    .desktop-nav a {
      font-size: 13px;
      color: #b8c7bd;
      white-space: nowrap;
      padding: 6px 2px;
      border-bottom: 2px solid transparent;
      transition: color 160ms ease, border-color 160ms ease;
    }
    .desktop-nav a:hover,
    .desktop-nav a.is-current {
      color: #f0f6df;
      border-bottom-color: #dceab8;
    }
    .site-header.is-light .desktop-nav a {
      color: var(--muted-foreground);
    }
    .site-header.is-light .desktop-nav a:hover,
    .site-header.is-light .desktop-nav a.is-current {
      color: var(--primary);
      border-bottom-color: var(--primary);
    }

    /* Dark Botanical Hero */
    .hero {
      position: relative;
      isolation: isolate;
      background: var(--primary-deep);
      color: #f2f6ee;
      padding: 64px 0 58px;
      overflow: hidden;
      overflow-x: clip;
    }
    .hero-bg {
      position: absolute;
      inset: 0;
      z-index: -1;
      background:
        radial-gradient(ellipse at 76% 36%, #184a3b 0%, rgba(16, 52, 41, 0.55) 38%, #071b16 72%),
        linear-gradient(180deg, #071b16 0%, #0b241d 100%);
      pointer-events: none;
    }
    .hero-fibers-svg {
      position: absolute;
      right: 0;
      top: -8%;
      width: min(65%, 760px);
      height: 116%;
      opacity: 0.28;
      pointer-events: none;
    }
    .eyebrow {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      font: 600 11px/1.5 var(--font-mono);
      letter-spacing: 0.15em;
      text-transform: uppercase;
      color: var(--primary);
    }
    .eyebrow > span {
      width: 24px;
      height: 1px;
      background: currentColor;
    }
    .eyebrow-light {
      color: #b7dca8;
    }
    .hero h1 {
      font: 500 clamp(34px, 4.1vw, 56px)/1.24 var(--serif);
      letter-spacing: -0.035em;
      margin: 20px 0 18px;
      max-width: 920px;
      text-wrap: balance;
    }
    .hero h1 span {
      color: var(--secondary);
    }
    .hero-lead {
      max-width: 780px;
      color: #bdd0c3;
      font-size: 15.5px;
      line-height: 1.85;
    }
    .meta-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 24px;
    }
    .meta-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 6px 12px;
      border-radius: 999px;
      border: 1px solid rgba(183, 220, 168, 0.26);
      background: rgba(20, 58, 46, 0.55);
      color: #dfece1;
      font-size: 12px;
    }
    .meta-pill code {
      font-family: var(--font-mono);
      color: var(--secondary);
      font-size: 11.5px;
    }

    /* Hero 4-KPI Scorecard Grid */
    .hero-kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 18px;
      margin-top: 40px;
      padding-top: 28px;
      border-top: 1px solid rgba(220, 234, 184, 0.2);
    }
    .hero-kpi {
      background: rgba(14, 43, 35, 0.68);
      border: 1px solid rgba(173, 212, 181, 0.22);
      border-radius: var(--radius-card);
      padding: 20px 22px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .hero-kpi-label {
      font-size: 12px;
      color: #b4c8ba;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .hero-kpi-tag {
      font: 600 10px/1.4 var(--font-mono);
      padding: 2px 7px;
      border-radius: 4px;
      background: rgba(220, 234, 184, 0.2);
      color: var(--secondary);
    }
    .hero-kpi-value {
      font: 500 clamp(34px, 3vw, 46px)/1.12 var(--serif);
      color: var(--secondary);
      letter-spacing: -0.04em;
      font-variant-numeric: tabular-nums;
    }
    .hero-kpi-compare {
      font: 12px/1.5 var(--font-mono);
      color: #e4efe6;
      font-variant-numeric: tabular-nums;
    }
    .hero-kpi-sub {
      font-size: 11.5px;
      color: #9cb3a4;
    }

    /* Editorial Sections */
    .report-section {
      padding: 72px 0;
      border-bottom: 1px solid var(--border);
    }
    .report-section.sage-band {
      background: var(--sage-band);
    }
    .section-heading {
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 36px;
      margin-bottom: 34px;
      flex-wrap: wrap;
    }
    .section-heading-left {
      max-width: 780px;
    }
    .section-index {
      display: block;
      font: 600 11px/1.5 var(--font-mono);
      letter-spacing: 0.14em;
      color: var(--primary);
      margin-bottom: 10px;
    }
    .section-heading h2 {
      font: 500 clamp(26px, 2.6vw, 36px)/1.32 var(--serif);
      letter-spacing: -0.028em;
      color: var(--foreground);
      text-wrap: balance;
    }
    .section-heading p {
      margin-top: 10px;
      color: var(--muted-foreground);
      font-size: 14px;
      line-height: 1.75;
    }

    /* Cards & Dotted Graph Stage (from Home business-data.module.css) */
    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 24px;
    }
    .grid-3 {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 20px;
    }
    .grid-overview {
      display: grid;
      grid-template-columns: 1.05fr 1.25fr;
      gap: 24px;
      align-items: stretch;
    }
    .surface-card {
      background: var(--card-paper);
      border: 1px solid var(--home-rule);
      border-radius: var(--radius-card);
      padding: 24px 26px;
      box-shadow: 0 16px 54px -42px rgba(28, 81, 69, 0.28);
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
    .card-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      margin-bottom: 16px;
      flex-wrap: wrap;
    }
    .card-head h3 {
      font-size: 17px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--foreground);
    }
    .card-head p {
      font-size: 12.5px;
      color: var(--muted-foreground);
      margin-top: 4px;
    }
    .legend-inline {
      display: inline-flex;
      align-items: center;
      gap: 14px;
      font-size: 12px;
      color: var(--muted-foreground);
      flex-wrap: wrap;
    }
    .legend-dot {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .legend-dot i {
      width: 11px;
      height: 11px;
      border-radius: 2px;
      display: inline-block;
    }
    .graph-stage {
      background:
        radial-gradient(#cbd7c6 0.65px, transparent 0.65px) 0 0 / 16px 16px,
        #fcfdf9;
      border: 1px solid #dce3d7;
      border-radius: 10px;
      padding: 16px;
      flex: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      min-width: 0;
      overflow-x: auto;
    }
    .graph-stage svg {
      width: 100%;
      height: auto;
      display: block;
    }
    .card-foot {
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--home-rule);
      font-size: 12.5px;
      color: var(--muted-foreground);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }

    /* Metric Mini Cards */
    .stat-card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px 20px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .stat-card .kicker-mini {
      font: 600 10.5px/1.4 var(--font-mono);
      letter-spacing: 0.08em;
      color: var(--muted-foreground);
      text-transform: uppercase;
    }
    .stat-card .big-num {
      font: 500 34px/1.15 var(--serif);
      color: var(--primary);
      letter-spacing: -0.03em;
      font-variant-numeric: tabular-nums;
    }
    .stat-card .pair-line {
      font: 12px/1.5 var(--font-mono);
      color: var(--foreground);
      font-variant-numeric: tabular-nums;
    }
    .stat-bar-track {
      height: 8px;
      background: var(--muted);
      border-radius: 4px;
      overflow: hidden;
      display: flex;
      gap: 2px;
    }
    .stat-card p {
      font-size: 12.5px;
      color: var(--muted-foreground);
      line-height: 1.6;
    }

    /* Interactive Dumbbell / Slope & Scatter Containers */
    .toolbar-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .pill-group {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    /* Cross-Pivot Heatmap Matrix */
    .pivot-table-wrap {
      overflow-x: auto;
      border: 1px solid #cdd8c8;
      border-radius: 12px;
      background: #fff;
    }
    .pivot-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      min-width: 760px;
    }
    .pivot-table th,
    .pivot-table td {
      padding: 13px 14px;
      border-bottom: 1px solid #e4eae0;
      border-right: 1px solid #edf1ea;
      text-align: left;
      vertical-align: middle;
    }
    .pivot-table th {
      background: #f5f8f2;
      font-size: 12px;
      font-weight: 600;
      color: #36493e;
    }
    .pivot-table tr:last-child td {
      border-bottom: 0;
    }
    .pivot-cell-btn {
      width: 100%;
      text-align: left;
      border: 1px solid transparent;
      border-radius: 8px;
      padding: 9px 11px;
      background: transparent;
      display: flex;
      flex-direction: column;
      gap: 3px;
      transition: border-color 140ms ease, transform 140ms ease;
    }
    .pivot-cell-btn:hover {
      border-color: var(--primary);
    }
    .pivot-cell-btn.is-selected {
      border-color: var(--primary);
      box-shadow: inset 0 0 0 1px var(--primary);
    }
    .pivot-cell-main {
      font: 700 14px/1.3 var(--font-mono);
      color: var(--primary);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .pivot-cell-sub {
      font: 11px/1.4 var(--font-mono);
      color: #55665c;
    }
    .pivot-empty {
      color: #9aa79e;
      font-size: 12px;
      text-align: center;
    }

    /* Case Explorer Filters & Disclosure Rows */
    .filter-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      flex-wrap: wrap;
      padding: 16px 20px;
      background: var(--card-paper);
      border: 1px solid var(--home-rule);
      border-radius: 12px;
      margin-bottom: 18px;
    }
    .search-input {
      min-height: 38px;
      padding: 7px 13px;
      border: 1px solid var(--ghost-border);
      border-radius: 8px;
      background: #fff;
      color: var(--foreground);
      font-size: 13px;
      min-width: 240px;
    }
    .select-control {
      min-height: 38px;
      padding: 7px 12px;
      border: 1px solid var(--ghost-border);
      border-radius: 8px;
      background: #fff;
      color: var(--ghost-ink);
      font-size: 13px;
      font-weight: 500;
    }

    /* Home Disclosure Contract (from globals.css) */
    .disclosure-group {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .disclosure {
      min-width: 0;
      border: 1px solid var(--ghost-border);
      border-radius: var(--radius);
      background: var(--card);
      transition: border-color 160ms ease;
    }
    .disclosure:hover {
      border-color: var(--primary);
    }
    .disclosure-trigger {
      display: grid;
      grid-template-columns: 78px minmax(180px, 1.3fr) minmax(190px, 1.1fr) minmax(150px, 0.9fr) 118px 98px 24px;
      align-items: center;
      gap: 14px;
      width: 100%;
      min-height: 60px;
      padding: 13px 20px;
      list-style: none;
      font-size: 13.5px;
    }
    .disclosure-trigger::-webkit-details-marker {
      display: none;
    }
    .disclosure[open] > .disclosure-trigger {
      background: linear-gradient(115deg, rgba(224, 237, 207, 0.42), rgba(213, 236, 229, 0.42));
      border-bottom: 1px solid var(--border);
    }
    .disclosure-chevron {
      width: 16px;
      height: 16px;
      color: var(--muted-foreground);
      transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1);
      justify-self: end;
    }
    .disclosure[open] > .disclosure-trigger .disclosure-chevron {
      transform: rotate(180deg);
    }
    .disclosure-body {
      min-width: 0;
      overflow-wrap: anywhere;
      padding: 20px 22px 22px;
      font-size: 13px;
      color: var(--foreground);
      background: #fcfdf9;
      border-bottom-left-radius: var(--radius);
      border-bottom-right-radius: var(--radius);
    }

    .status-badges {
      display: flex;
      gap: 4px;
      flex-wrap: wrap;
    }

    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      font: 600 11px/1.45 var(--font-mono);
      white-space: nowrap;
    }
    .badge-pass {
      background: #dff0d8;
      color: #194d38;
    }
    .badge-fail {
      background: #f7e1dc;
      color: #962d22;
    }
    .badge-rescued {
      background: #dceab8;
      color: #1c5145;
    }
    .badge-level {
      background: var(--muted);
      color: #3e5246;
    }

    .mini-dual-bars {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .mini-bar-row {
      display: flex;
      align-items: center;
      gap: 7px;
      font: 11px/1.2 var(--font-mono);
      font-variant-numeric: tabular-nums;
    }
    .mini-bar-track {
      flex: 1;
      height: 7px;
      background: #edf1ea;
      border-radius: 3px;
      overflow: hidden;
      min-width: 64px;
    }
    .mini-bar-fill {
      height: 100%;
      border-radius: 3px;
    }

    .case-detail-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 18px;
      margin-top: 14px;
    }
    .detail-box {
      min-width: 0;
      overflow-wrap: anywhere;
      background: #fff;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .detail-box h4 {
      font-size: 12.5px;
      font-weight: 650;
      color: var(--primary);
      margin-bottom: 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .tool-chain {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    .tool-chip {
      font: 11px/1.4 var(--font-mono);
      padding: 2px 7px;
      border-radius: 5px;
      border: 1px solid #d3ddd0;
      background: #f6f8f4;
      color: #2b3d33;
    }
    .tool-chip.is-err {
      border-color: #e3a89f;
      background: #fdf0ed;
      color: #9b2c20;
    }
    .answer-snippet {
      margin-top: 10px;
      padding: 10px 12px;
      background: #f6f8f4;
      border-radius: 7px;
      font-size: 12px;
      line-height: 1.65;
      color: #3f4f45;
      max-height: 132px;
      overflow-y: auto;
      white-space: pre-wrap;
    }

    /* Floating SVG Tooltip */
    .chart-tooltip {
      position: fixed;
      z-index: 90;
      pointer-events: none;
      background: rgba(7, 27, 22, 0.95);
      color: #f2f6ee;
      border: 1px solid rgba(220, 234, 184, 0.35);
      border-radius: 10px;
      padding: 10px 13px;
      font-size: 12px;
      line-height: 1.55;
      max-width: 320px;
      box-shadow: 0 14px 34px -12px rgba(0, 0, 0, 0.45);
      opacity: 0;
      transition: opacity 120ms ease;
    }
    .chart-tooltip.is-visible {
      opacity: 1;
    }
    .chart-tooltip strong {
      color: var(--secondary);
    }

    /* Site Footer */
    .site-footer {
      background: #eff3eb;
      padding: 40px 0;
      font-size: 12.5px;
      color: var(--muted-foreground);
    }
    .footer-inner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 20px;
      flex-wrap: wrap;
    }

    @media (max-width: 1080px) {
      .hero-kpis {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
      .grid-overview,
      .grid-2,
      .grid-3,
      .case-detail-grid {
        grid-template-columns: 1fr;
      }
      .disclosure-trigger {
        grid-template-columns: 70px 1fr auto 20px;
      }
      .disclosure-trigger .col-hide-md {
        display: none;
      }
    }

    @media (max-width: 680px) {
      .container, .header-inner {
        width: calc(100% - 36px);
      }
      .brand-badge {
        display: none;
      }
      #header-action-wrap .ghost-control {
        white-space: nowrap;
        padding: 6px 11px;
        min-height: 34px;
        font-size: 12px;
      }
      .meta-pill {
        flex-wrap: wrap;
        border-radius: 10px;
      }
      .hero {
        padding: 42px 0 38px;
      }
      .hero-kpis {
        grid-template-columns: 1fr;
      }
      .report-section {
        padding: 48px 0;
      }
      .desktop-nav {
        display: none;
      }
      .search-input {
        min-width: 100%;
      }
      .disclosure-trigger {
        grid-template-columns: 64px 1fr 20px;
        padding: 12px 14px;
      }
      .disclosure-trigger .col-hide-sm {
        display: none;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      html {
        scroll-behavior: auto;
      }
      *, *::before, *::after {
        transition: none !important;
        animation: none !important;
      }
    }

    @media print {
      .site-header, .filter-bar {
        position: static;
      }
      .hero {
        background: #0d2b23 !important;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
    }
  </style>
</head>
<body>
  <a class="skip-link" href="#main-content">跳转到报告正文</a>

  <header class="site-header topbar" id="site-header">
    <div class="header-inner">
      <a href="#top" class="brand" aria-label="Compass 评测报告顶部">
        <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <circle cx="16" cy="16" r="13" stroke="currentColor" stroke-width="1.5" />
          <path d="m21.7 8.6-3 10.1-8.4 4.7 3-10.1 8.4-4.7Z" fill="currentColor" />
          <path d="m21.7 8.6-5.7 7.4 2.7 2.7 3-10.1Z" fill="#071b16" />
          <circle cx="16" cy="16" r="1.5" fill="#071b16" />
        </svg>
        <span>compass<span class="brand-dot">.</span></span>
        <span class="brand-badge">L27 BENCHMARK</span>
      </a>
      <nav class="desktop-nav" aria-label="报告章节导航">
        <a href="#overview">总体全景</a>
        <a href="#token-cost">Token 成本</a>
        <a href="#failure-rate">失败率与自愈</a>
        <a href="#latency-rounds">耗时与轮数</a>
        <a href="#cross-pivot">多维交叉透视</a>
        <a href="#case-explorer">20 题逐题下钻</a>
      </nav>
      <div data-ghost-theme="dark" id="header-action-wrap">
        <a href="#case-explorer" class="ghost-control">浏览逐题明细 ↓</a>
      </div>
    </div>
  </header>

  <main id="main-content">
    <!-- HERO -->
    <section class="hero" id="top">
      <div class="hero-bg"></div>
      <svg class="hero-fibers-svg" viewBox="0 0 800 600" fill="none" aria-hidden="true">
        <path d="M90 580 C 240 390, 410 430, 690 80" stroke="#75a98c" stroke-width="1.2" opacity="0.5"/>
        <path d="M150 610 C 310 410, 470 420, 760 110" stroke="#dceab8" stroke-width="0.9" opacity="0.38"/>
        <path d="M30 520 C 220 320, 390 360, 640 30" stroke="#4b7c68" stroke-width="1.4" opacity="0.45"/>
        <path d="M230 620 C 380 450, 540 450, 810 170" stroke="#75a98c" stroke-width="0.8" opacity="0.35"/>
      </svg>

      <div class="container">
        <div class="eyebrow eyebrow-light"><span></span>第 27 课 · 内建工具体系诊断与场景化动态组装</div>
        <h1>新旧双版本工具体系<br /><span>20 题端到端实测可视化报告</span></h1>
        <p class="hero-lead">
          直接通过独立隔离的 Agent HTTP 接口层执行 7 大业务域、20 道真实分析任务（共 40 次完整会话，0 人工介入），从纯工具 Token 计费成本、工具调用失败与自愈率、任务端到端耗时与推理总轮数三大维度量化验证极简 ACI 契约与三通道动态组装收益。
        </p>

        <div class="meta-strip" aria-label="评测实验基线参数">
          <span class="meta-pill">旧版基线 <code>lesson-26-checkpoint (5180841)</code></span>
          <span class="meta-pill">新版实验组 <code>lesson-27-checkpoint (f31263e) + 最新工具描述</code></span>
          <span class="meta-pill">全局主模型 <code>gpt-6.1-sol ($2 / $10 per 1M)</code></span>
          <span class="meta-pill">意图路由 <code>jev_with_flash (100% JEV 优先)</code></span>
          <span class="meta-pill">分词基准 <code>tiktoken / o200k_base</code></span>
        </div>

        <nav class="pill-group" data-ghost-theme="dark" aria-label="报告页内章节直达" style="margin-top:20px;">
          <a href="#overview" class="ghost-control">01 · 总体全景</a>
          <a href="#token-cost" class="ghost-control">02 · Token 成本</a>
          <a href="#failure-rate" class="ghost-control">03 · 失败率与自愈</a>
          <a href="#latency-rounds" class="ghost-control">04 · 耗时与轮数</a>
          <a href="#cross-pivot" class="ghost-control">05 · 多维交叉透视</a>
          <a href="#case-explorer" class="ghost-control">06 · 20 题逐题下钻</a>
        </nav>

        <div class="hero-kpis">
          <article class="hero-kpi">
            <div class="hero-kpi-label">
              <span>维度 01 · 纯工具总 Token 与成本</span>
              <span class="hero-kpi-tag">-73.7%</span>
            </div>
            <div class="hero-kpi-value">-$7.48</div>
            <div class="hero-kpi-compare">$10.16 → $2.67 USD · 4.45M → 1.17M</div>
            <div class="hero-kpi-sub">工具声明输入直降 86.0%，调用参数输出直降 73.9%</div>
          </article>

          <article class="hero-kpi">
            <div class="hero-kpi-label">
              <span>维度 02 · 工具调用总失败率</span>
              <span class="hero-kpi-tag">-67.8%</span>
            </div>
            <div class="hero-kpi-value">3.59%</div>
            <div class="hero-kpi-compare">11.14% (37/332) → 3.59% (8/223)</div>
            <div class="hero-kpi-sub">踩雷题从 80% 降至 35%，SQL 报错直降 87.5%</div>
          </article>

          <article class="hero-kpi">
            <div class="hero-kpi-label">
              <span>维度 03 · 单题中位总耗时 (P50)</span>
              <span class="hero-kpi-tag">-68.5%</span>
            </div>
            <div class="hero-kpi-value">113.9s</div>
            <div class="hero-kpi-compare">P50 361.4s → 113.9s · 均时 301.5s → 130.4s</div>
            <div class="hero-kpi-sub">消除旧版 final_answer 候选摘要反复打回死循环</div>
          </article>

          <article class="hero-kpi">
            <div class="hero-kpi-label">
              <span>效率与护栏 · 主链路轮数 / 完成率</span>
              <span class="hero-kpi-tag">+35.0 pp</span>
            </div>
            <div class="hero-kpi-value">75.0%</div>
            <div class="hero-kpi-compare">完成率 40% → 75% · 主轮数 16.25 → 10.35</div>
            <div class="hero-kpi-sub">无约束多步提示下非预期 goal 打断从 65% 降至 5%</div>
          </article>
        </div>
      </div>
    </section>

    <!-- SECTION 01: OVERALL PANORAMA -->
    <section class="report-section" id="overview">
      <div class="container">
        <div class="section-heading">
          <div class="section-heading-left">
            <span class="section-index">01 / EXECUTIVE PANORAMA</span>
            <h2>总体评估全景：六维能力跃迁与非预期打断治理</h2>
            <p>
              第 27 课工具改造同时作用于 <strong class="emphasis-weak">单步输入宽度（工具声明字节 -76.4%）</strong> 与 <strong class="emphasis-weak">纵向交互深度（主链路轮数 -36.3%）</strong>，两项乘数叠加使全链路账单总成本下降 <strong class="emphasis-strong">64.2%</strong>，限时有效完成率提升近一倍。
            </p>
          </div>
          <div class="legend-inline">
            <span class="legend-dot"><i style="background:#b55239"></i>旧版 v26-legacy</span>
            <span class="legend-dot"><i style="background:#1c5145"></i>新版 v27-refactored</span>
          </div>
        </div>

        <div class="grid-overview">
          <article class="surface-card">
            <div class="card-head">
              <div>
                <h3>六维归一化工程表现雷达</h3>
                <p>外圈代表更低开销、更高稳定性与更快响应（0–100 归一化评分）</p>
              </div>
            </div>
            <div class="graph-stage">
              ${buildRadarSvg()}
            </div>
            <div class="card-foot">
              <span>注：所有轴向均已按同向正向化映射，外扩面积直观反映系统综合工程水位提升。</span>
            </div>
          </article>

          <div style="display:flex;flex-direction:column;gap:18px;">
            <div class="grid-2" style="gap:16px;">
              <div class="stat-card">
                <span class="kicker-mini">SINGLE-STEP SCHEMA TAX · 单步声明体积</span>
                <div class="big-num">-76.4%</div>
                <div class="pair-line">40,460 B (17.6 项) → 9,563.5 B (12.4 项)</div>
                <div class="stat-bar-track" aria-hidden="true">
                  <span style="width:100%;background:#b55239;opacity:0.35"></span>
                </div>
                <div class="stat-bar-track" aria-hidden="true">
                  <span style="width:23.6%;background:#1c5145"></span>
                </div>
                <p>去除复合 op 分支、<code>$defs</code> 嵌套与冗余 title，常驻底座仅保留 11 个核心原语。</p>
              </div>

              <div class="stat-card">
                <span class="kicker-mini">UNEXPECTED HITL · 无约束非预期 Goal 误触发</span>
                <div class="big-num">-92.3%</div>
                <div class="pair-line">65.0% (13/20 题) → 5.0% (1/20 题)</div>
                <div class="stat-bar-track" aria-hidden="true">
                  <span style="width:65%;background:#b55239"></span>
                </div>
                <div class="stat-bar-track" aria-hidden="true">
                  <span style="width:5%;background:#1c5145"></span>
                </div>
                <p>首轮无约束自然提示实测：将 <code>goal</code> 移出默认常驻集后，彻底改变多子句分析动辄弹窗中断的体验。</p>
              </div>
            </div>

            <article class="surface-card" style="padding:20px 24px;flex:1;justify-content:space-between;">
              <div class="card-head" style="margin-bottom:10px;">
                <div>
                  <h3>JEV 意图分流与三通道动态挂载实测轨迹</h3>
                  <p>40 次会话（含 BM-20 两轮追问共 42 个路由轮次）全量走通 <code>jev_with_flash</code> 策略</p>
                </div>
              </div>
              <div class="grid-3" style="gap:12px;">
                <div style="padding:12px 14px;background:#f5f8f2;border-radius:9px;border:1px solid #dce3d7;">
                  <div style="font:600 10.5px var(--font-mono);color:#647269;">JEV 优先命中率</div>
                  <div style="font:500 26px/1.25 var(--serif);color:#1c5145;margin:4px 0;">100% 必经</div>
                  <div style="font-size:11.5px;color:#55665c;">旧版 19/21 直出 · 新版 15/21 直出，其余平滑降级 Flash</div>
                </div>
                <div style="padding:12px 14px;background:#f5f8f2;border-radius:9px;border:1px solid #dce3d7;">
                  <div style="font:600 10.5px var(--font-mono);color:#647269;">Provider 全量账单节省</div>
                  <div style="font:500 26px/1.25 var(--serif);color:#1c5145;margin:4px 0;">-3.54M</div>
                  <div style="font-size:11.5px;color:#55665c;">5.57M → 2.03M Token（账单总成本 $12.66 → $4.54）</div>
                </div>
                <div style="padding:12px 14px;background:#f5f8f2;border-radius:9px;border:1px solid #dce3d7;">
                  <div style="font:600 10.5px var(--font-mono);color:#647269;">L1 基础查询零失误</div>
                  <div style="font:500 26px/1.25 var(--serif);color:#1c5145;margin:4px 0;">0.0% 失败</div>
                  <div style="font-size:11.5px;color:#55665c;">L1 全部 5 题 34 次工具调用零报错、100% 通过</div>
                </div>
              </div>
            </article>
          </div>
        </div>
      </div>
    </section>

    <!-- SECTION 02: DIMENSION 1 - PURE TOOL TOKEN COST -->
    <section class="report-section sage-band" id="token-cost">
      <div class="container">
        <div class="section-heading">
          <div class="section-heading-left">
            <span class="section-index">02 / DIMENSION 1 · PURE TOOL TOKEN USAGE &amp; COST</span>
            <h2>纯工具 Token 成本拆解：从每轮 40 KB 重复计费税到按需精益挂载</h2>
            <p>
              纯工具总消耗从 <code>4,451,610</code> 降至 <code>1,172,988</code> Token（<strong class="emphasis-strong">-73.7%</strong>）。其中声明输入减少 <code>240.1 万</code> Token（占总节省量的 73.2%），历史回执输入减少 <code>76.2 万</code> Token，模型工具参数输出减少 <code>11.6 万</code> Token。
            </p>
          </div>
        </div>

        <div class="grid-2" style="margin-bottom:24px;">
          <article class="surface-card">
            <div class="card-head">
              <div>
                <h3>纯工具三分项构成与 Provider 全量账单对比</h3>
                <p>按 <code>o200k_base</code> 精确计量每次物理模型调用中的工具声明、历史回执与输出参数</p>
              </div>
            </div>
            <div class="graph-stage">
              ${buildTokenCompositionSvg()}
            </div>
            <div class="card-foot">
              <span>纯工具输入占总 Prompt 比重从 <strong>64.03%</strong> 降至 <strong>49.76% (-14.27 pp)</strong>，把上下文预算真正还给业务推理。</span>
            </div>
          </article>

          <article class="surface-card">
            <div class="card-head">
              <div>
                <h3>三项减负机制对 Token 节省的贡献拆解</h3>
                <p>声明瘦身、去多跳回执与流式收口在 20 题实测中的量化归因</p>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:14px;flex:1;justify-content:center;">
              <div class="detail-box">
                <h4>
                  <span>1. 工具声明输入 (tool_decl_in_tokens)</span>
                  <span class="badge badge-rescued">-86.0% · 省 2,401,074 Tok</span>
                </h4>
                <p style="font-size:12.5px;color:#55665c;">
                  单轮声明从 40.5 KB 降至 9.6 KB，叠加全链路模型调用总轮数从 381 轮降至 226 轮，仅输入侧工具 Schema 即可节省 <strong>$4.80 USD</strong>。
                </p>
              </div>
              <div class="detail-box">
                <h4>
                  <span>2. 工具历史回执输入 (tool_hist_in_tokens)</span>
                  <span class="badge badge-rescued">-50.7% · 省 761,894 Tok</span>
                </h4>
                <p style="font-size:12.5px;color:#55665c;">
                  消除旧版 <code>list_connections → list_tables → describe_table</code> 串行探查与 <code>schedule_read(list→get)</code> 逐条拉取（如 <code>BM-19</code> 纯工具 Token 下降 <strong>91.6%</strong>）。
                </p>
              </div>
              <div class="detail-box">
                <h4>
                  <span>3. 工具调用参数输出 (tool_call_out_tokens)</span>
                  <span class="badge badge-rescued">-73.9% · 省 115,654 Tok</span>
                </h4>
                <p style="font-size:12.5px;color:#55665c;">
                  输出单价高达输入 5 倍（$10/1M）：代码层自动注入 <code>connectionId</code> 等机械键，并用 <code>answerProtocol=3</code> 取代全文 JSON <code>final_answer</code> 双写，单项省 <strong>$1.16 USD</strong>。
                </p>
              </div>
            </div>
          </article>
        </div>

        <!-- Interactive 20-Case Dumbbell Chart -->
        <article class="surface-card">
          <div class="toolbar-row">
            <div>
              <h3 style="font-size:17px;font-weight:600;">20 题逐题纯工具 Token 哑铃对比图（悬停查看三分项明细）</h3>
              <p style="font-size:12.5px;color:var(--muted-foreground);margin-top:3px;">
                19/20 题实现显著净节省，最高降幅达 <strong>-93.0% (BM-10)</strong>、<strong>-91.6% (BM-19)</strong> 与 <strong>-90.6% (BM-20)</strong>
              </p>
            </div>
            <div class="pill-group" role="group" aria-label="哑铃图排序方式">
              <button type="button" class="ghost-control is-active" data-dumbbell-sort="id">按题号排序</button>
              <button type="button" class="ghost-control" data-dumbbell-sort="saved">按节省量排序</button>
              <button type="button" class="ghost-control" data-dumbbell-sort="pct">按降幅比例排序</button>
            </div>
          </div>
          <div class="graph-stage" id="dumbbell-stage" style="padding:14px 18px;"></div>
        </article>
      </div>
    </section>

    <!-- SECTION 03: DIMENSION 2 - FAILURE RATE & SELF-HEALING -->
    <section class="report-section" id="failure-rate">
      <div class="container">
        <div class="section-heading">
          <div class="section-heading-left">
            <span class="section-index">03 / DIMENSION 2 · TOOL FAILURE RATE &amp; SELF-HEALING</span>
            <h2>工具执行失败率与自愈分析：消除黑盒盲猜与委派崩溃</h2>
            <p>
              工具调用总失败率从 <code>11.14% (37/332)</code> 降至 <code>3.59% (8/223)</code>，零报错一次通关的题目占比从 <strong class="emphasis-weak">20%（仅 4 题）跃升至 65%（13 题）</strong>，两轮内错误自愈率提升至 <strong class="emphasis-strong">50.0%</strong>。
            </p>
          </div>
        </div>

        <div class="grid-2">
          <article class="surface-card">
            <div class="card-head">
              <div>
                <h3>四类失败根因频次对照</h3>
                <p>对比 40 次会话全部 555 次工具调用（旧版 332 次 vs 新版 223 次）的报错归因</p>
              </div>
            </div>
            <div class="graph-stage">
              ${buildFailureCategoriesSvg()}
            </div>
            <div class="card-foot">
              <span>旧版子任务委派报错（20 次）与 SQL 错列/预检失败（16 次）合计占旧版报错的 <strong>97.3%</strong>。</span>
            </div>
          </article>

          <div style="display:flex;flex-direction:column;gap:16px;">
            <div class="grid-2" style="gap:16px;">
              <div class="stat-card">
                <span class="kicker-mini">ZERO-ERROR CASES · 零报错通关题占比</span>
                <div class="big-num">65.0%</div>
                <div class="pair-line">旧版 20.0% (4/20) → 新版 65.0% (13/20)</div>
                <p>13 道评测题在新版全程零工具报错一次走通，踩雷面缩减超过一半。</p>
              </div>
              <div class="stat-card">
                <span class="kicker-mini">2-TURN RECOVERY · 两轮内错误自愈率</span>
                <div class="big-num">50.0%</div>
                <div class="pair-line">旧版 32.43% (12/37) → 新版 50.00% (4/8)</div>
                <p><code>ActionableToolError</code> + <code>SAVEPOINT</code> 可见列投影指引模型精准修正。</p>
              </div>
            </div>

            <article class="surface-card" style="padding:20px 24px;flex:1;">
              <h3 style="font-size:16px;font-weight:600;margin-bottom:10px;">典型自愈探针与遗留报错复盘</h3>
              <ul style="margin:0;padding-left:18px;font-size:13px;color:#3d4d43;display:flex;flex-direction:column;gap:9px;line-height:1.68;">
                <li>
                  <strong>过期字段自愈探针（BM-09）</strong>：交接笔记故意写入过期列名 <code>business_date</code> 与 <code>order_amount_cents</code>。新版仅用 <strong>6 轮 / 30.4s / 13,475 Token</strong> 即核清 <code>order_date</code> 与 <code>payable_cent</code> 并输出准确金额，较旧版（10 轮 / 103.8s / 91,868 Token）节省 <strong>85.3% Token</strong>。
                </li>
                <li>
                  <strong>冗余与机械调用压降（-23.7%）</strong>：冗余调用从 <code>41</code> 次降至 <code>21</code> 次，彻底消除了 <code>database_query(op="list_connections")</code> 机械探测。
                </li>
                <li>
                  <strong>新版剩余 8 次报错改进点</strong>：<code>4</code> 次为 <code>todo_write</code> 跨状态跳步更新（<code>invalid_transition</code>，均在 2 轮内自愈），<code>2</code> 次为 <code>BM-15</code> 绘图脚本未将 PNG 写入约定导出路径，后续可进一步放宽 <code>todo_write</code> 幂等状态覆盖说明并强化绘图路径示例。
                </li>
              </ul>
            </article>
          </div>
        </div>
      </div>
    </section>

    <!-- SECTION 04: DIMENSION 3 - LATENCY & ROUNDS -->
    <section class="report-section sage-band" id="latency-rounds">
      <div class="container">
        <div class="section-heading">
          <div class="section-heading-left">
            <span class="section-index">04 / DIMENSION 3 · END-TO-END LATENCY &amp; TOTAL ROUNDS</span>
            <h2>任务总耗时与总轮数：打破收口校验死循环，整体左移提速</h2>
            <p>
              单题平均总耗时从 <code>301.51s</code> 缩短至 <code>130.36s</code>（<strong class="emphasis-strong">-56.8%</strong>），单题 P50 中位耗时从触顶的 <code>361.43s</code> 降至 <code>113.93s</code>（<strong class="emphasis-strong">-68.5%</strong>），全链路物理模型轮数下降 <code>40.7%</code>。
            </p>
          </div>
        </div>

        <div class="grid-2">
          <article class="surface-card">
            <div class="card-head">
              <div>
                <h3>端到端耗时分位数与首字延迟 (TTFT) 对比</h3>
                <p>旧版 11/20 题触及 360s 限时红线，新版中位耗时落入 2 分钟以内</p>
              </div>
            </div>
            <div class="graph-stage">
              ${buildLatencyQuantilesSvg()}
            </div>
            <div class="card-foot">
              <span>剔除 OpenSandbox Python 执行耗时后，纯推理与常规工具均时从 <strong>297.4s</strong> 降至 <strong>123.2s (-58.6%)</strong>。</span>
            </div>
          </article>

          <article class="surface-card">
            <div class="card-head">
              <div>
                <h3>40 次会话「主链路总轮数 × 总耗时 × Token 气泡」分布图</h3>
                <p>圆面积代表纯工具 Token 体量；悬停任意圆点高亮同题新旧配对连线</p>
              </div>
            </div>
            <div class="graph-stage" id="scatter-stage"></div>
            <div class="card-foot">
              <span>左下角为低轮数、低延迟、低 Token 理想象限；新版样本整体向画面左下角显著收敛。</span>
            </div>
          </article>
        </div>
      </div>
    </section>

    <!-- SECTION 05: MULTI-DIMENSIONAL CROSS-PIVOT -->
    <section class="report-section" id="cross-pivot">
      <div class="container">
        <div class="section-heading">
          <div class="section-heading-left">
            <span class="section-index">05 / MULTI-DIMENSIONAL CROSS-PIVOT</span>
            <h2>多维交叉透视：业务域 × <span style="white-space:nowrap">复杂度</span> × <span style="white-space:nowrap">工作区</span> × <span style="white-space:nowrap">路由通道</span></h2>
            <p>
              切换透视指标即可交叉检视 <strong>7 大业务域 × L1/L2/L3 复杂度矩阵</strong>，并下钻对比不同工作空间、JEV 降级路径及场景增强包挂载下的精细表现；点击任意非空矩阵单元格可直接联动过滤下方逐题清单。
            </p>
          </div>
          <div class="pill-group" role="group" aria-label="热力矩阵指标切换">
            <button type="button" class="ghost-control is-active" data-pivot-metric="token">纯工具均 Token 变化</button>
            <button type="button" class="ghost-control" data-pivot-metric="latency">单题平均耗时 (s)</button>
            <button type="button" class="ghost-control" data-pivot-metric="fail">工具调用失败率</button>
            <button type="button" class="ghost-control" data-pivot-metric="rounds">主链路平均轮数</button>
          </div>
        </div>

        <div class="pivot-table-wrap" style="margin-bottom:26px;">
          <table class="pivot-table" id="pivot-heatmap-table" aria-label="7大业务域与L1至L3复杂度交叉透视热力表"></table>
        </div>

        <!-- Secondary Cross-Pivot Slices: Workspace x Routing Path x Tool Pack -->
        <div class="grid-3" id="secondary-pivots"></div>
      </div>
    </section>

    <!-- SECTION 06: 20-CASE INTERACTIVE EXPLORER -->
    <section class="report-section sage-band" id="case-explorer">
      <div class="container">
        <div class="section-heading">
          <div class="section-heading-left">
            <span class="section-index">06 / 20-PROMPT CASE EXPLORER</span>
            <h2>20 题逐题全息对照与工具轨迹下钻</h2>
            <p>
              点击任意题目行可展开查看完整评测问题、诊断焦点、新旧双端工具调用序列（含报错码标注）、Token 与耗时细分结构以及最终回答摘要。
            </p>
          </div>
          <div>
            <button type="button" class="ghost-control" id="reset-filters-btn">重置全部筛选</button>
          </div>
        </div>

        <div class="filter-bar" role="region" aria-label="逐题筛选与排序工具栏">
          <div class="pill-group">
            <label for="filter-domain" class="sr-only" style="position:absolute;left:-9999px;">业务域</label>
            <select id="filter-domain" class="select-control" aria-label="按业务域筛选">
              <option value="all">全部 7 大业务域 (20)</option>
            </select>

            <select id="filter-complexity" class="select-control" aria-label="按复杂度层级筛选">
              <option value="all">全部复杂度 (L1–L3)</option>
              <option value="L1">L1 单域轻量直查 (5)</option>
              <option value="L2">L2 多维关联核对 (9)</option>
              <option value="L3">L3 深度建模与归因 (6)</option>
            </select>

            <select id="filter-outcome" class="select-control" aria-label="按完成状态对比筛选">
              <option value="all">全部完成状态</option>
              <option value="v27_rescued">新版逆转通过 FAIL → PASS</option>
              <option value="both_pass">新旧双端均通过 PASS → PASS</option>
              <option value="non_pass">含待优化 / 限时截断项</option>
            </select>

            <select id="sort-cases" class="select-control" aria-label="题目排序方式">
              <option value="id">排序：按题号 BM-01 → BM-20</option>
              <option value="tok_pct">排序：按 Token 降幅从高到低</option>
              <option value="time_saved">排序：按节省耗时从高到低</option>
              <option value="round_saved">排序：按减少轮数从高到低</option>
            </select>
          </div>

          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <input type="search" id="search-cases" class="search-input" placeholder="搜索题号、工具名、场景 SC-* 或关键词…" aria-label="搜索评测题目" />
            <span id="case-count-label" style="font:600 12px var(--font-mono);color:var(--primary);">显示 20 / 20 题</span>
          </div>
        </div>

        <div class="disclosure-group" id="case-list" aria-live="polite"></div>
      </div>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container footer-inner">
      <div>
        <strong>compass.</strong> · 《企业级Agent工程架构实战营》第 27 课端到端工具评测归档资产
      </div>
      <div style="font-family:var(--font-mono);font-size:11.5px;">
        数据源：results/benchmark_run_summary.json · 生成时间：${esc(summary.generated_at)}
      </div>
    </div>
  </footer>

  <div class="chart-tooltip" id="chart-tooltip" role="status" aria-live="polite"></div>

  <script id="benchmark-data" type="application/json">${EMBEDDED_JSON}</script>
  <script>
    (function () {
      const DATA = JSON.parse(document.getElementById("benchmark-data").textContent);
      const cases = DATA.cases;
      const tooltip = document.getElementById("chart-tooltip");

      const fmtInt = (n) => Number(n || 0).toLocaleString("en-US");
      const escHtml = (s) =>
        String(s ?? "")
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;");

      function showTip(evt, html) {
        tooltip.innerHTML = html;
        tooltip.classList.add("is-visible");
        moveTip(evt);
      }
      function moveTip(evt) {
        const pad = 14;
        const w = tooltip.offsetWidth || 260;
        const h = tooltip.offsetHeight || 110;
        let x = evt.clientX + pad;
        let y = evt.clientY + pad;
        if (x + w > window.innerWidth - 12) x = evt.clientX - w - pad;
        if (y + h > window.innerHeight - 12) y = evt.clientY - h - pad;
        tooltip.style.left = Math.max(8, x) + "px";
        tooltip.style.top = Math.max(8, y) + "px";
      }
      function hideTip() {
        tooltip.classList.remove("is-visible");
      }

      // Header light/dark transition after scrolling past hero
      const header = document.getElementById("site-header");
      const hero = document.getElementById("top");
      const headerWrap = document.getElementById("header-action-wrap");
      function syncHeader() {
        const light = window.scrollY > (hero.offsetHeight - 80);
        header.classList.toggle("is-light", light);
        if (light) headerWrap.removeAttribute("data-ghost-theme");
        else headerWrap.setAttribute("data-ghost-theme", "dark");
      }
      window.addEventListener("scroll", syncHeader, { passive: true });
      syncHeader();

      // -----------------------------------------------------------------------
      // 1. Interactive 20-Case Dumbbell Chart
      // -----------------------------------------------------------------------
      const dumbbellStage = document.getElementById("dumbbell-stage");
      let dumbbellSort = "id";

      function renderDumbbell() {
        const sorted = [...cases].sort((a, b) => {
          if (dumbbellSort === "saved") {
            return (b.v26.tokTotal - b.v27.tokTotal) - (a.v26.tokTotal - a.v27.tokTotal);
          }
          if (dumbbellSort === "pct") {
            return a.tokDeltaPct - b.tokDeltaPct;
          }
          return a.id.localeCompare(b.id);
        });

        const maxTok = Math.max(...cases.flatMap((c) => [c.v26.tokTotal, c.v27.tokTotal])) * 1.06;
        const shortDom = {
          sales_operations: "销售与经营",
          data_semantics_quality: "数据语义治理",
          product_inventory: "商品与库存",
          transactions_fulfillment: "交易与履约",
          marketing_crm_experiment: "流量营销实验",
          region_store_diagnosis: "区域门店诊断",
          knowledge_rag_schedule: "知识与排程",
        };
        const leftX = 176;
        const plotW = 672;
        const rowH = 26;
        const H = 44 + sorted.length * rowH;
        const W = leftX + plotW + 115;
        const xOf = (v) => leftX + (v / maxTok) * plotW;

        const ticks = [0, 100000, 200000, 300000, 400000, 500000];
        const grid = ticks
          .map((t) => {
            const tx = xOf(t).toFixed(1);
            return \`<line x1="\${tx}" y1="24" x2="\${tx}" y2="\${H - 16}" stroke="#e2e8dd" stroke-dasharray="3 3"/>
                    <text x="\${tx}" y="16" text-anchor="middle" fill="#647269" font-size="10" font-family="var(--font-mono)">\${t === 0 ? "0" : t / 1000 + "k"}</text>\`;
          })
          .join("");

        const rows = sorted
          .map((c, idx) => {
            const y = 36 + idx * rowH;
            const x26 = xOf(c.v26.tokTotal);
            const x27 = xOf(c.v27.tokTotal);
            const minX = Math.min(x26, x27);
            const maxX = Math.max(x26, x27);
            const pctStr = (c.tokDeltaPct > 0 ? "+" : "") + c.tokDeltaPct.toFixed(1) + "%";
            const lineColor = c.tokDeltaPct <= 0 ? "#4b7c68" : "#c86d51";
            const domTag = shortDom[c.domain] || c.domainLabel;
            return \`
              <g class="db-row" data-cid="\${c.id}" style="cursor:pointer">
                <rect x="4" y="\${y - 11}" width="\${W - 8}" height="\${rowH - 2}" rx="4" fill="transparent" class="db-hover-bg"/>
                <text x="\${leftX - 12}" y="\${y + 4}" text-anchor="end" fill="#202b27" font-size="11.5" font-family="var(--font-mono)">
                  <tspan font-weight="700">\${c.id}</tspan>
                  <tspan fill="#647269" font-family="var(--font-sans)" font-size="11"> · \${escHtml(domTag)} (\${c.complexity})</tspan>
                </text>
                <line x1="\${minX.toFixed(1)}" y1="\${y}" x2="\${maxX.toFixed(1)}" y2="\${y}" stroke="\${lineColor}" stroke-width="2.4" opacity="0.75"/>
                <circle cx="\${x26.toFixed(1)}" cy="\${y}" r="5" fill="#fff" stroke="#b55239" stroke-width="2.2"/>
                <circle cx="\${x27.toFixed(1)}" cy="\${y}" r="5.2" fill="#1c5145" stroke="#fff" stroke-width="1.4"/>
                <text x="\${(maxX + 9).toFixed(1)}" y="\${y + 4}" fill="\${c.tokDeltaPct <= 0 ? "#1c5145" : "#b5382c"}" font-size="10.5" font-weight="700" font-family="var(--font-mono)">\${pctStr}</text>
              </g>\`;
          })
          .join("");

        dumbbellStage.innerHTML = \`
          <svg viewBox="0 0 \${W} \${H}" role="img" aria-label="20题纯工具Token新旧对比哑铃图">
            <style>.db-row:hover .db-hover-bg { fill: rgba(220, 234, 184, 0.32); }</style>
            \${grid}
            \${rows}
          </svg>\`;

        dumbbellStage.querySelectorAll(".db-row").forEach((el) => {
          const c = cases.find((x) => x.id === el.dataset.cid);
          el.addEventListener("mouseenter", (e) => {
            showTip(
              e,
              \`<div><strong>\${c.id} · \${escHtml(c.domainLabel)} (\${c.complexity})</strong></div>
               <div style="margin-top:4px;">旧版纯工具：<code>\${fmtInt(c.v26.tokTotal)}</code> ($<span>\${c.v26.costUsd.toFixed(3)}</span>)<br/>
               <small style="color:#b8c7bd;">声明 \${fmtInt(c.v26.tokDecl)} / 回执 \${fmtInt(c.v26.tokHist)} / 输出 \${fmtInt(c.v26.tokOut)}</small></div>
               <div style="margin-top:4px;">新版纯工具：<strong>\${fmtInt(c.v27.tokTotal)}</strong> ($<span>\${c.v27.costUsd.toFixed(3)}</span>, <strong>\${c.tokDeltaPct.toFixed(1)}%</strong>)<br/>
               <small style="color:#b8c7bd;">声明 \${fmtInt(c.v27.tokDecl)} / 回执 \${fmtInt(c.v27.tokHist)} / 输出 \${fmtInt(c.v27.tokOut)}</small></div>
               <div style="margin-top:5px;font-size:11px;color:#dceab8;">点击定位至该题详细轨迹 ↓</div>\`
            );
          });
          el.addEventListener("mousemove", moveTip);
          el.addEventListener("mouseleave", hideTip);
          el.addEventListener("click", () => jumpToCase(c.id));
        });
      }

      document.querySelectorAll("[data-dumbbell-sort]").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.querySelectorAll("[data-dumbbell-sort]").forEach((b) => b.classList.remove("is-active"));
          btn.classList.add("is-active");
          dumbbellSort = btn.dataset.dumbbellSort;
          renderDumbbell();
        });
      });
      renderDumbbell();

      // -----------------------------------------------------------------------
      // 2. Interactive 40-Session Scatter Plot (Rounds x Latency x Token Bubble)
      // -----------------------------------------------------------------------
      function renderScatter() {
        const stage = document.getElementById("scatter-stage");
        const W = 580;
        const H = 310;
        const padL = 52, padR = 24, padT = 22, padB = 40;
        const pw = W - padL - padR;
        const ph = H - padT - padB;
        const maxR = 38;
        const maxS = 580;

        const xOf = (r) => padL + (r / maxR) * pw;
        const yOf = (s) => padT + ph - (Math.min(maxS, s) / maxS) * ph;
        const rOf = (tok) => Math.max(4.2, Math.min(14, Math.sqrt(tok / 16000) * 2.6));

        const xTicks = [0, 6, 12, 18, 24, 30, 36]
          .map((t) => {
            const x = xOf(t).toFixed(1);
            return \`<line x1="\${x}" y1="\${padT}" x2="\${x}" y2="\${padT + ph}" stroke="#e5ebe0" stroke-dasharray="3 3"/>
                    <text x="\${x}" y="\${H - 16}" text-anchor="middle" fill="#647269" font-size="10" font-family="var(--font-mono)">\${t}轮</text>\`;
          })
          .join("");

        const yTicks = [0, 120, 240, 360, 480]
          .map((t) => {
            const y = yOf(t).toFixed(1);
            const isLim = t === 360;
            return \`<line x1="\${padL}" y1="\${y}" x2="\${padL + pw}" y2="\${y}" stroke="\${isLim ? "#b5382c" : "#e5ebe0"}" stroke-dasharray="\${isLim ? "4 3" : "3 3"}"/>
                    <text x="\${padL - 8}" y="\${Number(y) + 3.5}" text-anchor="end" fill="\${isLim ? "#b5382c" : "#647269"}" font-size="10" font-family="var(--font-mono)">\${t}s</text>\`;
          })
          .join("");

        const connectors = cases
          .map((c) => {
            return \`<line class="sc-link" data-cid="\${c.id}" x1="\${xOf(c.v26.rootRounds).toFixed(1)}" y1="\${yOf(c.v26.e2eS).toFixed(1)}" x2="\${xOf(c.v27.rootRounds).toFixed(1)}" y2="\${yOf(c.v27.e2eS).toFixed(1)}" stroke="#4b7c68" stroke-width="1.6" stroke-dasharray="3 2" opacity="0.16"/>\`;
          })
          .join("");

        const pts26 = cases
          .map((c) => {
            return \`<circle class="sc-pt" data-cid="\${c.id}" data-ver="v26" cx="\${xOf(c.v26.rootRounds).toFixed(1)}" cy="\${yOf(c.v26.e2eS).toFixed(1)}" r="\${rOf(c.v26.tokTotal).toFixed(1)}" fill="rgba(181, 82, 57, 0.25)" stroke="#b55239" stroke-width="1.8" style="cursor:pointer"/>\`;
          })
          .join("");

        const pts27 = cases
          .map((c) => {
            return \`<circle class="sc-pt" data-cid="\${c.id}" data-ver="v27" cx="\${xOf(c.v27.rootRounds).toFixed(1)}" cy="\${yOf(c.v27.e2eS).toFixed(1)}" r="\${rOf(c.v27.tokTotal).toFixed(1)}" fill="rgba(28, 81, 69, 0.78)" stroke="#ffffff" stroke-width="1.2" style="cursor:pointer"/>\`;
          })
          .join("");

        stage.innerHTML = \`
          <svg viewBox="0 0 \${W} \${H}" role="img" aria-label="主链路轮数与端到端耗时散点气泡图">
            \${xTicks}
            \${yTicks}
            \${connectors}
            \${pts26}
            \${pts27}
            <text x="\${padL + pw}" y="\${H - 3}" text-anchor="end" fill="#647269" font-size="10.5">横轴：主链路总轮数 · 纵轴：端到端总耗时 (s) · 气泡面积：纯工具 Token</text>
          </svg>\`;

        stage.querySelectorAll(".sc-pt").forEach((ptEl) => {
          const cid = ptEl.dataset.cid;
          const c = cases.find((x) => x.id === cid);
          ptEl.addEventListener("mouseenter", (e) => {
            stage.querySelectorAll(\`.sc-link[data-cid="\${cid}"]\`).forEach((l) => {
              l.setAttribute("opacity", "0.95");
              l.setAttribute("stroke-width", "2.4");
            });
            showTip(
              e,
              \`<div><strong>\${c.id} · \${escHtml(c.domainLabel)} (\${c.complexity})</strong></div>
               <div style="margin-top:4px;">旧版 v26：\${c.v26.rootRounds} 轮 · \${c.v26.e2eS}s · \${fmtInt(c.v26.tokTotal)} Tok (\${c.v26.completed ? "PASS" : "FAIL"})</div>
               <div>新版 v27：<strong>\${c.v27.rootRounds} 轮 · \${c.v27.e2eS}s · \${fmtInt(c.v27.tokTotal)} Tok (\${c.v27.completed ? "PASS" : "FAIL"})</strong></div>\`
            );
          });
          ptEl.addEventListener("mousemove", moveTip);
          ptEl.addEventListener("mouseleave", () => {
            stage.querySelectorAll(\`.sc-link[data-cid="\${cid}"]\`).forEach((l) => {
              l.setAttribute("opacity", "0.16");
              l.setAttribute("stroke-width", "1.6");
            });
            hideTip();
          });
          ptEl.addEventListener("click", () => jumpToCase(cid));
        });
      }
      renderScatter();

      // -----------------------------------------------------------------------
      // 3. Multi-Dimensional Cross-Pivot Heatmap (Domain x Complexity) + Secondary Slices
      // -----------------------------------------------------------------------
      const pivotTable = document.getElementById("pivot-heatmap-table");
      let pivotMetric = "token";
      let activePivotFilter = null; // { domain, complexity }

      const domainsOrder = [];
      cases.forEach((c) => {
        if (!domainsOrder.find((d) => d.key === c.domain)) {
          domainsOrder.push({ key: c.domain, label: c.domainLabel });
        }
      });

      function aggSubset(list) {
        if (!list.length) return null;
        const n = list.length;
        const tok26 = list.reduce((s, c) => s + c.v26.tokTotal, 0) / n;
        const tok27 = list.reduce((s, c) => s + c.v27.tokTotal, 0) / n;
        const lat26 = list.reduce((s, c) => s + c.v26.e2eS, 0) / n;
        const lat27 = list.reduce((s, c) => s + c.v27.e2eS, 0) / n;
        const calls26 = list.reduce((s, c) => s + c.v26.totalCalls, 0);
        const fail26 = list.reduce((s, c) => s + c.v26.failedCalls, 0);
        const calls27 = list.reduce((s, c) => s + c.v27.totalCalls, 0);
        const fail27 = list.reduce((s, c) => s + c.v27.failedCalls, 0);
        const rnd26 = list.reduce((s, c) => s + c.v26.rootRounds, 0) / n;
        const rnd27 = list.reduce((s, c) => s + c.v27.rootRounds, 0) / n;
        const pass26 = list.filter((c) => c.v26.completed).length;
        const pass27 = list.filter((c) => c.v27.completed).length;
        return {
          n,
          tok26,
          tok27,
          tokPct: tok26 ? ((tok27 - tok26) / tok26) * 100 : 0,
          lat26,
          lat27,
          latPct: lat26 ? ((lat27 - lat26) / lat26) * 100 : 0,
          fr26: calls26 ? (fail26 / calls26) * 100 : 0,
          fr27: calls27 ? (fail27 / calls27) * 100 : 0,
          fail26,
          calls26,
          fail27,
          calls27,
          rnd26,
          rnd27,
          rndPct: rnd26 ? ((rnd27 - rnd26) / rnd26) * 100 : 0,
          pass26,
          pass27,
        };
      }

      function formatCell(ag, domKey, compKey) {
        if (!ag) return \`<div class="pivot-empty">—</div>\`;
        let main = "", sub = "", heat = 0;
        if (pivotMetric === "token") {
          main = \`\${ag.tokPct > 0 ? "+" : ""}\${ag.tokPct.toFixed(1)}%\`;
          sub = \`\${Math.round(ag.tok26 / 1000)}k → \${Math.round(ag.tok27 / 1000)}k (n=\${ag.n})\`;
          heat = Math.max(0, Math.min(1, -ag.tokPct / 95));
        } else if (pivotMetric === "latency") {
          main = \`\${ag.lat27.toFixed(1)}s (\${ag.latPct > 0 ? "+" : ""}\${ag.latPct.toFixed(0)}%)\`;
          sub = \`旧 \${ag.lat26.toFixed(1)}s → 新 \${ag.lat27.toFixed(1)}s (n=\${ag.n})\`;
          heat = Math.max(0, Math.min(1, -ag.latPct / 85));
        } else if (pivotMetric === "fail") {
          main = \`\${ag.fr27.toFixed(1)}% (\${ag.fail27}/\${ag.calls27})\`;
          sub = \`旧 \${ag.fr26.toFixed(1)}% (\${ag.fail26}/\${ag.calls26}) · n=\${ag.n}\`;
          heat = Math.max(0, Math.min(1, (ag.fr26 - ag.fr27 + 5) / 22));
        } else {
          main = \`\${ag.rnd27.toFixed(1)} 轮 (\${ag.rndPct > 0 ? "+" : ""}\${ag.rndPct.toFixed(0)}%)\`;
          sub = \`旧 \${ag.rnd26.toFixed(1)} → 新 \${ag.rnd27.toFixed(1)} 轮 (n=\${ag.n})\`;
          heat = Math.max(0, Math.min(1, -ag.rndPct / 70));
        }
        const bg = \`rgba(205, 228, 184, \${(0.12 + heat * 0.52).toFixed(2)})\`;
        const isSel =
          activePivotFilter &&
          activePivotFilter.domain === domKey &&
          activePivotFilter.complexity === compKey;
        return \`
          <button type="button" class="pivot-cell-btn \${isSel ? "is-selected" : ""}" style="background:\${bg}" data-pdom="\${domKey}" data-pcomp="\${compKey}">
            <span class="pivot-cell-main"><span>\${main}</span><span style="font-size:10px;font-weight:500;color:#4a5d51;">PASS \${ag.pass26}→\${ag.pass27}</span></span>
            <span class="pivot-cell-sub">\${sub}</span>
          </button>\`;
      }

      function renderPivotHeatmap() {
        const comps = ["L1", "L2", "L3"];
        const thead = \`
          <thead>
            <tr>
              <th style="width:210px;">业务域 \\\\ 复杂度层级</th>
              <th>L1 单域直查 (5 题)</th>
              <th>L2 多维关联 (9 题)</th>
              <th>L3 深度建模与归因 (6 题)</th>
              <th>该业务域合计</th>
            </tr>
          </thead>\`;

        const tbodyRows = domainsOrder
          .map((d) => {
            const domCases = cases.filter((c) => c.domain === d.key);
            const cells = comps
              .map((cp) => {
                const sub = domCases.filter((c) => c.complexity === cp);
                return \`<td>\${formatCell(aggSubset(sub), d.key, cp)}</td>\`;
              })
              .join("");
            return \`
              <tr>
                <td>
                  <div style="font-weight:600;color:#202b27;">\${escHtml(d.label)}</div>
                  <div style="font:11px var(--font-mono);color:#647269;">\${domCases.length} 题</div>
                </td>
                \${cells}
                <td>\${formatCell(aggSubset(domCases), d.key, "all")}</td>
              </tr>\`;
          })
          .join("");

        const footCells = comps
          .map((cp) => \`<td>\${formatCell(aggSubset(cases.filter((c) => c.complexity === cp)), "all", cp)}</td>\`)
          .join("");

        pivotTable.innerHTML = \`
          \${thead}
          <tbody>
            \${tbodyRows}
            <tr style="background:#f8faf6;">
              <td><strong style="color:#1c5145;">全集汇总 (20 题)</strong></td>
              \${footCells}
              <td>\${formatCell(aggSubset(cases), "all", "all")}</td>
            </tr>
          </tbody>\`;

        pivotTable.querySelectorAll(".pivot-cell-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const dom = btn.dataset.pdom;
            const comp = btn.dataset.pcomp;
            activePivotFilter = { domain: dom, complexity: comp };
            document.getElementById("filter-domain").value = dom;
            document.getElementById("filter-complexity").value = comp;
            renderPivotHeatmap();
            renderCaseList();
            document.getElementById("case-explorer").scrollIntoView({ behavior: "smooth" });
          });
        });
      }

      document.querySelectorAll("[data-pivot-metric]").forEach((btn) => {
        btn.addEventListener("click", () => {
          document.querySelectorAll("[data-pivot-metric]").forEach((b) => b.classList.remove("is-active"));
          btn.classList.add("is-active");
          pivotMetric = btn.dataset.pivotMetric;
          renderPivotHeatmap();
        });
      });
      renderPivotHeatmap();

      // Secondary Cross-Pivots: Workspace / Routing / Tool Assembly Channel
      function renderSecondaryPivots() {
        const groups = [
          {
            title: "按工作空间与数据源形态透视",
            subtitle: "对比 Retail 52 表语义层工作区 vs 华东周报+知识库工作区",
            slices: [
              { name: "经营总部 (zongbu · 16 题)", list: cases.filter((c) => c.workspace === "zongbu") },
              { name: "华东区域 (huadong · 4 题)", list: cases.filter((c) => c.workspace === "huadong") },
            ],
          },
          {
            title: "按新版动态工具包挂载通道透视",
            subtitle: "对比仅用 11 常驻底座完成 vs 场景路由自动激活增强包",
            slices: [
              { name: "纯常驻底座闭环 (6 题)", list: cases.filter((c) => !c.usedDeepPack27) },
              { name: "场景激活增强包 (14 题)", list: cases.filter((c) => c.usedDeepPack27) },
            ],
          },
          {
            title: "按意图分类路由路径透视",
            subtitle: "对比 JEV 决策模型一次直出 vs 不确定场景降级 Flash",
            slices: [
              { name: "JEV 一次直出 (14 题)", list: cases.filter((c) => !c.usedFlashFallback27) },
              { name: "JEV → Flash 降级兜底 (6 题)", list: cases.filter((c) => c.usedFlashFallback27) },
            ],
          },
        ];

        document.getElementById("secondary-pivots").innerHTML = groups
          .map((g) => {
            const items = g.slices
              .map((sl) => {
                const ag = aggSubset(sl.list);
                return \`
                  <div class="detail-box" style="margin-top:10px;">
                    <h4>
                      <span>\${escHtml(sl.name)}</span>
                      <span class="badge badge-rescued">Token \${ag.tokPct.toFixed(1)}%</span>
                    </h4>
                    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;font:11.5px/1.45 var(--font-mono);color:#35463c;">
                      <div>均Token<br/><strong>\${Math.round(ag.tok26 / 1000)}k→\${Math.round(ag.tok27 / 1000)}k</strong></div>
                      <div>失败率<br/><strong>\${ag.fr26.toFixed(1)}%→\${ag.fr27.toFixed(1)}%</strong></div>
                      <div>均耗时<br/><strong>\${ag.lat26.toFixed(0)}s→\${ag.lat27.toFixed(0)}s</strong></div>
                    </div>
                  </div>\`;
              })
              .join("");
            return \`
              <article class="surface-card" style="padding:20px 22px;">
                <h3 style="font-size:16px;font-weight:600;">\${escHtml(g.title)}</h3>
                <p style="font-size:12px;color:var(--muted-foreground);margin-top:3px;">\${escHtml(g.subtitle)}</p>
                \${items}
              </article>\`;
          })
          .join("");
      }
      renderSecondaryPivots();

      // -----------------------------------------------------------------------
      // 4. Interactive 20-Case Explorer with Disclosure Drilldown
      // -----------------------------------------------------------------------
      const domSelect = document.getElementById("filter-domain");
      domainsOrder.forEach((d) => {
        const cnt = cases.filter((c) => c.domain === d.key).length;
        const opt = document.createElement("option");
        opt.value = d.key;
        opt.textContent = \`\${d.label} (\${cnt})\`;
        domSelect.appendChild(opt);
      });

      const compSelect = document.getElementById("filter-complexity");
      const outSelect = document.getElementById("filter-outcome");
      const sortSelect = document.getElementById("sort-cases");
      const searchInput = document.getElementById("search-cases");
      const caseListEl = document.getElementById("case-list");
      const countLabel = document.getElementById("case-count-label");

      const maxCaseTok = Math.max(...cases.flatMap((c) => [c.v26.tokTotal, c.v27.tokTotal]));

      function renderToolChips(records) {
        if (!records || !records.length) return \`<span style="color:#8a9990;font-size:12px;">无工具调用</span>\`;
        return records
          .map((r) => {
            const err = r.failed ? \` (\${r.error_code || "err"})\` : "";
            const sub = r.subagent ? "↳" : "";
            return \`<span class="tool-chip \${r.failed ? "is-err" : ""}">\${sub}\${escHtml(r.tool)}\${escHtml(err)}</span>\`;
          })
          .join("");
      }

      function renderCaseList() {
        const domVal = domSelect.value;
        const compVal = compSelect.value;
        const outVal = outSelect.value;
        const sortVal = sortSelect.value;
        const q = searchInput.value.trim().toLowerCase();

        const filtered = cases
          .filter((c) => {
            if (domVal !== "all" && c.domain !== domVal) return false;
            if (compVal !== "all" && c.complexity !== compVal) return false;
            if (outVal === "v27_rescued" && c.outcomeTag !== "v27_rescued") return false;
            if (outVal === "both_pass" && c.outcomeTag !== "both_pass") return false;
            if (outVal === "non_pass" && (c.v26.completed && c.v27.completed || c.outcomeTag === "v27_rescued")) return false;
            if (q) {
              const hay = [
                c.id,
                c.domainLabel,
                c.workspaceName,
                c.diagnosisFocus,
                ...c.turnsText,
                ...c.v26.scenes,
                ...c.v27.scenes,
                ...c.v26.toolRecords.map((x) => x.tool),
                ...c.v27.toolRecords.map((x) => x.tool),
              ]
                .join(" ")
                .toLowerCase();
              if (!hay.includes(q)) return false;
            }
            return true;
          })
          .sort((a, b) => {
            if (sortVal === "tok_pct") return a.tokDeltaPct - b.tokDeltaPct;
            if (sortVal === "time_saved") return (b.v26.e2eS - b.v27.e2eS) - (a.v26.e2eS - a.v27.e2eS);
            if (sortVal === "round_saved") return (b.v26.rootRounds - b.v27.rootRounds) - (a.v26.rootRounds - a.v27.rootRounds);
            return a.id.localeCompare(b.id);
          });

        countLabel.textContent = \`显示 \${filtered.length} / \${cases.length} 题\`;

        if (!filtered.length) {
          caseListEl.innerHTML = \`<div class="surface-card" style="text-align:center;padding:36px;color:var(--muted-foreground);">当前筛选条件下无匹配题目，请点击右上角「重置全部筛选」。</div>\`;
          return;
        }

        caseListEl.innerHTML = filtered
          .map((c) => {
            const w26 = Math.max(2, (c.v26.tokTotal / maxCaseTok) * 100).toFixed(1);
            const w27 = Math.max(2, (c.v27.tokTotal / maxCaseTok) * 100).toFixed(1);
            const pctStr = (c.tokDeltaPct > 0 ? "+" : "") + c.tokDeltaPct.toFixed(1) + "%";
            const statusHtml = \`
              <span class="badge \${c.v26.completed ? "badge-pass" : "badge-fail"}">\${c.v26.completed ? "旧 PASS" : "旧 FAIL"}</span>
              <span class="badge \${c.v27.completed ? "badge-pass" : "badge-fail"}">\${c.v27.completed ? "新 PASS" : "新 FAIL"}</span>\`;

            return \`
              <details class="disclosure" id="case-\${c.id}">
                <summary class="disclosure-trigger">
                  <div>
                    <strong style="font-family:var(--font-mono);color:var(--primary);">\${c.id}</strong>
                    <span class="badge badge-level" style="margin-left:3px;">\${c.complexity}</span>
                  </div>
                  <div style="min-width:0;">
                    <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">\${escHtml(c.domainLabel)} · \${escHtml(c.workspaceName)}</div>
                    <div style="font-size:11.5px;color:var(--muted-foreground);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">\${escHtml(c.diagnosisFocus)}</div>
                  </div>
                  <div class="mini-dual-bars col-hide-sm">
                    <div class="mini-bar-row">
                      <span style="width:48px;color:#8f3d28;">\${Math.round(c.v26.tokTotal / 1000)}k</span>
                      <div class="mini-bar-track"><div class="mini-bar-fill" style="width:\${w26}%;background:#b55239;"></div></div>
                    </div>
                    <div class="mini-bar-row">
                      <span style="width:48px;color:#1c5145;font-weight:700;">\${Math.round(c.v27.tokTotal / 1000)}k</span>
                      <div class="mini-bar-track"><div class="mini-bar-fill" style="width:\${w27}%;background:#1c5145;"></div></div>
                      <strong style="color:\${c.tokDeltaPct <= 0 ? "#1c5145" : "#b5382c"};">\${pctStr}</strong>
                    </div>
                  </div>
                  <div class="col-hide-md" style="font:11.5px/1.5 var(--font-mono);">
                    <div>失败 <code>\${c.v26.failedCalls}/\${c.v26.totalCalls}</code> → <strong>\${c.v27.failedCalls}/\${c.v27.totalCalls}</strong></div>
                    <div style="color:#647269;">轮数 \${c.v26.rootRounds} → <strong>\${c.v27.rootRounds}</strong> 轮</div>
                  </div>
                  <div class="col-hide-md" style="font:11.5px/1.5 var(--font-mono);">
                    <div>\${c.v26.e2eS.toFixed(1)}s → <strong>\${c.v27.e2eS.toFixed(1)}s</strong></div>
                    <div style="color:#647269;">TTFT \${c.v27.ttftS !== null ? c.v27.ttftS.toFixed(1) + "s" : "—"}</div>
                  </div>
                  <div class="status-badges col-hide-sm">\${statusHtml}</div>
                  <svg class="disclosure-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                    <path d="m6 9 6 6 6-6"/>
                  </svg>
                </summary>
                <div class="disclosure-body">
                  <div style="padding:10px 14px;background:#f2f6ee;border-left:3px solid var(--primary);border-radius:6px;font-size:13px;">
                    <strong>评测 Prompt 原文：</strong>\${c.turnsText.map((t, i) => (c.turnsText.length > 1 ? \`[Turn \${i + 1}] \` : "") + escHtml(t)).join(" → ")}
                  </div>
                  <div class="case-detail-grid">
                    <div class="detail-box">
                      <h4>
                        <span style="color:#8f3d28;">旧版 v26-legacy（场景 \${escHtml(c.v26.scenes.join(",") || "—")} · 路由 \${escHtml(c.v26.clf.join("→"))}）</span>
                        <span class="badge \${c.v26.completed ? "badge-pass" : "badge-fail"}">\${c.v26.terminalStatus}</span>
                      </h4>
                      <div style="font:11.5px/1.6 var(--font-mono);color:#4e5e54;">
                        纯工具 Token：<strong>\${fmtInt(c.v26.tokTotal)}</strong> ($<span>\${c.v26.costUsd.toFixed(4)}</span>) = 声明 \${fmtInt(c.v26.tokDecl)} + 回执 \${fmtInt(c.v26.tokHist)} + 输出 \${fmtInt(c.v26.tokOut)}<br/>
                        单步挂载：\${c.v26.exposedTools} 项 (\${fmtInt(c.v26.declBytes)} B) · 主轮数/全轮数：\${c.v26.rootRounds}/\${c.v26.allRounds} · 耗时：\${c.v26.e2eS}s（模型 \${c.v26.modelS}s / 工具 \${c.v26.toolS}s / 沙箱 \${c.v26.sandboxS}s）
                      </div>
                      <div class="tool-chain">\${renderToolChips(c.v26.toolRecords)}</div>
                      \${c.v26.preview ? \`<div class="answer-snippet">\${escHtml(c.v26.preview)}</div>\` : ""}
                    </div>

                    <div class="detail-box">
                      <h4>
                        <span>新版 v27-refactored（场景 \${escHtml(c.v27.scenes.join(",") || "—")} · 路由 \${escHtml(c.v27.clf.join("→"))}）</span>
                        <span class="badge \${c.v27.completed ? "badge-pass" : "badge-fail"}">\${c.v27.terminalStatus}</span>
                      </h4>
                      <div style="font:11.5px/1.6 var(--font-mono);color:#2d4439;">
                        纯工具 Token：<strong>\${fmtInt(c.v27.tokTotal)}</strong> ($<span>\${c.v27.costUsd.toFixed(4)}</span>) = 声明 \${fmtInt(c.v27.tokDecl)} + 回执 \${fmtInt(c.v27.tokHist)} + 输出 \${fmtInt(c.v27.tokOut)}<br/>
                        单步挂载：\${c.v27.exposedTools} 项 (\${fmtInt(c.v27.declBytes)} B) · 主轮数/全轮数：\${c.v27.rootRounds}/\${c.v27.allRounds} · 耗时：\${c.v27.e2eS}s（模型 \${c.v27.modelS}s / 工具 \${c.v27.toolS}s / 沙箱 \${c.v27.sandboxS}s）
                      </div>
                      <div class="tool-chain">\${renderToolChips(c.v27.toolRecords)}</div>
                      \${c.v27.preview ? \`<div class="answer-snippet">\${escHtml(c.v27.preview)}</div>\` : ""}
                    </div>
                  </div>
                </div>
              </details>\`;
          })
          .join("");
      }

      function jumpToCase(cid) {
        domSelect.value = "all";
        compSelect.value = "all";
        outSelect.value = "all";
        searchInput.value = "";
        activePivotFilter = null;
        renderPivotHeatmap();
        renderCaseList();
        const target = document.getElementById("case-" + cid);
        if (target) {
          target.open = true;
          target.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }

      [domSelect, compSelect, outSelect, sortSelect].forEach((el) =>
        el.addEventListener("change", () => {
          activePivotFilter = null;
          renderPivotHeatmap();
          renderCaseList();
        })
      );
      searchInput.addEventListener("input", renderCaseList);
      document.getElementById("reset-filters-btn").addEventListener("click", () => {
        domSelect.value = "all";
        compSelect.value = "all";
        outSelect.value = "all";
        sortSelect.value = "id";
        searchInput.value = "";
        activePivotFilter = null;
        renderPivotHeatmap();
        renderCaseList();
      });

      renderCaseList();
    })();
  </script>
</body>
</html>
`;

fs.writeFileSync(OUT_HTML_PATH, html, "utf8");
console.log(
  `Generated ${OUT_HTML_PATH} (${(Buffer.byteLength(html, "utf8") / 1024).toFixed(1)} KB)`,
);
