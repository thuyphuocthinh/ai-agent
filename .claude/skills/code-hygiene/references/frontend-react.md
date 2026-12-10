# Frontend Hygiene Checklist — React

> Distilled from `vercel-labs/agent-skills` (`vercel-react-best-practices` & `vercel-composition-patterns`).

---

## 1. Eliminating Waterfalls (`async-`) — CRITICAL

### `async-parallel`: Parallelize Independent Awaits
Never await unrelated requests sequentially; start them together with `Promise.all()`.

- **❌ Incorrect:**
```ts
const user = await fetchUser(id);
const posts = await fetchPosts(id);
```

- **✅ Correct:**
```ts
const [user, posts] = await Promise.all([fetchUser(id), fetchPosts(id)]);
```

### `async-defer-await`: Defer `await` Until Needed
Check cheap synchronous preconditions first and move `await` into the branch that uses the result.

- **❌ Incorrect:**
```ts
async function handleRequest(userId: string, skipProcessing: boolean) {
  const userData = await fetchUserData(userId);
  if (skipProcessing) return { skipped: true };
  return processUserData(userData);
}
```

- **✅ Correct:**
```ts
async function handleRequest(userId: string, skipProcessing: boolean) {
  if (skipProcessing) return { skipped: true };
  const userData = await fetchUserData(userId);
  return processUserData(userData);
}
```

---

## 2. Bundle Size Optimization (`bundle-`) — CRITICAL

### `bundle-barrel-imports`: Import Directly Instead of Barrel Indexes
Avoid importing single icons/components from large barrel `index.ts` files that pull entire trees into the bundle.

- **❌ Incorrect:**
```ts
import { Button, Dialog } from '@/components';
```

- **✅ Correct:**
```ts
import { Button } from '@/components/Button';
import { Dialog } from '@/components/Dialog';
```

### `bundle-dynamic-imports`: Lazy-Load Heavy Optional UI
Load heavy editors, charts, or modals on demand with `React.lazy` + `<Suspense>`.

---

## 3. Re-render Optimization (`rerender-`) — MEDIUM

### `rerender-functional-setstate`: Use Functional Updates
Avoid depending on state inside `useCallback` when updating from previous state.

- **❌ Incorrect:**
```tsx
const removeItem = useCallback((id: string) => {
  setItems(items.filter((item) => item.id !== id));
}, [items]); // recreates callback on every item change
```

- **✅ Correct:**
```tsx
const removeItem = useCallback((id: string) => {
  setItems((curr) => curr.filter((item) => item.id !== id));
}, []); // stable callback reference
```

### `rerender-lazy-state-init`: Pass Initializer Functions for Expensive `useState`
- **❌ Incorrect:** `const [filter, setFilter] = useState(JSON.parse(localStorage.getItem('filter') || '{}'));` (runs every render!)
- **✅ Correct:** `const [filter, setFilter] = useState(() => JSON.parse(localStorage.getItem('filter') || '{}'));`

### `rerender-derived-state`: Compute During Render, Not in `useEffect`
Never store derived props/state with `useEffect` + `setState`; derive directly during render or subscribe to minimal selector values.

### `rerender-memo`: Isolate Heavy Subtrees with `React.memo`
Move expensive charts/lists out of fast-changing input parents into `React.memo` subcomponents.

---

## 4. `useEffect`, Timers, Refs & Event Listeners — MEDIUM-HIGH

### `client-event-listeners` & Cleanup
Always clean up `AbortController`, `setInterval`, `setTimeout`, and `addEventListener` (use `{ passive: true }` for scroll/touch). Keep mutable callbacks/values in `useRef` instead of suppressing `exhaustive-deps`.

- **❌ Incorrect:**
```tsx
useEffect(() => {
  const id = setInterval(() => onTick(), 1000);
  // Missing cleanup & stale closure if onTick omitted from deps!
}, []);
```

- **✅ Correct:**
```tsx
const onTickRef = useRef(onTick);
onTickRef.current = onTick;

useEffect(() => {
  const id = setInterval(() => onTickRef.current(), 1000);
  return () => clearInterval(id);
}, []);
```

---

## 5. Scalable Composition Patterns (`vercel-composition-patterns`) — HIGH

### `patterns-explicit-variants` & `architecture-compound-components`
Avoid boolean prop soup (`isThread`, `isEdit`, `isCompact`). Use compound components sharing Context + explicit variant wrappers, and pass `ref` directly as a prop in React 19 (no `forwardRef`).

- **❌ Incorrect:**
```tsx
<Composer isThread={true} isCompact={true} showReplyLabel={true} />
```

- **✅ Correct:**
```tsx
<Composer placeholder="Reply..." onSubmit={handleSubmit}>
  <Composer.Input ref={inputRef} />
  <Composer.SubmitButton>Reply</Composer.SubmitButton>
</Composer>
```

### UI State Completeness
Every data-driven component must handle **Loading**, **Empty**, **Success**, and **Error** states cleanly, and extract shared stateful logic (`>= 2` consumers) into `use<Domain>` custom hooks.
