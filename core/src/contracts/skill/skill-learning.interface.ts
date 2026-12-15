import {
  EHitlCorrectionAction,
  ESkillProposalDecision,
  ESkillProposalReviewStatus,
  ESkillProposalStatus,
} from '@agent/core/constants';

export const HITL_EDIT_RECORDER = Symbol.for('HITL_EDIT_RECORDER');
export const SKILL_PROPOSAL_REVIEWER = Symbol.for('SKILL_PROPOSAL_REVIEWER');

export type SkillLearningProposalStatus = `${ESkillProposalStatus}`;

export type SkillProposalDecision = `${ESkillProposalDecision}`;

export type SkillProposalReviewStatus = `${ESkillProposalReviewStatus}`;

export type HitlCorrectionActionType = `${EHitlCorrectionAction}`;

export interface HitlArgDiffEntry {
  field: string;
  originalValue: unknown;
  editedValue: unknown;
}

export interface HitlEditEventInput {
  tenantId?: string;
  userId: string;
  checkpointId: string;
  provider: string;
  toolName: string;
  actionType: HitlCorrectionActionType;
  originalArgs: Record<string, unknown>;
  editedArgs: Record<string, unknown>;
}

export interface HitlEditEventRecord {
  id: string;
  tenantId: string;
  userId: string;
  checkpointId: string;
  provider: string;
  toolName: string;
  actionType: HitlCorrectionActionType;
  originalArgs: Record<string, unknown>;
  editedArgs: Record<string, unknown>;
  diffKeys: string[];
  fingerprint: string;
  createdAt: Date;
}

export interface SkillLearningProposalRecord {
  id: string;
  tenantId: string;
  skillSlug: string;
  provider: string;
  toolName: string;
  fingerprint: string;
  proposedRule: string;
  sampleSummary: string | null;
  evidenceCount: number;
  status: SkillLearningProposalStatus;
  notifiedAt: Date | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProposalReviewActionOutcome {
  status: SkillProposalReviewStatus;
  proposal?: SkillLearningProposalRecord;
  appliedSkillSlug?: string;
}

export interface IHitlEditRecorder {
  recordHitlCorrection(input: HitlEditEventInput): Promise<void>;
}

export interface ISkillProposalReviewer {
  aggregatePendingProposals(tenantId?: string): Promise<SkillLearningProposalRecord[]>;
  listProposals(
    status?: SkillLearningProposalStatus,
    tenantId?: string,
  ): Promise<SkillLearningProposalRecord[]>;
  listUnnotifiedPendingProposals(): Promise<SkillLearningProposalRecord[]>;
  markProposalsNotified(ids: readonly string[]): Promise<void>;
  reviewProposal(
    id: string,
    decision: SkillProposalDecision,
    tenantId?: string,
  ): Promise<ProposalReviewActionOutcome>;
}

export interface HitlEditEventRow {
  tenantId: string;
  provider: string;
  toolName: string;
  actionType: string;
  originalArgs: unknown;
  editedArgs: unknown;
  fingerprint: string;
}

export type HitlProposalRow = SkillLearningProposalRecord;

export interface PatternProposalDraft {
  tenantId: string;
  skillSlug: string;
  provider: string;
  toolName: string;
  fingerprint: string;
  proposedRule: string;
  sampleSummary: string;
  evidenceCount: number;
}
