FROM node:22-slim AS builder
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@12.21.0

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY core/package.json ./core/package.json
RUN pnpm install --frozen-lockfile --filter @agent/core...

COPY core/tsconfig*.json ./core/
COPY core/prisma ./core/prisma
COPY core/src ./core/src

RUN pnpm --filter @agent/core prisma:generate \
  && pnpm --filter @agent/core build

RUN pnpm --filter @agent/core --prod deploy --legacy /prod/core \
  && cp -r /app/core/dist /prod/core/dist \
  && cp -r /app/core/prisma /prod/core/prisma \
  && cd /prod/core \
  && /app/core/node_modules/.bin/prisma generate --schema=prisma/schema.prisma \
  && node -e "const { PrismaClient } = require('@prisma/client'); new PrismaClient();"

FROM node:22-slim AS runner
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
COPY --from=builder --chown=node:node /prod/core ./
RUN mkdir -p /app/data/storage /app/.tmp /app/logs && chown -R node:node /app

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/main.js"]
