import type { Prisma } from '@prisma/client';
import type {
  HitlOutcomeDto,
  UpdateOrchestrationMessageRequestDto,
} from '../../../contracts/dtos/message-client.dto';
import { asJsonObject } from '../../../common/text/structured-payload.util';

function toJsonValue(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

function patchContentPayloadWithOutcome(
  rawPayload: unknown,
  outcome: HitlOutcomeDto,
): Record<string, unknown> | undefined {
  const payload = asJsonObject(rawPayload);
  if (!payload) return undefined;

  const nextPayload: Record<string, unknown> = {
    ...payload,
    status: outcome.status,
  };
  const existingSpec = asJsonObject(payload.elicitationSpec);
  if (existingSpec && outcome.submittedValues) {
    nextPayload.elicitationSpec = {
      ...existingSpec,
      submittedValues: toJsonValue(outcome.submittedValues),
    };
  }
  return nextPayload;
}

/**
 * Hợp nhất metadata mới (hitlOutcome, steps, toolCalls, routing...) vào metadata
 * hiện có của `ConversationMessage` khi `updateMessage` được gọi.
 */
export function buildUpdatedMessageMetadata(
  existingMetadata: Record<string, unknown>,
  dto: UpdateOrchestrationMessageRequestDto,
): Prisma.InputJsonObject {
  const next: Record<string, unknown> = { ...existingMetadata };

  if (typeof dto.content === 'object' && dto.content !== null) {
    next.contentPayload = toJsonValue(dto.content);
  }
  if (dto.hitlOutcome) {
    next.hitlOutcome = toJsonValue(dto.hitlOutcome);
    const patchedPayload = patchContentPayloadWithOutcome(
      next.contentPayload,
      dto.hitlOutcome,
    );
    if (patchedPayload) {
      next.contentPayload = patchedPayload;
    }
    const existingRootSpec = asJsonObject(next.elicitationSpec);
    if (existingRootSpec && dto.hitlOutcome.submittedValues) {
      next.elicitationSpec = {
        ...existingRootSpec,
        submittedValues: toJsonValue(dto.hitlOutcome.submittedValues),
      };
    }
  }
  if (dto.toolCalls) next.toolCalls = toJsonValue(dto.toolCalls);
  if (dto.steps) next.steps = toJsonValue(dto.steps);
  if (dto.persona) next.persona = toJsonValue(dto.persona);
  if (dto.personas) next.personas = toJsonValue(dto.personas);
  if (dto.routing) next.routing = toJsonValue(dto.routing);
  if (dto.executionTimeMs !== undefined) {
    next.executionTimeMs = dto.executionTimeMs;
  }

  return next as Prisma.InputJsonObject;
}
