<script setup lang="ts">
import { computed, shallowRef, watch } from "vue";
import { RefreshCw, Search } from "@lucide/vue";
import { usePagedResource } from "../composables/usePagedResource";
import { date, field, text } from "../utils/display";
import type { Column, DataRow } from "../types";
import StatusBadge from "./StatusBadge.vue";

const props = withDefaults(
  defineProps<{
    path: string;
    columns: Column[];
    search?: boolean;
    filters?: { value: string; label: string }[];
    extra?: Record<string, unknown>;
    refreshKey?: number;
    actionWidth?: number | string;
    emptyText?: string;
  }>(),
  { search: true, actionWidth: 130, emptyText: "暂无记录" },
);
const emit = defineEmits<{ rowClick: [row: DataRow] }>();
const { items, total, query, loading, error, reload } = usePagedResource(
  () => props.path,
  () => props.extra || {},
);
const searchInput = shallowRef(query.q);
const searching = computed(() => query.q !== "" || query.status !== "");
watch(() => props.refreshKey, reload);
watch(
  () => props.path,
  () => {
    query.page = 1;
  },
);
function submitSearch() {
  query.q = searchInput.value.trim();
  query.page = 1;
}
function sortChange(value: { prop: string; order: string | null }) {
  query.sort = value.order ? value.prop : "";
  query.order = value.order === "ascending" ? "asc" : "desc";
}
</script>
<template>
  <section class="data-section" :aria-busy="loading">
    <div class="table-toolbar">
      <form
        v-if="search"
        class="search-form"
        role="search"
        @submit.prevent="submitSearch"
      >
        <el-input
          v-model="searchInput"
          aria-label="搜索记录"
          placeholder="搜索名称、账号或 ID"
          clearable
          @clear="submitSearch"
          ><template #prefix><Search :size="16" /></template
        ></el-input>
        <el-button native-type="submit">搜索</el-button>
      </form>
      <el-select
        v-if="filters?.length"
        v-model="query.status"
        aria-label="状态筛选"
        placeholder="全部状态"
        clearable
        class="status-filter"
        ><el-option
          v-for="filter in filters"
          :key="filter.value"
          :label="filter.label"
          :value="filter.value"
      /></el-select>
      <slot name="filters" />
      <div class="toolbar-spacer" />
      <span class="record-count"
        >{{ total.toLocaleString("zh-CN") }} 条记录</span
      >
      <el-tooltip content="刷新列表"
        ><el-button
          :icon="RefreshCw"
          aria-label="刷新列表"
          :loading="loading"
          @click="reload"
      /></el-tooltip>
    </div>
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
      show-icon
      class="inline-alert"
    />
    <div class="table-scroll">
      <el-table
        v-loading="loading"
        :data="items"
        :default-sort="query.sort ? { prop: query.sort, order: query.order === 'asc' ? 'ascending' : 'descending' } : undefined"
        row-key="id"
        :empty-text="
          error
            ? '加载失败，请刷新重试'
            : searching
              ? '没有匹配的记录'
              : emptyText
        "
        @sort-change="sortChange"
        @row-click="emit('rowClick', $event)"
      >
        <el-table-column
          v-for="column in columns"
          :key="column.key"
          :prop="column.key"
          :label="column.label"
          :width="column.width"
          :min-width="column.minWidth || 130"
          :sortable="column.sortable ? 'custom' : false"
          show-overflow-tooltip
        >
          <template #default="{ row }"
            ><slot :name="`cell-${column.key}`" :row="row"
              ><StatusBadge
                v-if="column.kind === 'status'"
                :value="field(row, column.key)"
              /><span
                v-else
                :class="{
                  tabular: column.kind === 'number' || column.kind === 'date',
                }"
                >{{
                  column.kind === "date"
                    ? date(field(row, column.key))
                    : text(field(row, column.key))
                }}</span
              ></slot
            ></template
          >
        </el-table-column>
        <el-table-column
          v-if="$slots.actions"
          label="操作"
          :width="actionWidth"
          fixed="right"
          ><template #default="{ row }"
            ><div class="row-actions" @click.stop>
              <slot name="actions" :row="row" /></div></template
        ></el-table-column>
      </el-table>
    </div>
    <div class="table-footer">
      <span>第 {{ query.page }} 页</span
      ><el-pagination
        v-model:current-page="query.page"
        v-model:page-size="query.pageSize"
        :page-sizes="[20, 50, 100]"
        :total="total"
        layout="sizes, prev, pager, next"
        background
        small
      />
    </div>
  </section>
</template>
