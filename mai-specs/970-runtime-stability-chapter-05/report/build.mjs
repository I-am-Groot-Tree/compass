import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyCourseReader } from "../../../scripts/course-design/reader.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const feature = dirname(here);
const root = resolve(feature, "../..");
const webRequire = createRequire(join(root, "apps/web/package.json"));
const prettier = createRequire(join(root, "package.json"))("prettier");
const h = webRequire("react").createElement;
const { renderToStaticMarkup } = webRequire("react-dom/server");
const { default: Markdown } = await import(pathToFileURL(webRequire.resolve("react-markdown")));
const { default: gfm } = await import(pathToFileURL(webRequire.resolve("remark-gfm")));
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const documents = [
  { id: "brief", label: "需求简报", file: "BRIEF.md" },
  { id: "sources", label: "资料与诊断依据", file: "context/_INDEX.md" },
  { id: "prd", label: "需求说明与验收条件", file: "spec/PRD.md" },
  { id: "design", label: "技术方案", file: "design/TECH_DESIGN.md" },
  { id: "design-review", label: "方案评审", file: "review/design_review.md" },
  { id: "plan", label: "测试计划", file: "test/TEST_PLAN.md" },
  { id: "implementation", label: "实施记录", file: "IMPLEMENTATION.md" },
  { id: "code-review", label: "代码评审", file: "review/code_review.md" },
  { id: "acceptance", label: "验收记录", file: "test/ACCEPTANCE.md" },
];
const cases = [
  ["C01", "正常分析与同一会话追问"],
  ["C02", "显式 after 返回有序后缀"],
  ["C03", "事件头从中途续传"],
  ["C04", "旧 URL 加尾游标返回零个旧包"],
  ["C05", "其他 Run 的事件头被拒绝"],
  ["C06", "暂停后继续并完成"],
  ["C07", "同一恢复命令在流到期后重试"],
  ["C08", "同键修改参数返回正确冲突"],
  ["C09", "新恢复遇到缺流保持暂停"],
  ["C10", "并发重试取得同一回执"],
];

