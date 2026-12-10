# Backend Hygiene Checklist — NestJS & Node.js

> Distilled from `nestjs/agent-skills` (`nestjs-feature`, `nestjs-data`, `nestjs-auth`, `nestjs-production`, `nestjs-testing`) and `goldbergyoni/nodebestpractices`.

---

## 1. `nestjs-feature` — Thin Controllers, DI & Strict DTO Validation (CRITICAL)

- Controllers only parse validated DTOs, delegate to Services, and return mapped responses. Never place business logic or DB queries in controllers.
- Always inject dependencies via constructor (`private readonly`); never instantiate services with `new`.
- Configure `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })` globally; never accept `@Body() body: any`.

- **❌ Incorrect:**
```ts
@Post()
async create(@Body() body: any) {
  if (!body.email) throw new Error('Invalid email'); // untyped, leaks 500, bypasses DI/pipe
  return this.repo.save(body);
}
```

- **✅ Correct:**
```ts
@Post()
async create(@Body() dto: CreateUserDto): Promise<UserResponseDto> {
  return this.userService.create(dto);
}
```

---

## 2. `nestjs-data` — N+1 Queries, Transactions, Pagination & DTO Mapping (CRITICAL)

- **Eliminate N+1 queries**: never query DB inside `for` / `map` loops; batch with `IN (...)`, `include`, or relations.
- **Explicit transaction boundaries**: wrap multi-write mutations inside `$transaction` / `QueryRunner`.
- **Paginate all list queries**: never call unbounded `findMany()` without `take`/`limit`.
- **Map response DTOs**: never return raw ORM entities (prevents exposing `passwordHash` or internal columns).

- **❌ Incorrect:**
```ts
// N+1 query + unbounded fetch + exposes raw entity
const orders = await this.prisma.order.findMany();
for (const order of orders) {
  order.items = await this.prisma.orderItem.findMany({ where: { orderId: order.id } });
}
return orders;
```

- **✅ Correct:**
```ts
const orders = await this.prisma.order.findMany({
  take: limit,
  skip: offset,
  include: { items: true },
  orderBy: { createdAt: 'desc' },
});
return orders.map(toOrderResponseDto);
```

---

## 3. `nestjs-auth` — Constant-Time Secret Compare & Guards (CRITICAL)

- Enforce authentication and authorization via `@UseGuards(...)`, never buried inside controller bodies.
- Use `crypto.timingSafeEqual` over equal-length SHA-256 digests when comparing API keys or webhook signatures (never `===`).
- Return uniform responses for invalid email vs. invalid password to prevent user enumeration.

- **❌ Incorrect:**
```ts
if (signatureHeader !== process.env.WEBHOOK_SECRET) {
  throw new UnauthorizedException('Invalid signature');
}
```

- **✅ Correct:**
```ts
import { createHash, timingSafeEqual } from 'node:crypto';

function safeCompare(given: string, expected: string): boolean {
  const digest = (val: string) => createHash('sha256').update(val).digest();
  return timingSafeEqual(digest(given), digest(expected));
}
```

---

## 4. `nestjs-production` — Typed Exceptions, Structured Logging & Shutdown (HIGH)

- Throw NestJS built-in HTTP exceptions (`NotFoundException`, `BadRequestException`, `ConflictException`, `ForbiddenException`), never raw `new Error(...)`.
- Call `app.enableShutdownHooks()` in `main.ts` so DB pools and queues drain gracefully on `SIGTERM`.
- Use NestJS `Logger` (never `console.log`) and never log secrets, tokens, or PII.
