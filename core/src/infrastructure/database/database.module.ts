import { Module } from '@nestjs/common';
import { HEADLESS_RUN_REPOSITORY } from '../../contracts';
import { DatabaseService } from './database.service';
import { DatabaseHealthService } from './database-health.service';
import { PrismaService } from './prisma.service';
import { PrismaChatSessionManager } from './adapters/prisma-chat-session.manager';
import { PrismaMessageSink } from './adapters/prisma-message-sink';
import { PrismaCheckpointService } from './adapters/prisma-checkpoint.service';
import { PrismaTriggerClaimService } from './adapters/prisma-trigger-claim.service';
import { PrismaWorkflowStore } from './adapters/prisma-workflow.store';
import { PrismaHeadlessRunRepository } from './adapters/prisma-headless-run.repository';

@Module({
  imports: [],
  providers: [
    DatabaseService,
    DatabaseHealthService,
    PrismaService,
    PrismaChatSessionManager,
    PrismaMessageSink,
    PrismaCheckpointService,
    PrismaTriggerClaimService,
    PrismaWorkflowStore,
    PrismaHeadlessRunRepository,
    {
      provide: HEADLESS_RUN_REPOSITORY,
      useExisting: PrismaHeadlessRunRepository,
    },
  ],
  exports: [
    DatabaseService,
    DatabaseHealthService,
    PrismaService,
    PrismaChatSessionManager,
    PrismaMessageSink,
    PrismaCheckpointService,
    PrismaTriggerClaimService,
    PrismaWorkflowStore,
    PrismaHeadlessRunRepository,
    HEADLESS_RUN_REPOSITORY,
  ],
})
export class DatabaseModule {}