async function writeScreenshots(before, after) {
  const { chromium } = webRequire("@playwright/test");
  const browser = await chromium.launch({
    channel: process.env.COMPASS_REPORT_BROWSER || undefined,
  });
  const out = join(feature, "test/evidence");
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 1200, height: 720 },
    deviceScaleFactor: 1,
  });
  async function capture(name, title, content) {
    await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;font:18px/1.5 system-ui,sans-serif;color:#172c25;background:#f9faf7}
      main{padding:28px 36px;width:1200px}h1{font-size:27px;margin:0 0 6px}h2{font-size:19px;margin:18px 0 6px}
      p{margin:3px 0 12px;color:#496255}pre{font:17px/1.55 ui-monospace,Menlo,monospace;margin:0;padding:12px 16px;background:#eaf0ea;border-left:3px solid #245847;white-space:pre-wrap}
      table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:4px 8px;border-bottom:1px solid #c6d6ca}th{background:#eaf0ea}
      code,td{font-family:ui-monospace,Menlo,monospace;font-size:16px}</style><main><h1>${title}</h1>${content}</main></html>`);
    await page.locator("main").screenshot({ path: join(out, name) });
  }
  try {
    const logs = [
      [before, "基线"],
      [after, "修复版"],
    ]
      .map(([d, name]) => {
        const r = d.rounds[0],
          entries = r.accessLog.filter((s) => s.includes(`/${r.cases.C07.runId}/resume HTTP/`));
        return `<h2>${name} · ${esc(d.revision.slice(0, 7))}</h2><pre>${entries.map(esc).join("\n")}</pre>`;
      })
      .join("");
    await capture(
      "resume-http.png",
      "恢复命令的 HTTP 访问日志",
      `<p>第 1 轮 · 从 Uvicorn 访问日志原文截取请求行与状态，按首次恢复、相同请求、参数变化、其他身份的顺序排列。</p>${logs}`,
    );
    const diagnostic = after.rounds[0].runTimeline;
    const short = (v) => (v ? esc(String(v).slice(0, 8)) : "—");
    const entries = diagnostic.entries
      .map(
        (e) =>
          `<tr><td>${esc(e.occurredAt.slice(11, 23))}</td><td>${esc(e.kind)}</td><td>${esc(e.status)}</td><td>${esc(e.reasonCode ?? "—")}</td><td>${short(e.stepId)}</td><td>${short(e.epoch)}</td></tr>`,
      )
      .join("");
    await capture(
      "run-timeline.png",
      "Agent Run Timeline 接口响应",
      `<p>修复版第 1 轮 · <code>GET /v1/analysis/runs/{id}/timeline</code> · Run <code>${esc(diagnostic.runId)}</code> · 由接口原始 JSON 排版</p><table><thead><tr><th>时间 · UTC</th><th>类型</th><th>状态</th><th>原因</th><th>步骤</th><th>执行代</th></tr></thead><tbody>${entries}</tbody></table>`,
    );
    const rows = after.rounds[0].timeline;
    const table = rows
      .map(
        (r) =>
          `<tr><td>${esc(r.at.slice(11, 23))}</td><td>${r.version}</td><td>${esc(r.seq)}</td><td>${esc(r.status)}</td><td>${esc(r.reason ?? "—")}</td></tr>`,
      )
      .join("");
    await capture(
      "run-events.png",
      "同一 Run 的 SSE 状态事件",
      `<p>修复版第 1 轮 · SSE 中的 run.upsert 报文 · Run <code>${esc(rows[0].runId)}</code> · 由原始报文排版</p><table><thead><tr><th>事件时间 · UTC</th><th>版本</th><th>Redis 游标</th><th>Run 状态</th><th>原因</th></tr></thead><tbody>${table}</tbody></table>`,
    );
  } finally {
    await browser.close();
  }
}

function markdown(source, docPath, externalPage = false) {
  const prefix = externalPage ? "../" : "";
  const components = {
    h1: () => null,
    h2: ({ children }) => h(externalPage ? "h2" : "h3", {}, children),
    h3: ({ children }) => h("h4", {}, children),
    table: ({ children }) =>
      h("div", { className: "table-wrap", tabIndex: 0 }, h("table", {}, children)),
    a: ({ href, children }) => {
      if (/^https?:\/\//.test(href)) return h("a", { href }, children);
      const local = relative(feature, resolve(dirname(join(feature, docPath)), href));
      const asset = documents.find((d) => d.file === local);
      const link = asset ? (externalPage ? "../index.html" : "") + `#${asset.id}` : prefix + local;
      return h("a", { href: link }, children);
    },
  };
  return renderToStaticMarkup(h(Markdown, { components, remarkPlugins: [gfm] }, source));
}

function sessionListSection(before, after, rootUrl) {
  const counts = (d) =>
    [
      ...new Set(d.rounds.map((r) => `${r.sessionListSelects["1"]}、${r.sessionListSelects["4"]}`)),
    ].join(" / ");
  const fixUrl = `${rootUrl}/blob/40742dd64f62694866fecfd69d59406ac6a3725a`;
  return `<h3>会话列表每多一条会话，多一次数据库查询</h3><p>同一工作区分别读取 1 条、4 条会话，基线执行 ${counts(before)} 次 SELECT：读者先分页会话，再逐条查询最新 Run。修复后对当页会话 ID 分组取最大序号，再与 Run 连接一次读回，修复版执行 ${counts(after)} 次，与页长无关。分页查询、游标和无 Run 会话的处理保持不变，已有唯一索引覆盖新查询，不改 schema。<a href="${fixUrl}/apps/agent/src/compass_agent/runtime/message_reader.py#L72">批量读取最新 Run</a> · <a href="${fixUrl}/apps/agent/tests/test_durable_runtime_integration.py">PostgreSQL 回归测试</a> · <a href="${rootUrl}/blob/${before.revision}/apps/agent/src/compass_agent/runtime/message_reader.py#L55">基线列表查询</a></p>`;
}

