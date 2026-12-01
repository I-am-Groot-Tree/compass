import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { goalSubmission } from "../src/client/analysis-goal-mode";
import {
  MAX_SELECTED_SKILLS,
  cycleCommandIndex,
  matchSlashCommands,
  matchesAnySlashCommand,
  withSelectedSkill,
  withoutSelectedSkill,
  type AvailableSkillItem,
} from "../src/client/analysis-skill-commands";
import { isDurableAnalysisRoute } from "../src/server/http/durable-analysis-handler";

const sampleSkills: AvailableSkillItem[] = [
  {
    id: "builtin:anomaly_attribution",
    slug: "anomaly_attribution",
    title: "经营异动多维归因诊断",
    slashCommand: "/attribution",
    summary: "面向核心经营指标异常波动执行多维贡献度拆解与跨源验真。",
    recommendedTools: ["resolve_semantics", "query_metric", "python_analysis"],
  },
];

describe("Lesson 29 slash skill commands and selection constraints", () => {
  it("matches leading slash commands for workspace skills and Goal mode without false positives", () => {
    const allAtRoot = matchSlashCommands("/", sampleSkills);
    expect(allAtRoot.map((item) => item.command)).toEqual(["/attribution", "/goal"]);

    const attrFiltered = matchSlashCommands("/att", sampleSkills);
    expect(attrFiltered.map((item) => item.command)).toEqual(["/attribution"]);

    const titleFiltered = matchSlashCommands("/归因", sampleSkills);
    expect(titleFiltered.map((item) => item.id)).toEqual(["builtin:anomaly_attribution"]);

    const goalFiltered = matchSlashCommands("/go", sampleSkills);
    expect(goalFiltered.map((item) => item.command)).toEqual(["/goal"]);

    for (const nonCommand of [
      "",
      "毛利率/销售额",
      "https://compass.local/a",
      "/attribution 华东",
    ]) {
      expect(matchesAnySlashCommand(nonCommand, sampleSkills)).toBe(false);
    }
  });

  it("hides already-selected skills from duplicate slash suggestions and cycles keyboard indices", () => {
    const remaining = matchSlashCommands("/", sampleSkills, ["builtin:anomaly_attribution"]);
    expect(remaining.map((item) => item.command)).toEqual(["/goal"]);

    expect(cycleCommandIndex(0, 2, 1)).toBe(1);
    expect(cycleCommandIndex(1, 2, 1)).toBe(0);
    expect(cycleCommandIndex(0, 2, -1)).toBe(1);
    expect(cycleCommandIndex(0, 0, 1)).toBe(0);
  });

  it("enforces max 2 selected skills per run and preserves skillIds in goalSubmission", () => {
    const first = withSelectedSkill(undefined, "builtin:anomaly_attribution");
    expect(first.exceeded).toBe(false);
    expect(first.next.skillIds).toEqual(["builtin:anomaly_attribution"]);

    // Duplicate selection is idempotent
    const dup = withSelectedSkill(first.next, "builtin:anomaly_attribution");
    expect(dup.exceeded).toBe(false);
    expect(dup.next.skillIds).toEqual(["builtin:anomaly_attribution"]);

    const second = withSelectedSkill(first.next, "builtin:second_skill");
    expect(second.exceeded).toBe(false);
    expect(second.next.skillIds).toHaveLength(MAX_SELECTED_SKILLS);

    const third = withSelectedSkill(second.next, "builtin:third_skill");
    expect(third.exceeded).toBe(true);
    expect(third.next.skillIds).toEqual(["builtin:anomaly_attribution", "builtin:second_skill"]);

    const removed = withoutSelectedSkill(second.next, "builtin:anomaly_attribution");
    expect(removed.skillIds).toEqual(["builtin:second_skill"]);

    const goalWithSkill = goalSubmission("持续排查华东毛利率异常", {
      toolSelection: first.next,
    });
    expect(goalWithSkill.constraints.toolSelection.skillIds).toEqual([
      "builtin:anomaly_attribution",
    ]);
    expect(goalWithSkill.constraints.toolSelection.packs).toContain("long_task");
  });

  it("routes /api/web/v1/analysis/skills through the durable analysis BFF handler", () => {
    const req = new Request(
      "https://compass.local/api/web/v1/analysis/skills?tenantId=t&workspaceId=w",
    );
    expect(isDurableAnalysisRoute("analysis/skills", req)).toBe(true);
  });
});
