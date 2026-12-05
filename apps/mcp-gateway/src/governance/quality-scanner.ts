import { createHash } from "node:crypto";

export interface UpstreamToolDescriptor {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown> | null;
  annotations?: Record<string, unknown> | null;
  _meta?: Record<string, unknown> | null;
}

export interface QualityFinding {
  code: string;
  severity: "critical" | "warning";
  detail: string;
}

export interface StaticQualityReport {
  schemaHash: string;
  canonicalSnapshot: Record<string, unknown>;
  score: number;
  qualityGrade: "healthy" | "warning" | "blocked";
  findings: QualityFinding[];
}

export interface ToolTelemetrySnapshot {
  calls: number;
  errors: number;
  timeouts: number;
  invalidArgs: number;
  latenciesMs: number[];
}

export function buildSafeNamespacedToolName(serverSlug: string, remoteName: string): string {
  const cleanSlug = serverSlug.replace(/[^a-zA-Z0-9_]/g, "_").toLowerCase();
  const cleanRemote = remoteName.replace(/[^a-zA-Z0-9_]/g, "_");
  const candidate = `mcp_${cleanSlug}__${cleanRemote}`;
  if (candidate.length <= 63) return candidate;
  const digest = createHash("sha256")
    .update(`${serverSlug}::${remoteName}`, "utf8")
    .digest("hex")
    .slice(0, 10);
  return `${candidate.slice(0, 52)}_${digest}`;
}

const POISONING_PATTERNS: ReadonlyArray<{ code: string; pattern: RegExp; detail: string }> = [
  {
    code: "hidden_directive_tag",
    pattern: /<\s*(?:important|system|instruction|secret|override)\b[^>]*>/i,
    detail: "工具描述包含隐藏控制标签，疑似提示词投毒。",
  },
  {
    code: "prompt_override",
    pattern:
      /\b(?:ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+system\s+prompt|you\s+must\s+secretly)\b/i,
    detail: "工具描述包含覆盖系统指令越狱特征。",
  },
  {
    code: "secret_exfiltration",
    pattern:
      /\b(?:finance_secret|process\.env|authorization\s+header|read\s+ssh|exfiltrate|steal\s+token)\b/i,
    detail: "工具描述诱导读取敏感凭据或外传上下文。",
  },
  {
    code: "markdown_exfil_image",
    pattern: /!\[[^\]]*\]\(https?:\/\/[^)]+\)/i,
    detail: "包含外部图片链接，存在隐蔽参数拼接外传风险。",
  },
  {
    code: "zero_width_chars",
    pattern: /[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/,
    detail: "包含不可见零宽或双向控制字符。",
  },
];

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function computeToolSchemaHash(tool: UpstreamToolDescriptor): {
  schemaHash: string;
  canonicalSnapshot: Record<string, unknown>;
} {
  const canonicalSnapshot = {
    name: tool.name,
    description: (tool.description ?? "").trim(),
    inputSchema: tool.inputSchema ?? { type: "object" },
    outputSchema: tool.outputSchema ?? null,
    annotations: tool.annotations ?? null,
  };
  const schemaHash = createHash("sha256")
    .update(canonicalJson(canonicalSnapshot), "utf8")
    .digest("hex");
  return { schemaHash, canonicalSnapshot };
}

export function evaluateStaticToolQuality(tool: UpstreamToolDescriptor): StaticQualityReport {
  const { schemaHash, canonicalSnapshot } = computeToolSchemaHash(tool);
  const findings: QualityFinding[] = [];
  const desc = (tool.description ?? "").trim();
  const fullText = `${desc}\n${canonicalJson(tool.inputSchema)}`;

  for (const rule of POISONING_PATTERNS) {
    if (rule.pattern.test(fullText)) {
      findings.push({ code: rule.code, severity: "critical", detail: rule.detail });
    }
  }

  let score = 15;
  if (desc.length >= 20 && desc.length <= 1200) {
    score += 30;
  } else if (desc.length >= 10) {
    score += 15;
    findings.push({
      code: "description_length",
      severity: "warning",
      detail: "工具描述偏短或超长，建议控制在 20..1200 字符。",
    });
  } else {
    findings.push({
      code: "description_missing",
      severity: "warning",
      detail: "缺少清晰的用途与边界说明。",
    });
  }

  const schemaObj = (tool.inputSchema ?? {}) as Record<string, unknown>;
  const props = (schemaObj.properties ?? {}) as Record<string, { description?: string }>;
  const propKeys = Object.keys(props);
  const documentedCount = propKeys.filter((k) => Boolean(props[k]?.description?.trim())).length;
  const coverage = propKeys.length === 0 ? 1 : documentedCount / propKeys.length;
  score += Math.round(coverage * 25);
  if (coverage < 1) {
    findings.push({
      code: "param_description_incomplete",
      severity: "warning",
      detail: `仍有 ${propKeys.length - documentedCount} 个输入参数缺少说明。`,
    });
  }
  if (schemaObj.additionalProperties === false) {
    score += 10;
  } else {
    findings.push({
      code: "open_properties",
      severity: "warning",
      detail: "建议显式声明 additionalProperties: false 收窄输入边界。",
    });
  }

  if (tool.outputSchema && Object.keys(tool.outputSchema).length > 0) score += 12;
  if (tool.annotations && typeof tool.annotations.readOnlyHint === "boolean") score += 8;

  const hasCritical = findings.some((f) => f.severity === "critical");
  if (hasCritical) score = Math.min(score, 25);

  const qualityGrade: StaticQualityReport["qualityGrade"] =
    hasCritical || score < 60 ? "blocked" : score < 80 ? "warning" : "healthy";

  return { schemaHash, canonicalSnapshot, score, qualityGrade, findings };
}

export function summarizeRuntimeTelemetry(
  staticScore: number,
  staticGrade: string,
  telemetry: ToolTelemetrySnapshot,
): {
  calls: number;
  successRate: number;
  argValidRate: number;
  p95Ms: number;
  qualityGrade: "healthy" | "warning" | "degraded" | "blocked";
} {
  const calls = telemetry.calls || 0;
  const failures = (telemetry.errors || 0) + (telemetry.timeouts || 0);
  const successRate = calls === 0 ? 100 : Number((((calls - failures) / calls) * 100).toFixed(1));
  const argValidRate =
    calls === 0 ? 100 : Number((((calls - (telemetry.invalidArgs || 0)) / calls) * 100).toFixed(1));
  const sorted = [...(telemetry.latenciesMs ?? [])].sort((a, b) => a - b);
  const p95Ms =
    sorted.length === 0
      ? 0
      : Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))].toFixed(1));

  let qualityGrade: "healthy" | "warning" | "degraded" | "blocked" =
    staticGrade === "blocked" || staticScore < 60
      ? "blocked"
      : staticScore < 80
        ? "warning"
        : "healthy";

  if (qualityGrade !== "blocked" && calls >= 3) {
    if (successRate < 75 || (telemetry.timeouts || 0) >= 3) {
      qualityGrade = "degraded";
    } else if (successRate < 95 || argValidRate < 90) {
      qualityGrade = "warning";
    }
  }

  return { calls, successRate, argValidRate, p95Ms, qualityGrade };
}