function pauseResumeSection(before, after, rootUrl) {
  const trials = (d) => d.rounds.flatMap((r) => r.diagnostics.pauseResume);
  const [base, fixed] = [trials(before), trials(after)];
  const accepted = (list) => list.filter((t) => t.http === 200).length;
  const codes = (list) => {
    const failed = list.filter((t) => t.http !== 200);
    const count = (code) => failed.filter((t) => t.error === code).length;
    return [
      ...(count("state_conflict")
        ? [`${count("state_conflict")} 次 state_conflict（作业仍在 reclaiming）`]
        : []),
      ...(count("version_conflict")
        ? [`${count("version_conflict")} 次 version_conflict（作业已 parked，版本已加一）`]
        : []),
    ].join("、");
  };
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  const windows = base.filter((t) => t.settledMs != null).map((t) => t.settledMs - t.shownMs);
  const span = `${Math.round(Math.min(...windows))}～${Math.round(Math.max(...windows))} ms`;
  const all = [...base, ...fixed];
  const once = all.every((t) => t.effects[0] === 1 && t.effects[1] === 1);
  const claims = [...new Set(all.map((t) => t.claims))].join("、");
  const states = [...new Set(fixed.filter((t) => t.http === 200).map((t) => t.jobStatus))].join(
    " / ",
  );
  const residual = codes(fixed);
  const webOk = fixed.filter((t) => t.http === 200 || t.webRetryHttp === 200).length;
  const baseUrl = `${rootUrl}/blob/${before.revision}`,
    fixUrl = `${rootUrl}/blob/7547304dc60d58ab1363868e6772837a5e3af21a`;
  return `<h3>暂停后立刻点“继续”会失败</h3><p>Web 在收到状态为 paused 的 run.upsert 后立即启用“继续”按钮。评测按同样时机发送恢复命令。基线 ${base.length} 次中 ${base.length - accepted(base)} 次返回 409：${esc(codes(base))}。新状态在 ${span} 后到达，待作业 parked 后重试全部成功。原因是 worker 到达暂停边界时先发布 paused，执行槽排空后才把作业置为 parked；enqueue 只接受 parked 作业。修复后，用户暂停的作业仍在 reclaiming 时，继续命令清除暂停意图并受理，排空后作业直接转为 ready。修复版 ${fixed.length} 次中 ${accepted(fixed)} 次首个请求即返回 200，响应后作业为 ${esc(states)}${residual ? `；其余 ${esc(residual)}，客户端持有的版本已被取代。Web 客户端随后用冲突返回的当前版本立即重试一次，驱动按同一规则重试后 ${webOk}/${fixed.length} 次一次点击即生效` : "；本轮未落入 parked 版本先提交的窗口，落入时 Web 客户端用冲突返回的当前版本立即重试一次，Agent 照旧核对可继续状态"}。两版每次都完成，${once ? "计算与收尾各执行一次" : "计算与收尾出现重复执行"}，领取 ${claims} 次；从看到 paused 到完成的中位耗时由 ${Math.round(median(base.map((t) => t.completedMs)))} ms 降到 ${Math.round(median(fixed.map((t) => t.completedMs)))} ms。<a href="${fixUrl}/apps/agent/src/compass_agent/runtime/run_scheduler.py#L129">排空期间受理继续</a> · <a href="${fixUrl}/apps/agent/src/compass_agent/runtime/commands.py#L74">只对用户暂停生效</a> · <a href="${fixUrl}/apps/agent/tests/replica_e2e/runtime_e2e.py#L449">端到端回归测试</a> · <a href="${rootUrl}/blob/aa54aba5f0333633081c30518cfbe7a6339e8b62/apps/web/src/client/durable-analysis.ts#L30">Web 继续重试</a> · <a href="${baseUrl}/apps/agent/src/compass_agent/runtime/run_scheduler.py#L142">基线 enqueue 的作业状态检查</a></p>`;
}

