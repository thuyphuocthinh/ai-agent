import { Logger } from '@nestjs/common';
import { AVAILABLE_AGENTS_SECTION_HEADER } from '../../../constants/prompts/supervisor.prompt';
import {
  buildSupervisorPlanningSystemInstruction,
  loadSupervisorPlanningSkill,
  resetSupervisorPlanningSkillCache,
} from './supervisor-planning-skill.util';

describe('supervisor-planning-skill.util', () => {
  beforeEach(() => {
    resetSupervisorPlanningSkillCache();
  });

  describe('loadSupervisorPlanningSkill', () => {
    it('loads supervisor-planning.skill.md from disk and caches the default content', () => {
      const first = loadSupervisorPlanningSkill();
      const second = loadSupervisorPlanningSkill();

      expect(first).toContain('# Supervisor Planning Skill');
      expect(first).toContain('rationale');
      expect(second).toBe(first);
    });

    it('returns empty string and logs warning when skill file is missing', () => {
      const warn = jest.fn();
      const logger = { warn } as unknown as Logger;

      const content = loadSupervisorPlanningSkill(
        logger,
        '/non-existent/supervisor-planning.skill.md',
      );

      expect(content).toBe('');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain(
        'Không đọc được Planning Skill tại',
      );
    });
  });

  describe('buildSupervisorPlanningSystemInstruction', () => {
    it('combines core prompt, planning skill, policy guidance, runtime context, and agent list in order', () => {
      const result = buildSupervisorPlanningSystemInstruction({
        corePrompt: 'CORE_PROMPT',
        planningSkill: 'PLANNING_SKILL',
        policyGuidance: '\n\nPOLICY_BLOCK',
        runtimePrompt: '\n\nRUNTIME_BLOCK',
        agentListText: '- sql_server (SQL Server): Truy vấn SQL.',
      });

      const coreIdx = result.indexOf('CORE_PROMPT');
      const skillIdx = result.indexOf('PLANNING_SKILL');
      const policyIdx = result.indexOf('POLICY_BLOCK');
      const runtimeIdx = result.indexOf('RUNTIME_BLOCK');
      const headerIdx = result.indexOf(AVAILABLE_AGENTS_SECTION_HEADER);
      const agentsIdx = result.indexOf('- sql_server (SQL Server): Truy vấn SQL.');

      expect(coreIdx).toBeGreaterThanOrEqual(0);
      expect(skillIdx).toBeGreaterThan(coreIdx);
      expect(policyIdx).toBeGreaterThan(skillIdx);
      expect(runtimeIdx).toBeGreaterThan(policyIdx);
      expect(headerIdx).toBeGreaterThan(runtimeIdx);
      expect(agentsIdx).toBeGreaterThan(headerIdx);
    });

    it('omits empty planning skill without leaving extra blank separators', () => {
      const result = buildSupervisorPlanningSystemInstruction({
        corePrompt: 'CORE_PROMPT',
        planningSkill: '   ',
        agentListText: '- compute (Python Compute): Tính toán.',
      });

      expect(result).toBe(
        `CORE_PROMPT\n\n${AVAILABLE_AGENTS_SECTION_HEADER}\n- compute (Python Compute): Tính toán.`,
      );
    });
  });
});
