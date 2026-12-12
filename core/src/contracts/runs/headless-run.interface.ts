export type HeadlessRunStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'awaiting_auth'
  | 'awaiting_elicitation'
  | 'completed'
  | 'failed';

export type HeadlessWebhookEventType =
  | 'run.completed'
  | 'run.failed'
  | 'run.approval_required'
  | 'run.auth_required'
  | 'run.elicitation_required';

export interface HeadlessRunRecord {
  runId: string;
  sessionId: string;
  userId: string;
  status: HeadlessRunStatus;
  prompt: string;
  workflowId?: string;
  callbackUrl?: string;
  notifyTelegramChatId?: number;
  resultText?: string;
  errorMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface HeadlessRunWebhookPayload {
  event: HeadlessWebhookEventType;
  runId: string;
  sessionId: string;
  status: HeadlessRunStatus;
  text?: string;
  error?: string;
  timestamp: string;
}

export interface StreamDeliveryOutcome {
  status: HeadlessRunStatus;
  webhookEvent: HeadlessWebhookEventType;
  text?: string;
  error?: string;
}