function redisFullSection(before, after, rootUrl) {
  const pick = (d) => d.rounds.map((r) => r.diagnostics.redisFull);
  const [base, fixed] = [pick(before), pick(after)];
  const rows = [...base, ...fixed];
  const stalled = rows.filter((r) => r.afterTenSeconds.join("/") === "created/ready/0").length;
  const count = (list, test) => list.filter(test).length;
  const deliveryLines = (r) =>
    r.agentNonAccessLogLines.filter((line) => line.startsWith("runtime.delivery_failed"));
  const related = (r) => r.agentNonAccessLogLines.filter((line) => line.includes(r.runId));
  const silent = (r) => related(r).length === 0 && deliveryLines(r).length === 0;
  const unrelated = (list) =>
    list.reduce(
      (sum, r) =>
        sum +
        r.agentNonAccessLogLines.filter(
          (line) => line.includes("analysis.run.supervisor") && !line.includes(r.runId),
        ).length,
      0,
    );
  const refused = (r) => r.secondSubmit[0] === 503 && r.secondSubmit[1] === "runtime_unavailable";
  const range = (values) =>
    `${Math.round(Math.min(...values))}～${Math.round(Math.max(...values))}`;
  const oom = rows.map((r) => r.redisOomRejections);
  const highs = after.rounds.map((r) => r.diagnostics.redisHighWater);
  const hw = (list) => {
    const items = (list === base ? before : after).rounds.map(
      (r) => r.diagnostics.redisHighWater.submit,
    );
    const accepted = items.filter((i) => i[0] === 202).length;
    const refused = items.filter(
      (i) => i[0] === 429 && i[1] === "runtime_stream_backpressure",
    ).length;
    return `${items.length} 次中 ${accepted} 次 202、${refused} 次 429`;
  };
  const flaps = count(
    fixed,
    (r) =>
      r.agentNonAccessLogLines.filter((l) => l.startsWith("runtime.delivery_failed")).length > 1,
  );
  const fixedDelivery = fixed.flatMap(deliveryLines);
  const fixedRounds = count(fixed, (r) => deliveryLines(r).length > 0);
  const explicit = fixed.reduce(
    (n, r) => n + deliveryLines(r).filter((l) => l.includes(r.runId)).length,
    0,
  );
  const merged = fixedDelivery.length - explicit;
  const ttl = [before, after]
    .flatMap((d) => d.rounds.flatMap((r) => r.diagnostics.pauseResume))
    .every((t) => t.streamTtl === -1);
  const note = (list) =>
    unrelated(list)
      ? `（另有 ${unrelated(list)} 行属于上一个已完成用例：它收尾投递时恰逢上限生效，supervisor 记录 runtime_unavailable）`
      : "";
  const baseUrl = `${rootUrl}/blob/${before.revision}`,
    fixUrl = `${rootUrl}/blob/672b55db481396285019046b54f32902852abe18`;
  return `<h3>Redis 写满后，新任务被受理却一直不执行</h3><p>部署配置给 Redis 设置 256 MB 上限且不淘汰键。终态 Run 的事件流保留一小时，暂停或等待审批的 Run 的事件流没有过期时间${ttl ? "（评测中暂停 Run 的 TTL 均为 -1）" : ""}，内存只能靠终态过期释放。评测把隔离 Redis 的上限设为当前用量加 2 KB 后提交新任务：两版 ${rows.length} 次首份提交都返回 202，10 秒后 ${stalled} 次仍为 created / ready、领取 0 次，Redis 每次拒绝 ${Math.min(...oom) === Math.max(...oom) ? oom[0] : `${Math.min(...oom)}～${Math.max(...oom)}`} 次写入。基线 ${base.length} 次中 ${count(base, (r) => r.readyzHttp === 200)} 次 /readyz 仍为 200，第二份提交 ${count(base, (r) => r.secondSubmit[0] === 202)} 次照样返回 202，${count(base, silent)} 次 Agent 没有输出与该任务相关的日志${note(base)}。原因是分布式投递用 gather(return_exceptions=True) 丢弃异常，领取时又跳过仍有未投递事件的 Run。修复后 tick 逐项检查投递结果，Redis 写入失败时记录一次 runtime.delivery_failed 并让副本未就绪：修复版 ${fixed.length} 次中 ${count(fixed, (r) => r.readyzHttp === 503)} 次 /readyz 为 503，${count(fixed, refused)} 次第二份提交返回 503 runtime_unavailable；修复版共 ${fixedDelivery.length} 行、覆盖 ${fixedRounds} 轮 runtime.delivery_failed，其中 ${explicit} 行显式列出受阻 Run、另 ${merged} 行为 runs=2 的合并失败段${note(fixed)}${flaps ? `；其中 ${flaps} 次 Redis 用量回落让个别写入成功，就绪短暂恢复、任务被领取，随后再次写入失败，就绪重新变为 503` : ""}。解除上限后，基线 ${range(base.map((r) => r.recoveredMs))} ms、修复版 ${range(fixed.map((r) => r.recoveredMs))} ms 内自动完成。首份提交仍在下一次 tick 前得到 202 并排队。为了在写满之前就停止受理，随后加入内存水位：用量达到 maxmemory 的 80% 记录告警，90% 起新提交返回 429。评测把上限设为当前用量的 1/0.93 后提交，基线 ${hw(base)}，修复版 ${hw(fixed)}；修复版 /readyz ${count(highs, (r) => r.readyzHttp === 200)}/${highs.length} 次保持 200，${count(highs, (r) => r.agentNonAccessLogLines.some((l) => l.startsWith("runtime.admission_paused")))} 次记录了告警与停受理。未结束 Run 的流不过期、按需从 PostgreSQL 重建事件流本次未实施。<a href="${fixUrl}/apps/agent/src/compass_agent/runtime/redis_stream.py#L296">检查投递结果</a> · <a href="${fixUrl}/apps/agent/src/compass_agent/runtime/durable_service.py#L409">就绪变化日志</a> · <a href="${fixUrl}/apps/agent/tests/replica_e2e/runtime_e2e.py#L500">端到端回归测试</a> · <a href="${rootUrl}/blob/${after.revision}/apps/agent/src/compass_agent/runtime/durable_service.py#L425">内存水位</a> · <a href="${baseUrl}/apps/agent/src/compass_agent/runtime/redis_stream.py#L282">基线丢弃投递异常</a> · <a href="${baseUrl}/apps/agent/src/compass_agent/runtime/run_scheduler.py#L281">领取时跳过未投递 Run</a> · <a href="${baseUrl}/deploy/redis/redis.conf#L8">Redis 内存配置</a></p>`;
}

