import type { components } from "../generated/api";

export type AvailableSkillItem = components["schemas"]["AvailableSkillItem"];
export type ToolSelection = components["schemas"]["ToolSelection"];

export const MAX_SELECTED_SKILLS = 2;

export type SlashCommandOption =
  | {
      id: string;
      kind: "skill";
      command: string;
      title: string;
      summary: string;
      skill: AvailableSkillItem;
    }
  | {
      id: "mode:goal";
      kind: "goal";
      command: "/goal";
      title: string;
      summary: string;
    };

const GOAL_OPTION: SlashCommandOption = {
  id: "mode:goal",
  kind: "goal",
  command: "/goal",
  title: "Goal · 目标模式",
  summary: "设定目标，确认后持续推进",
};

/** Match leading `/` command prefix without spaces; returns matching workspace skills + `/goal`. */
export function matchSlashCommands(
  question: string,
  skills: readonly AvailableSkillItem[],
  selectedSkillIds: readonly string[] = [],
): SlashCommandOption[] {
  if (!/^\/\S*$/u.test(question)) return [];
  const rawQuery = question.slice(1).trim().toLowerCase();
  const selectedSet = new Set(selectedSkillIds);
  const options: SlashCommandOption[] = [];

  for (const item of skills) {
    if (selectedSet.has(item.id) || selectedSet.has(item.slug)) continue;
    const cmdBare = item.slashCommand.replace(/^\//, "").toLowerCase();
    const matched =
      !rawQuery ||
      cmdBare.startsWith(rawQuery) ||
      item.slug.toLowerCase().includes(rawQuery) ||
      item.title.toLowerCase().includes(rawQuery);
    if (matched) {
      options.push({
        id: item.id,
        kind: "skill",
        command: item.slashCommand,
        title: item.title,
        summary: item.summary,
        skill: item,
      });
    }
  }

  if (!rawQuery || "goal".startsWith(rawQuery) || "目标模式".includes(rawQuery)) {
    options.push(GOAL_OPTION);
  }

  return options;
}

export function matchesAnySlashCommand(
  question: string,
  skills: readonly AvailableSkillItem[],
  selectedSkillIds: readonly string[] = [],
): boolean {
  return matchSlashCommands(question, skills, selectedSkillIds).length > 0;
}

export function cycleCommandIndex(current: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return 0;
  const safeCurrent = current >= 0 && current < total ? current : 0;
  return (safeCurrent + delta + total) % total;
}

export function normalizeToolSelection(selection?: Partial<ToolSelection> | null): ToolSelection {
  return {
    packs: [...(selection?.packs ?? [])],
    workflowIds: [...(selection?.workflowIds ?? [])],
    mcpServerIds: [...(selection?.mcpServerIds ?? [])],
    skillIds: [...(selection?.skillIds ?? [])],
  };
}

export function withSelectedSkill(
  selection: Partial<ToolSelection> | null | undefined,
  skillId: string,
): { next: ToolSelection; exceeded: boolean } {
  const base = normalizeToolSelection(selection);
  const currentIds = base.skillIds ?? [];
  if (currentIds.includes(skillId)) {
    return { next: base, exceeded: false };
  }
  if (currentIds.length >= MAX_SELECTED_SKILLS) {
    return { next: base, exceeded: true };
  }
  return {
    next: {
      ...base,
      skillIds: [...currentIds, skillId],
    },
    exceeded: false,
  };
}

export function withoutSelectedSkill(
  selection: Partial<ToolSelection> | null | undefined,
  skillId: string,
): ToolSelection {
  const base = normalizeToolSelection(selection);
  return {
    ...base,
    skillIds: (base.skillIds ?? []).filter((id) => id !== skillId),
  };
}
