---
name: code-hygiene
description: Audit code quality, performance, and security across TypeScript, React, Next.js, Vue 3, NestJS/Node.js, and Testing before generating Phase Delta Previews or completing implementation. Trigger before writing/modifying code, generating a Delta Preview, or running spec-review.
---

# Skill: Code Hygiene Audit (`code-hygiene`)

## When to trigger

- **Mandatory** before generating any **Phase Delta Preview** (`phase-delta-preview`)
- **Mandatory** before marking an implementation phase done or running `spec-review`
- Whenever refactoring, reviewing PR diffs, or optimizing FE/BE code

## Progressive Disclosure Routing

`speckit-ai` pre-filters `references/` to match your project stack (or monorepo sub-projects). Read **only** the reference file(s) present in `references/` that match the files you are modifying:

| Context / File Pattern | Reference to Read (if present) |
|---|---|
| **Always (all code files)** | `references/common-smells.md` |
| **TypeScript / JavaScript (`*.ts`, `*.tsx`, `*.js`, `*.vue`)** | `references/typescript-clean-code.md` |
| **Rust (`*.rs`, `Cargo.toml`)** | `references/rust-clean-code.md` |
| **React UI (`*.tsx`, `*.jsx`, `components/`, `hooks/`)** | `references/frontend-react.md` |
| **Next.js App Router (`app/`, `actions/`, `route.ts`, RSC)** | `references/frontend-nextjs.md` |
| **Vue 3 / Pinia / Router (`*.vue`, `composables/`, `stores/`)** | `references/frontend-vue.md` |
| **Backend (`*.controller.ts`, `*.service.ts`, `*.module.ts`, `*.repository.ts`, `routes/`)** | `references/backend-nestjs.md` |
| **Auth, Payments, DB, Uploads, Config, API Boundaries** | `references/security-audit.md` |
| **Tests (`*.test.*`, `*.spec.*`, `tests/`, `__tests__/`, `e2e/`)** | `references/testing-smells.md` |

## Audit Process

1. Identify the target file paths for the current phase.
2. Read `references/common-smells.md` + `references/typescript-clean-code.md` (for JS/TS) + the matching stack/security/test reference(s) from the table above.
3. Verify every proposed change against the `❌ Incorrect` / `✅ Correct` patterns **before** outputting the Delta Preview or writing to disk:
   - Eliminate duplication, waterfalls, N+1 queries, missing cleanups, leaky defaults, or unsafe types (`any`, `@ts-ignore`, `eslint-disable`).
4. Run the mechanical gate after edits:
   ```bash
   npx speckit-ai hygiene
   ```
   Fix all errors and structural warnings before proceeding.
