<script setup lang="ts">
import { computed, shallowRef } from "vue";
import { api, entityPath } from "../api/client";
import { date, field, text } from "../utils/display";
import type { Column, DataRow } from "../types";
import DataTable from "../components/DataTable.vue";
import KeyValues from "../components/KeyValues.vue";
import PageHeader from "../components/PageHeader.vue";
import StatusBadge from "../components/StatusBadge.vue";

const props = defineProps<{
  config: {
    title: string;
    eyebrow: string;
    subtitle: string;
    path: string;
    columns: Column[];
    filters?: { value: string; label: string }[];
    detailFields?: Column[];
    detailPath?: string;
  };
}>();
const selected = shallowRef<DataRow | null>(null);
const detail = shallowRef<DataRow | null>(null);
const detailLoading = shallowRef(false);
const detailsError = shallowRef("");
const routePath = computed(() => props.config.path);
async function openDetail(row: DataRow) {
  selected.value = row;
  detail.value = null;
  detailsError.value = "";
  detailLoading.value = true;
  try {
    detail.value = props.config.detailPath
      ? await api(entityPath(props.config.detailPath, row.id))
      : row;
  } catch (cause) {
    detailsError.value =
      cause instanceof Error ? cause.message : "无法读取记录详情，请稍后重试。";
  } finally {
    detailLoading.value = false;
  }
}
</script>
<template>
  <div class="page-stack">
    <PageHeader
      :title="config.title"
      :eyebrow="config.eyebrow"
      :subtitle="config.subtitle"
      ><slot name="header-actions" /></PageHeader
    ><DataTable
      :path="routePath"
      :columns="config.columns"
      :filters="config.filters"
      @row-click="config.detailFields ? openDetail : undefined"
      ><template v-if="$slots.filters" #filters
        ><slot name="filters" /></template
      ><template
        v-for="column in config.columns"
        :key="column.key"
        #[`cell-${column.key}`]="{ row }"
        ><slot :name="`cell-${column.key}`" :row="row"
          ><StatusBadge
            v-if="column.kind === 'status'"
            :value="field(row, column.key)"
          /><span v-else-if="column.kind === 'date'">{{
            date(field(row, column.key))
          }}</span
          ><span v-else>{{ text(field(row, column.key)) }}</span></slot
        ></template
      ><template v-if="$slots.actions" #actions="{ row }"
        ><slot name="actions" :row="row" /></template
    ></DataTable>
    <el-drawer
      v-if="config.detailFields"
      v-model="selected"
      :title="`记录详情 · ${text(selected?.name || selected?.label || selected?.id)}`"
      size="600px"
      destroy-on-close
      ><div v-loading="detailLoading" class="detail-drawer">
        <el-alert
          v-if="detailsError"
          :title="detailsError"
          type="error"
          :closable="false"
          show-icon
        /><KeyValues
          v-if="detail && config.detailFields"
          :data="detail"
          :fields="config.detailFields"
        />
        <div v-if="detail && config.detailFields" class="drawer-extra">
          <slot name="detail" :row="detail" />
        </div>
        <div v-if="detail && $slots['detail-actions']" class="drawer-actions">
          <slot name="detail-actions" :row="detail" />
        </div></div
    ></el-drawer>
  </div>
</template>
