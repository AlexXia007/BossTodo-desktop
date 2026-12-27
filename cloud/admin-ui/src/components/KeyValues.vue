<script setup lang="ts">
import { date, field, text } from "../utils/display";
import type { Column, DataRow } from "../types";
defineProps<{ data: DataRow; fields: Column[] }>();
</script>
<template>
  <dl class="key-values">
    <div v-for="item in fields" :key="item.key">
      <dt>{{ item.label }}</dt>
      <dd>
        {{
          item.kind === "date"
            ? date(field(data, item.key))
            : text(field(data, item.key))
        }}
      </dd>
    </div>
  </dl>
</template>
