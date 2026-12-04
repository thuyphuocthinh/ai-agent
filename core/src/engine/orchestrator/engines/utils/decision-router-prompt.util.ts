import { AvailableAgentDto } from '../../../../contracts/dtos/supervisor.dto';
import { ChatHistoryTurnDto } from '../../../../contracts/dtos/message-client.dto';
import { WorkflowSummaryDto } from '../../../../contracts/dtos/workflow.dto';
import { DecisionClassificationInput } from '../../../../contracts/engine/decision-classifier.interface';

const MAX_PROMPT_CHARS = 1500;
const MAX_HISTORY_TURNS = 3;
const MAX_HISTORY_TURN_CHARS = 240;

function formatWorkflowList(workflows: readonly WorkflowSummaryDto[]): string {
  if (workflows.length === 0) {
    return '(Không có workflow khả dụng)';
  }
  return workflows
    .map(
      (wf) => `- ${wf.id} (${wf.name}): ${wf.description ?? 'Không có mô tả'}`,
    )
    .join('\n');
}

function formatAgentList(agents: readonly AvailableAgentDto[]): string {
  if (agents.length === 0) {
    return '(Không có agent ngoài)';
  }
  return agents
    .map((a) => `- ${a.provider} (${a.label}): ${a.description}`)
    .join('\n');
}

function formatRecentHistory(history?: readonly ChatHistoryTurnDto[]): string {
  if (!history || history.length === 0) {
    return '';
  }
  return history
    .slice(-MAX_HISTORY_TURNS)
    .map((turn) => `${turn.role}: ${turn.text.slice(0, MAX_HISTORY_TURN_CHARS)}`)
    .join('\n');
}

export function buildDecisionRouterPrompt(
  input: DecisionClassificationInput,
): string {
  const sections: string[] = [
    `[YÊU CẦU HIỆN TẠI]\n${input.prompt.slice(0, MAX_PROMPT_CHARS)}`,
  ];

  const recentHistory = formatRecentHistory(input.history);
  if (recentHistory) {
    sections.push(`[LỊCH SỬ GẦN ĐÂY]\n${recentHistory}`);
  }

  sections.push(
    `[FIXED WORKFLOWS KHẢ DỤNG]\n${formatWorkflowList(input.workflows)}`,
  );
  sections.push(`[AGENTS KHẢ DỤNG]\n${formatAgentList(input.agents)}`);

  return sections.join('\n\n');
}