function resultsTable(before, after) {
  const rows = cases
    .map(([key, label]) => {
      const a = before.summary[key],
        b = after.summary[key];
      const ms = (v) => (v == null ? "—" : v.toFixed(1));
      return `<tr><td>${key}</td><td>${label}</td><td>${a.passed}/${a.total}</td><td>${b.passed}/${b.total}</td><td>${ms(a.medianMs)}</td><td>${ms(b.medianMs)}</td><td>${ms(a.medianRequestMs)}</td><td>${ms(b.medianRequestMs)}</td></tr>`;
    })
    .join("");
  return `<div class="table-wrap" tabindex="0"><table><thead><tr><th>用例</th><th>操作与结果</th><th>基线通过</th><th>修复通过</th><th>场景基线 / ms</th><th>场景修复 / ms</th><th>关键请求基线 / ms</th><th>关键请求修复 / ms</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

async function build() {
  const loadJson = async (file) => JSON.parse(await readFile(join(feature, file), "utf8"));
  const [before, after, chat] = await Promise.all(
    ["test/baseline.json", "test/improved.json", "test/ordinary.json"].map(loadJson),
  );
  if (before.driverSha256 !== after.driverSha256 || before.rounds.length !== after.rounds.length)
    throw new Error("Evaluation inputs differ");
  await writeScreenshots(before, after);
  const css = await readFile(join(here, "reader.css"), "utf8"),
    js = await readFile(join(here, "reader.js"), "utf8");
  const sourceTexts = await Promise.all(
    documents.map((d) => readFile(join(feature, d.file), "utf8")),
  );
  async function shell(title, subtitle, body) {
    const raw = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(title)}</title><style>${css}</style></head><body><section class="hero"></section><main class="document">${body}</main><dialog aria-labelledby="search-title"><h3 id="search-title">检索文档</h3><label>章节或正文关键词<input type="search" autocomplete="off"></label><nav data-hits aria-label="匹配章节"></nav><form method="dialog"><button>关闭</button></form></dialog><script>${js}</script></body></html>`;
    const rendered = await applyCourseReader(raw, { title, subtitle });
    return prettier.format(rendered, {
      ...(await prettier.resolveConfig(join(feature, "index.html"), { editorconfig: true })),
      parser: "html",
    });
  }
  const indexOfDesign = documents.findIndex((d) => d.id === "design");
  let ordinal = 0;
  const tech = markdown(sourceTexts[indexOfDesign], documents[indexOfDesign].file, true).replace(
    /<h2>/g,
    () => `<h2 id="section-${++ordinal}">`,
  );
  await writeFile(
    join(feature, "design/TECH_DESIGN.html"),
    await shell(
      "Agent Runtime 的断线续传与命令回执",
      "技术设计 · 第五篇基线 · 需求、取舍与验证",
      tech + '<p><a href="../index.html">返回完整评测报告</a></p>',
    ),
  );
  const normal = ["C01", "C02", "C06"],
    boundary = cases.map(([id]) => id).filter((id) => !normal.includes(id));
  const passed = (d, ids) => ids.reduce((s, k) => s + d.summary[k].passed, 0);
  const total = (d, ids) => d.rounds.length * ids.length;
  const ratio = (d, ids) => `${passed(d, ids)}/${total(d, ids)}`;
  const dup = (d) =>
    d.rounds.reduce((s, r) => s + r.cases.C03.duplicatePackets + r.cases.C04.duplicatePackets, 0);
  // The baseline Web never retried a resume; the retry rule only applies to the fixed client.
  const pauseOk = (d, web) => {
    const list = d.rounds.flatMap((r) => r.diagnostics.pauseResume);
    return `${list.filter((t) => t.http === 200 || (web && t.webRetryHttp === 200)).length}/${list.length}`;
  };
  const refusedOk = (d) =>
    `${d.rounds.filter((r) => r.diagnostics.redisFull.secondSubmit[0] === 503).length}/${d.rounds.length}`;
  const rootUrl = "https://github.com/I-am-Groot-Tree/compass";
  const firstFix = "01d887712e8bf4edcd691917e6d10e1cb6311ae4",
    secondFix = "c04269d009411433f4cfb81f6cf8fdae9ccb497b";
  const core = `${rootUrl}/commit/${firstFix}`,
    followUp = `${rootUrl}/commit/${secondFix}`,
    pauseFix = `${rootUrl}/commit/7547304dc60d58ab1363868e6772837a5e3af21a`,
    redisFix = `${rootUrl}/commit/672b55db481396285019046b54f32902852abe18`,
    listFix = `${rootUrl}/commit/40742dd64f62694866fecfd69d59406ac6a3725a`,
    webFix = `${rootUrl}/commit/aa54aba5f0333633081c30518cfbe7a6339e8b62`,
    memoryFix = `${rootUrl}/commit/${after.revision}`,
    compare = `${rootUrl}/compare/${before.revision}...${after.revision}`,
    branch = `${rootUrl}/tree/homework/chapter-05`;
  const heading = (n, s) => `<h2 id="section-${n}">${s}</h2>`;
  const assets = documents
    .map(
      (d, i) =>
        `<details class="asset" id="${d.id}"><summary>${d.label}</summary><article>${markdown(sourceTexts[i], d.file)}</article></details>`,
    )
    .join("");
  async function figure(file, alt) {
    const data = await readFile(join(feature, "test/evidence", file));
    return `<figure><a href="test/evidence/${file}"><img src="data:image/png;base64,${data.toString("base64")}" width="1200" alt="${alt}"></a><figcaption>${alt}　<a href="test/evidence/${file}">打开原图</a></figcaption></figure>`;
  }
  const [logs, trace, events] = await Promise.all([
    figure(
      "resume-http.png",
      "同一恢复命令在事件到期后的第二次请求，基线返回 409，修复版返回 200。",
    ),
    figure(
      "run-timeline.png",
      "Agent 诊断接口返回的 Run Timeline：调度、步骤、执行尝试，以及暂停和恢复两条命令回执。",
    ),
    figure("run-events.png", "同一 Run 推送给客户端的状态事件：先到达暂停态，再恢复运行并完成。"),
  ]);
  const steps = sourceTexts[documents.findIndex((d) => d.id === "implementation")]
    .split("## 本地复现")[1]
    .split("## 回退")[0];
  const meta = `<p class="links"><a href="${branch}">作业分支</a><a href="${core}">核心提交 ${firstFix.slice(0, 7)}</a><a href="${followUp}">修正与回归测试 ${secondFix.slice(0, 7)}</a><a href="${pauseFix}">暂停后继续修复 7547304</a><a href="${redisFix}">Redis 写满修复 672b55d</a><a href="${listFix}">会话列表修复 40742dd</a><a href="${webFix}">Web 继续重试 aa54aba</a><a href="${memoryFix}">内存水位 ${after.revision.slice(0, 7)}</a><a href="${compare}">相对基线的全部改动</a><a href="design/TECH_DESIGN.html">独立技术方案</a><a href="#section-5">SDD 设计资产</a></p>`;
  const body = [
    heading(1, "评测结果"),
    `<p>同一组 10 项用例在两个版本各运行 ${before.rounds.length} 轮。五项基线失败分别出现在断线续传、游标归属与恢复命令重试。修复版 ${passed(
      after,
      cases.map((c) => c[0]),
    )} 项次全部通过。下列数据从左到右为基线与修复版。</p>`,
    `<dl class="numbers"><div><dt>正常场景成功</dt><dd>${ratio(before, normal)} → ${ratio(after, normal)}</dd></div><div><dt>异常场景收敛</dt><dd>${ratio(before, boundary)} → ${ratio(after, boundary)}</dd></div><div><dt>重复事件包</dt><dd>${dup(before)} → ${dup(after)}</dd></div><div><dt>暂停后点一次继续即生效</dt><dd>${pauseOk(before, false)} → ${pauseOk(after, true)}</dd></div><div><dt>Redis 写满后拒绝新提交</dt><dd>${refusedOk(before)} → ${refusedOk(after)}</dd></div><div><dt>接近上限时新提交被拒</dt><dd>${before.rounds.filter((r) => r.diagnostics.redisHighWater.submit[0] === 429).length}/${before.rounds.length} → ${after.rounds.filter((r) => r.diagnostics.redisHighWater.submit[0] === 429).length}/${after.rounds.length}</dd></div><div><dt>读 4 条会话的 SELECT</dt><dd>${before.rounds[0].sessionListSelects["4"]} → ${after.rounds[0].sessionListSelects["4"]}</dd></div></dl>`,
    meta,
    heading(2, "五个问题的证据与处置"),
    `<p>五个问题均已修复，下列每项先给基线的复现结果，再给修复版的同口径结果。</p>`,
    `<h3>断线后收到了已经确认的事件</h3><p>Agent 每个事件流最长保持 60 秒，运行更久的任务一定会重连。Agent 和 BFF 在帧上发出 Run ID 与原生 Redis 游标；按 SSE 规范自动重连的客户端（如浏览器 EventSource）会把这个值放入 Last-Event-ID，基线却仍从 URL 的 after 开始读，两次读取发生重叠。Compass 自带的 Web 客户端用显式 after 重连，不受影响。三轮中途重连重复 ${before.rounds.reduce((sum, r) => sum + r.cases.C03.duplicatePackets, 0)} 个包，三轮尾部重连重复 ${before.rounds.reduce((sum, r) => sum + r.cases.C04.duplicatePackets, 0)} 个。修复后，BFF 转发该头，Agent 先核对 Run 归属，再从确认位置的下一包开始读。<a href="${rootUrl}/blob/${after.revision}/apps/agent/src/compass_agent/api/sessions.py#L220">Agent 事件入口</a> · <a href="${rootUrl}/blob/${after.revision}/apps/web/src/server/http/durable-analysis-handler.ts#L192">BFF 转发</a></p>`,
    `<h3>“继续”已生效，延迟重试却得到错误</h3><p>暂停的 Run 已经继续并完成。客户端重发原命令时，基线先检查已到期的 Redis 流，返回 409 history_reload_required。修复版先复核身份并查 PostgreSQL 的持久回执，三轮都返回原版本的 200 回执。同一请求 ID 修改参数仍被拒绝，首次恢复也继续核查检查点与流。自带 Web 的继续按钮每次生成新请求 ID，受影响的是回执丢失后按原请求 ID 重试的 API 调用方。<a href="${rootUrl}/blob/${after.revision}/apps/agent/src/compass_agent/runtime/commands.py#L23">命令回执与控制事务</a> · <a href="${rootUrl}/blob/${after.revision}/apps/agent/tests/replica_e2e/runtime_e2e.py#L354">端到端回归测试</a></p>`,
    sessionListSection(before, after, rootUrl),
    pauseResumeSection(before, after, rootUrl),
    redisFullSection(before, after, rootUrl),
    heading(3, "十项用例的前后对照"),
    `<p>通过数按独立环境中的三轮计算。场景耗时是整个用例的中位数，包含提交、等待执行器到达断点、暂停和轮询状态，三轮之间波动较大；C06、C09、C10 的场景差异来自这些准备步骤。关键请求耗时只计被测的那次 HTTP 请求：C02～C05 为事件流请求，C06～C09 为恢复请求，C10 取两个并发请求中较慢的一个；C01 没有单一的关键请求。时长用于本机复现，不估算线上延迟。</p>`,
    resultsTable(before, after),
    `<p>异常收敛指响应与任务状态均符合预期。C08 两版都返回 409，只有修复版给出正确的 request_conflict。C09 检查新请求缺流后仍为 paused / parked。C10 校验并发返回同一回执，并从执行审计核对原计算和收尾各发生一次。</p>`,
    heading(4, "运行记录与时间线"),
    logs,
    trace,
    events,
    `<p>三张图都是把第一轮的原始记录排版后截图：Uvicorn 访问日志、Agent 诊断接口 <code>/runs/{id}/timeline</code> 的 JSON 响应，以及 SSE 中的 run.upsert 报文。原始数据保存在下方 JSON 中。控制评测复用真实 API、PostgreSQL、Redis 和消费者，由可控执行器完成 190 × 2 = 380 分的确定性任务。C07 将终态的一小时 TTL 在本轮隔离环境缩短至 1 毫秒；C09 向已暂停的活动流注入丢失故障。</p>`,
    `<h3>普通 Chat 单独实跑</h3><p>通过完整 Agent 执行器、LiteLLM 与本地 OpenAI 协议上游提交“${esc(chat.question)}”。运行状态为 <code>${esc(chat.status)}</code>，助手消息为 <code>${esc(chat.assistantStatus)}</code>，实际回答为“${esc(chat.answer)}”。三天演示数据已从数据库读回，共 ${chat.demo.orders} 单。<a href="test/ordinary.json">普通 Run 记录</a></p>`,
    `<p class="links"><a href="test/baseline.json">基线三轮原始 JSON</a><a href="test/improved.json">修复版三轮原始 JSON</a><a href="${branch}/${relative(root, feature)}/test">评测脚本与证据目录</a></p>`,
    heading(5, "SDD 设计与验收资产"),
    assets,
    heading(6, "代码与本地复现"),
    meta,
    markdown(steps, "IMPLEMENTATION.md"),
  ].join("\n");
  await writeFile(
    join(feature, "index.html"),
    await shell(
      "Compass Agent Runtime 稳定性报告",
      "第五篇 · 作业二　｜　断线续传、恢复重试、暂停后继续、Redis 写满可见、内存水位与会话列表查询",
      body,
    ),
  );
}

await build();
