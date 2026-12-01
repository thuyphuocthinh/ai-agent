import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { AVAILABLE_AGENTS_SECTION_HEADER } from '../../../constants/prompts/supervisor.prompt';
import { SupervisorPlanningSystemInstructionParams } from '../supervisor.interface';

const PLANNING_SKILL_FILENAME = 'supervisor-planning.skill.md';
const DEFAULT_SKILL_PATH = join(
  __dirname,
  '..',
  '..',
  '..',
  'constants',
  'prompts',
  PLANNING_SKILL_FILENAME,
);

let cachedSkillContent: string | undefined;

/**
 * Đọc nội dung file Planning Skill (.md) 1 lần và cache trong bộ nhớ.
 * Trả về chuỗi rỗng và ghi cảnh báo nếu thiếu file (không làm sập turn lập plan).
 */
export function loadSupervisorPlanningSkill(
  logger?: Logger,
  skillPath: string = DEFAULT_SKILL_PATH,
): string {
  if (skillPath === DEFAULT_SKILL_PATH && cachedSkillContent !== undefined) {
    return cachedSkillContent;
  }

  try {
    const content = readFileSync(skillPath, 'utf8').trim();
    if (skillPath === DEFAULT_SKILL_PATH) {
      cachedSkillContent = content;
    }
    return content;
  } catch (error) {
    logger?.warn(
      `Không đọc được Planning Skill tại "${skillPath}", chạy bằng Core Prompt: ${(error as Error).message}`,
    );
    return '';
  }
}

/** Chỉ dùng cho unit test để reset trạng thái cache giữa các test case. */
export function resetSupervisorPlanningSkillCache(): void {
  cachedSkillContent = undefined;
}

/**
 * Ghép system instruction hoàn chỉnh cho Supervisor.plan() và plan() escalation:
 * Core Prompt (bất biến) + Planning Skill (.md) + Policy Grounding + Runtime Context + Agent List.
 */
export function buildSupervisorPlanningSystemInstruction(
  params: SupervisorPlanningSystemInstructionParams,
): string {
  const {
    corePrompt,
    planningSkill,
    agentListText,
    policyGuidance = '',
    runtimePrompt = '',
  } = params;

  const sections = [corePrompt.trim()];
  if (planningSkill.trim()) {
    sections.push(planningSkill.trim());
  }

  return `${sections.join('\n\n')}${policyGuidance}${runtimePrompt}\n\n${AVAILABLE_AGENTS_SECTION_HEADER}\n${agentListText}`;
}
