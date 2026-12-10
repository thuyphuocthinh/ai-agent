# Security Audit Checklist

> Distilled from `trailofbits/skills` (`insecure-defaults`, `sharp-edges`, `differential-review`). Read this before shipping auth, payments, uploads, DB mutations, config, or public endpoints.

---

## 1. `insecure-defaults` — Fail-Closed Always (CRITICAL)

Never ship fallback credentials, permissive CORS defaults, or fail-open auth checks when env vars or config values are missing.

- **❌ Incorrect:**
```ts
const jwtSecret = process.env.JWT_SECRET || 'dev-secret-change-me';
app.enableCors({ origin: '*' });

function canAccess(user?: User) {
  return user?.isBlocked === true ? false : true; // fail-open if user is undefined!
}
```

- **✅ Correct:**
```ts
const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  throw new Error('FATAL: JWT_SECRET environment variable is required');
}
app.enableCors({ origin: process.env.ALLOWED_ORIGINS?.split(',') ?? [] });

function canAccess(user?: User): boolean {
  if (!user) return false;
  return user.isActive && !user.isBlocked;
}
```

---

## 2. `sharp-edges` — Eliminate Parameter-Swap & Primitive Footguns (HIGH)

Avoid passing multiple primitives of the same type (`string, string, number`) in security-critical APIs where swapped arguments still type-check.

- **❌ Incorrect:**
```ts
// Easy to accidentally swap sourceAccountId and targetAccountId!
await transferFunds(targetId, sourceId, amount);
```

- **✅ Correct:**
```ts
interface TransferParams {
  fromAccountId: AccountId;
  toAccountId: AccountId;
  amountCents: number;
}

await transferFunds({ fromAccountId: sourceId, toAccountId: targetId, amountCents });
```

---

## 3. `differential-review` — IDOR, Ownership & Mass Assignment (CRITICAL)

- **Enforce object-level ownership**: always scope queries/mutations by `userId` / `tenantId`, never trust a client-supplied `id` alone.
- **Prevent mass assignment**: pick explicit allowlisted fields (or `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`), never spread `...req.body` into `.create()` or `.update()`.

- **❌ Incorrect:**
```ts
// IDOR + mass assignment vulnerability!
async updateOrder(id: string, body: Record<string, unknown>) {
  return this.prisma.order.update({ where: { id }, data: body });
}
```

- **✅ Correct:**
```ts
async updateOrder(orderId: string, userId: string, dto: UpdateOrderDto) {
  const result = await this.prisma.order.updateMany({
    where: { id: orderId, userId, status: 'DRAFT' },
    data: { shippingAddress: dto.shippingAddress, note: dto.note },
  });
  if (result.count === 0) throw new NotFoundException('Order not found or cannot be edited');
}
```

---

## 4. Race Conditions (TOCTOU) & Atomic Updates (CRITICAL)

Never check balance/stock in JS and update later without an atomic conditional update or DB transaction (`$transaction`).

- **❌ Incorrect:**
```ts
const product = await db.product.findUnique({ where: { id } });
if (product.stock < qty) throw new BadRequestException('Out of stock');
await db.product.update({ where: { id }, data: { stock: product.stock - qty } });
```

- **✅ Correct:**
```ts
const updated = await db.product.updateMany({
  where: { id, stock: { gte: qty } },
  data: { stock: { decrement: qty } },
});
if (updated.count === 0) throw new ConflictException('Insufficient stock');
```

---

## 5. Secrets, Timing Attacks & Raw SQL (CRITICAL)

- Use `crypto.timingSafeEqual` on equal-length digests when comparing webhook signatures or API tokens — never `===`.
- Never concatenate user input into `$queryRawUnsafe` or SQL strings; use parameterized queries (`$queryRaw` tagged templates / query builders).
- Never log `password`, `token`, `authorization` headers, or full PII objects.
