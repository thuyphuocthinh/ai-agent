# Frontend Hygiene Checklist — Next.js (App Router & RSC)

> Distilled from `vercel-labs/agent-skills` (`vercel-react-best-practices` server/async/bundle rules). Read alongside `frontend-react.md`.

---

## 1. `server-auth-actions` — Authenticate Inside Every Server Action (CRITICAL)

Never assume `'use server'` functions are private; every Server Action is a public HTTP POST endpoint and must verify session + authorization upfront.

- **❌ Incorrect:**
```ts
'use server';

export async function updateProfile(formData: FormData) {
  const bio = String(formData.get('bio') ?? '');
  await db.user.update({ where: { id: String(formData.get('userId')) }, data: { bio } });
}
```

- **✅ Correct:**
```ts
'use server';
import { verifySession } from '@/lib/auth';

export async function updateProfile(formData: FormData) {
  const session = await verifySession();
  if (!session) throw new Error('Unauthorized');

  const bio = String(formData.get('bio') ?? '').slice(0, 255);
  await db.user.update({ where: { id: session.userId }, data: { bio } });
}
```

---

## 2. `server-cache-react` — Per-Request Deduplication with `React.cache()` (HIGH)

Wrap shared server-side DB/fetch helpers with `cache()` so multiple Server Components in the same request reuse one result.

- **❌ Incorrect:**
```ts
export async function getCurrentUser(id: string) {
  return db.user.findUnique({ where: { id } }); // runs multiple times across layout + page!
}
```

- **✅ Correct:**
```ts
import { cache } from 'react';

export const getCurrentUser = cache(async (id: string) => {
  return db.user.findUnique({ where: { id } });
});
```

---

## 3. `server-minimize-serialization` — Minimal RSC → Client Props (HIGH)

Never pass entire ORM entities, sensitive fields, or unused arrays from Server Components into `'use client'` components (everything serialized enters the HTML payload).

- **❌ Incorrect:**
```tsx
// Server Component passes full user record (including internal/sensitive fields)
export default async function ProfilePage() {
  const user = await db.user.findUnique({ where: { id: '1' } });
  return <ClientHeader user={user} />;
}
```

- **✅ Correct:**
```tsx
export default async function ProfilePage() {
  const user = await db.user.findUnique({
    where: { id: '1' },
    select: { id: true, displayName: true, avatarUrl: true },
  });
  return <ClientHeader displayName={user?.displayName ?? ''} avatarUrl={user?.avatarUrl ?? null} />;
}
```

---

## 4. `server-parallel-data-fetching` & `async-suspense-boundaries` (CRITICAL)

- Start independent fetches in parallel (`Promise.all`) or split sibling async Server Components wrapped in `<Suspense fallback={<Skeleton />}>` so fast sections stream immediately.
- In Route Handlers (`route.ts`), start promises early and `await` late (`async-api-routes`).

- **❌ Incorrect:**
```tsx
export default async function DashboardPage() {
  const stats = await getStats();
  const feed = await getFeed(); // blocked waiting for stats!
  return <><Stats data={stats} /><Feed data={feed} /></>;
}
```

- **✅ Correct:**
```tsx
export default function DashboardPage() {
  return (
    <>
      <Suspense fallback={<StatsSkeleton />}><StatsSection /></Suspense>
      <Suspense fallback={<FeedSkeleton />}><FeedSection /></Suspense>
    </>
  );
}
```

---

## 5. `server-use-after` & `bundle-dynamic-imports` (HIGH)

- Use `after()` from `next/server` for non-blocking audit logs/analytics after returning the response.
- Use `next/dynamic` (`{ ssr: false }` only when browser-only) for heavy client-only widgets (charts, rich-text editors).
- Keep `'use client'` pushed as deep down the component tree (leaves) as possible.
