# Common Code Smells & Clean Code Checklist

> Applies to all FE, BE, and CLI codebases regardless of framework.

---

## 1. `dry-extract-shared` — Eliminate Duplication (HIGH)

If two or more blocks perform the same logic (formatting, fetch/retry, validation, polling, mapper), extract one shared helper or parameterize the differences.

- **❌ Incorrect:**
```ts
// Duplicated retry + error formatting in two services
const resA = await fetch('/api/a');
if (!resA.ok) throw new Error(`Request failed (${resA.status}): ${await resA.text()}`);

const resB = await fetch('/api/b');
if (!resB.ok) throw new Error(`Request failed (${resB.status}): ${await resB.text()}`);
```

- **✅ Correct:**
```ts
async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    throw new Error(`Request to ${url} failed (${res.status}): ${await res.text()}`);
  }
  return res.json() as Promise<T>;
}
```

---

## 2. `uniform-variants` — Data-Driven Mapping Over `if / switch` Chains (MEDIUM)

Handle format/status/type variants using a lookup table or strategy map rather than repetitive `if / else if` or `switch` blocks.

- **❌ Incorrect:**
```ts
function getStatusBadge(status: string) {
  if (status === 'PAID') return { color: 'green', label: 'Paid' };
  else if (status === 'PENDING') return { color: 'amber', label: 'Pending' };
  else if (status === 'FAILED') return { color: 'red', label: 'Failed' };
  return { color: 'gray', label: 'Unknown' };
}
```

- **✅ Correct:**
```ts
const STATUS_BADGE_MAP: Record<string, { color: string; label: string }> = {
  PAID: { color: 'green', label: 'Paid' },
  PENDING: { color: 'amber', label: 'Pending' },
  FAILED: { color: 'red', label: 'Failed' },
};

function getStatusBadge(status: string) {
  return STATUS_BADGE_MAP[status] ?? { color: 'gray', label: 'Unknown' };
}
```

---

## 3. `shallow-nesting` — Guard Clauses & Early Returns (HIGH)

Avoid deep pyramid nesting (`> 2–3` levels). Validate preconditions upfront and return early.

- **❌ Incorrect:**
```ts
function processOrder(order?: Order) {
  if (order) {
    if (order.items.length > 0) {
      if (order.status === 'CONFIRMED') {
        return shipOrder(order);
      }
    }
  }
  return null;
}
```

- **✅ Correct:**
```ts
function processOrder(order?: Order) {
  if (!order || order.items.length === 0) return null;
  if (order.status !== 'CONFIRMED') return null;
  return shipOrder(order);
}
```

---

## 4. `single-purpose-args` — Keep Functions Small & Avoid Boolean Flag Splits (MEDIUM)

- Keep functions `<= 60` lines and files `<= 350` lines.
- Limit parameters to `<= 3`; use an options object with destructuring for more.
- Never pass a boolean flag that splits a function into two unrelated behaviors — split into two explicit functions.

- **❌ Incorrect:**
```ts
function createFile(name: string, temp: boolean) {
  if (temp) fs.writeFileSync(`./tmp/${name}`, '');
  else fs.writeFileSync(name, '');
}
```

- **✅ Correct:**
```ts
function createFile(name: string) {
  fs.writeFileSync(name, '');
}

function createTempFile(name: string) {
  fs.writeFileSync(path.join(os.tmpdir(), name), '');
}
```

---

## 5. `no-silent-catch` & `no-magic-values` (CRITICAL)

- Never swallow errors in empty `catch {}` blocks; handle, log with context, or rethrow.
- Extract repeated magic numbers/timeouts/thresholds into named constants (`DEFAULT_TIMEOUT_MS = 5000`).
- Remove unused imports, dead branches, `debugger`, and leftover `console.log`.
