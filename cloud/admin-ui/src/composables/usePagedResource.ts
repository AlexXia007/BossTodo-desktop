import {
  computed,
  onScopeDispose,
  reactive,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from "vue";
import { api, errorText, queryString } from "../api/client";
import type { DataRow, Page } from "../types";

const savedQueries = new Map<string, Record<string, unknown>>();
window.addEventListener("admin:session-expired", () => savedQueries.clear());

export function usePagedResource(
  path: MaybeRefOrGetter<string>,
  extra: MaybeRefOrGetter<Record<string, unknown>> = {},
) {
  const items = shallowRef<DataRow[]>([]);
  const total = shallowRef(0);
  const loading = shallowRef(false);
  const error = shallowRef("");
  const query = reactive({
    q: "",
    status: "",
    sort: "",
    order: "desc",
    page: 1,
    pageSize: 20,
    ...savedQueries.get(toValue(path)),
  });
  const revision = shallowRef(0);
  const url = computed(
    () =>
      `${toValue(path)}?${queryString({ ...query, search: query.q, ...toValue(extra) })}`,
  );
  watch(
    [
      () => query.q,
      () => query.status,
      () => query.sort,
      () => query.order,
      () => query.pageSize,
    ],
    () => {
      query.page = 1;
    },
    { flush: "sync" },
  );
  watch(
    [url, revision],
    async ([endpoint], _previous, onCleanup) => {
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      loading.value = true;
      error.value = "";
      items.value = [];
      try {
        const data = await api<Page>(endpoint, { signal: controller.signal });
        if (!Array.isArray(data.items) || !Number.isFinite(data.total))
          throw new Error("Invalid page");
        if (controller.signal.aborted) return;
        items.value = data.items;
        total.value = data.total;
        if (
          query.page > 1 &&
          query.page > Math.ceil(data.total / query.pageSize)
        )
          query.page = Math.max(1, Math.ceil(data.total / query.pageSize));
      } catch (cause) {
        if (!controller.signal.aborted) {
          error.value = errorText(cause);
          total.value = 0;
        }
      } finally {
        if (!controller.signal.aborted) loading.value = false;
      }
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    savedQueries.set(toValue(path), { ...query });
    items.value = [];
  });
  return {
    items,
    total,
    loading,
    error,
    query,
    reload: () => revision.value++,
  };
}
