-- CreateTable: Persistent Headless Runs & Daily ETL Executions
CREATE TABLE IF NOT EXISTS "headless_runs" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v7(),
    "session_id" VARCHAR(100) NOT NULL DEFAULT '',
    "user_id" VARCHAR(100) NOT NULL,
    "status" VARCHAR(40) NOT NULL,
    "prompt" TEXT NOT NULL,
    "workflow_id" VARCHAR(100),
    "files" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "allowed_providers" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "reply_message_id" VARCHAR(100),
    "callback_url" VARCHAR(1000),
    "notify_telegram_chat_id" BIGINT,
    "result_text" TEXT,
    "error_message" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "headless_runs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "idx_headless_runs_user_created"
  ON "headless_runs" ("user_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_headless_runs_status_updated"
  ON "headless_runs" ("status", "updated_at" DESC);
