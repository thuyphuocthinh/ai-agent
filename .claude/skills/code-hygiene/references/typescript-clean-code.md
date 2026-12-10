# TypeScript Clean Code Checklist

> Distilled from `labs42io/clean-code-typescript`. Read this when writing or reviewing any `.ts`, `.tsx`, `.vue`, or `.js` module.

---

## 1. Variables — Meaningful & Explanatory Names (MEDIUM)

- **Avoid mental mapping** (`u`, `d`, `val`, `arr`): name variables for what they represent.
- **Extract explanatory variables** for complex conditions or regexes.
- **Don't repeat context**: inside `class Car`, use `car.color`, not `car.carColor`.

- **❌ Incorrect:**
```ts
const yyyymmdstr = moment().format('YYYY/MM/DD');
const d = users.filter((u) => u.s === 1 && u.a > 18);
```

- **✅ Correct:**
```ts
const currentDate = formatDate(new Date(), 'YYYY/MM/DD');
const activeAdultUsers = users.filter((user) => user.status === UserStatus.Active && user.age > MINIMUM_AGE);
```

---

## 2. Functions — Options Object, No Side Effects (HIGH)

- **Default arguments & destructuring**: avoid `2+` positional booleans/primitives; use a typed options object.
- **Isolate side effects**: never mutate input arguments or shared global state unexpectedly.

- **❌ Incorrect:**
```ts
function createMenu(title: string, body: string, buttonText: string, cancellable: boolean) {
  // ...
}
createMenu('Foo', 'Bar', 'Baz', true);

function addItemToCart(cart: CartItem[], item: CartItem) {
  cart.push({ ...item, date: Date.now() }); // mutates caller's array!
}
```

- **✅ Correct:**
```ts
interface MenuOptions {
  title: string;
  body: string;
  buttonText: string;
  cancellable?: boolean;
}

function createMenu({ title, body, buttonText, cancellable = false }: MenuOptions) {
  // ...
}

function addItemToCart(cart: readonly CartItem[], item: CartItem): CartItem[] {
  return [...cart, { ...item, date: Date.now() }];
}
```

---

## 3. Strict Types & Narrowing — Zero `any` Bypasses (CRITICAL)

- Never use `: any`, `as any`, `Promise<any>`, `any[]`, `@ts-ignore`, or `@ts-nocheck`.
- Use `unknown` + type guards/schema validation, generics, or discriminated unions.

- **❌ Incorrect:**
```ts
function parsePayload(raw: any): any {
  return JSON.parse(raw);
}
```

- **✅ Correct:**
```ts
function isUserEvent(value: unknown): value is { id: string; role: 'admin' | 'member' } {
  return typeof value === 'object' && value !== null && 'id' in value && 'role' in value;
}

function parseUserEvent(raw: string) {
  const parsed: unknown = JSON.parse(raw);
  if (!isUserEvent(parsed)) throw new Error('Invalid user event payload');
  return parsed;
}
```

---

## 4. Objects, Classes & SOLID (HIGH)

- **SRP (Single Responsibility)**: split formatting, persistence, and HTTP mapping into separate classes/modules.
- **OCP (Open/Closed)**: prefer strategy maps or polymorphism over `switch` statements that grow on every new type.
- **DIP (Dependency Inversion)**: depend on interfaces/abstractions, not concrete third-party clients, so business logic stays testable.
- **Composition over inheritance**: compose small services/helpers rather than deep class hierarchies.

- **❌ Incorrect:**
```ts
class ReportService {
  export(type: 'pdf' | 'csv', data: ReportData) {
    if (type === 'pdf') { /* 60 lines */ }
    else if (type === 'csv') { /* 60 lines */ }
  }
}
```

- **✅ Correct:**
```ts
interface ReportExporter {
  export(data: ReportData): Promise<Buffer>;
}

const EXPORTERS: Record<'pdf' | 'csv', ReportExporter> = {
  pdf: new PdfExporter(),
  csv: new CsvExporter(),
};

export function exportReport(format: keyof typeof EXPORTERS, data: ReportData) {
  return EXPORTERS[format].export(data);
}
```

---

## 5. Concurrency & Error Handling (HIGH)

- **Always use `async/await`** over nested `.then()` chains.
- **Always throw `Error` (or typed subclass)**, never raw strings (`throw 'failed'` loses stack traces).
- **Never ignore rejected promises** or leave unawaited floating promises.

- **❌ Incorrect:**
```ts
if (!user) throw 'User not found';
sendAuditEmail(user.id); // floating promise — silent failure if it rejects!
```

- **✅ Correct:**
```ts
if (!user) throw new NotFoundError(`User ${id} not found`);
await sendAuditEmail(user.id).catch((err) => {
  logger.warn({ err, userId: user.id }, 'Audit email failed');
});
```
