# Frontend Hygiene Checklist — Vue 3, Pinia & Vue Router

> Distilled from `vuejs-ai/skills` (`vue-best-practices`, `vue-pinia-best-practices`, `vue-router-best-practices`) and `antfu/skills`.

---

## 1. Composition API & `<script setup lang="ts">` Only (CRITICAL)

Always use Vue 3 `<script setup lang="ts">` with TypeScript. Never write new components in Options API (`data()`, `methods`, `mixins`). Extract reusable stateful logic into `use<Domain>` composables.

---

## 2. `defineModel` (Vue 3.4+) Over Manual `modelValue` Boilerplate (HIGH)

Use `defineModel<T>()` instead of manually declaring `modelValue` props + `update:modelValue` emits.

- **❌ Incorrect:**
```vue
<script setup lang="ts">
const props = defineProps<{ modelValue: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
</script>
<template>
  <input :value="props.modelValue" @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)" />
</template>
```

- **✅ Correct:**
```vue
<script setup lang="ts">
const model = defineModel<string>({ required: true, default: '' });
</script>
<template>
  <input v-model="model" />
</template>
```

---

## 3. `onWatcherCleanup` (Vue 3.5+) — Synchronous Async Cleanup (CRITICAL)

Register cleanup **synchronously before `await`** inside `watch` / `watchEffect` using `onWatcherCleanup` (or `onCleanup`) to abort stale requests and clear timers.

- **❌ Incorrect:**
```ts
watch(query, async (q) => {
  const res = await fetch(`/api/search?q=${q}`); // race condition if query changes before fetch resolves!
  results.value = await res.json();
});
```

- **✅ Correct:**
```ts
import { watch, onWatcherCleanup } from 'vue';

watch(query, async (q) => {
  const controller = new AbortController();
  onWatcherCleanup(() => controller.abort()); // MUST be called before await!

  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: controller.signal });
  results.value = await res.json();
});
```

---

## 4. Pinia — Always Use `storeToRefs()` for State & Getters (CRITICAL)

Destructuring state/getters directly from a Pinia store breaks reactivity. Use `storeToRefs(store)` for reactive properties and destructure actions directly.

- **❌ Incorrect:**
```ts
const { currentUser, isLoading, fetchUser } = useUserStore(); // currentUser & isLoading lose reactivity!
```

- **✅ Correct:**
```ts
import { storeToRefs } from 'pinia';

const userStore = useUserStore();
const { currentUser, isLoading } = storeToRefs(userStore);
const { fetchUser } = userStore;
```

- Never call stores at module top-level outside `setup()` / lifecycle hooks (causes `getActivePinia was called with no active Pinia` in SSR/tests).

---

## 5. `shallowRef` & Vue Router `onBeforeRouteUpdate` (MEDIUM-HIGH)

- Use `shallowRef` for large immutable lists or third-party SDK instances where deep proxy wrapping is wasteful.
- Always handle same-component route param changes with `onBeforeRouteUpdate` (or watching `() => route.params.id`) to prevent stale UI when navigating `/users/1` → `/users/2`.
- Guard browser-only APIs (`window`, `document`, `localStorage`) inside `onMounted` or `import.meta.client` for SSR safety.

- **❌ Incorrect:**
```ts
// Only loads once on mount; stale when route.params.id changes!
loadProfile(route.params.id);
```

- **✅ Correct:**
```ts
import { onBeforeRouteUpdate, useRoute } from 'vue-router';

const route = useRoute();
await loadProfile(String(route.params.id));

onBeforeRouteUpdate(async (to, from) => {
  if (to.params.id !== from.params.id) {
    await loadProfile(String(to.params.id));
  }
});
```
