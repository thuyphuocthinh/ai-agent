import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { sanitizePrismaError } from '../../../common/errors';
import type {
  HeadlessRunRecord,
  HeadlessRunUpdateInput,
  IHeadlessRunRepository,
} from '../../../contracts';
import { PrismaService } from '../prisma.service';
import {
  buildHeadlessRunUpdateData,
  isValidHeadlessRunUuid,
  mapHeadlessRunRowToRecord,
} from '../utils/prisma-headless-run.mapper';

@Injectable()
export class PrismaHeadlessRunRepository implements IHeadlessRunRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(record: HeadlessRunRecord): Promise<HeadlessRunRecord> {
    try {
      const created = await this.prisma.headlessRun.create({
        data: {
          id: record.runId,
          sessionId: record.sessionId,
          userId: record.userId,
          status: record.status,
          prompt: record.prompt,
          workflowId: record.workflowId ?? null,
          files: record.files ? [...record.files] : [],
          allowedProviders: record.allowedProviders
            ? [...record.allowedProviders]
            : [],
          replyMessageId: record.replyMessageId ?? null,
          callbackUrl: record.callbackUrl ?? null,
          notifyTelegramChatId:
            typeof record.notifyTelegramChatId === 'number'
              ? BigInt(record.notifyTelegramChatId)
              : null,
          resultText: record.resultText ?? null,
          errorMessage: record.errorMessage ?? null,
        },
      });
      return mapHeadlessRunRowToRecord(created);
    } catch (error: unknown) {
      throw sanitizePrismaError(error, 'PrismaHeadlessRunRepository.create');
    }
  }

  async update(
    runId: string,
    patch: HeadlessRunUpdateInput,
  ): Promise<HeadlessRunRecord | null> {
    if (!isValidHeadlessRunUuid(runId)) {
      return null;
    }
    try {
      const updated = await this.prisma.headlessRun.update({
        where: { id: runId },
        data: buildHeadlessRunUpdateData(patch),
      });
      return mapHeadlessRunRowToRecord(updated);
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2025'
      ) {
        return null;
      }
      throw sanitizePrismaError(error, 'PrismaHeadlessRunRepository.update');
    }
  }

  async findById(runId: string): Promise<HeadlessRunRecord | null> {
    if (!isValidHeadlessRunUuid(runId)) {
      return null;
    }
    try {
      const found = await this.prisma.headlessRun.findUnique({
        where: { id: runId },
      });
      return found ? mapHeadlessRunRowToRecord(found) : null;
    } catch (error: unknown) {
      throw sanitizePrismaError(error, 'PrismaHeadlessRunRepository.findById');
    }
  }
}
