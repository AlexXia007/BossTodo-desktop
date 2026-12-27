<script setup lang="ts">
import { computed, reactive, shallowRef } from "vue";
import {
  FileArchive,
  FileCheck2,
  FileUp,
  PackagePlus,
  Send,
  Undo2,
} from "@lucide/vue";
import { api } from "../api/client";
import DataTable from "../components/DataTable.vue";
import PageHeader from "../components/PageHeader.vue";
import ReasonDialog from "../components/ReasonDialog.vue";
import StatusBadge from "../components/StatusBadge.vue";
import { useMutation } from "../composables/useMutation";
import { text } from "../utils/display";
import type { DataRow } from "../types";
const mutation = useMutation();
const refreshKey = shallowRef(0);
const createOpen = shallowRef(false);
const createForm = reactive({ version: "", notes: "" });
const selected = shallowRef<DataRow | null>(null);
const drawerOpen = shallowRef(false);
const release = shallowRef<DataRow | null>(null);
const releaseLoading = shallowRef(false);
const exe = shallowRef<File | null>(null);
const blockmap = shallowRef<File | null>(null);
const uploading = shallowRef(false);
const publishOpen = shallowRef(false);
const withdrawOpen = shallowRef(false);
const withdrawalReason = shallowRef("");
const columns = [
  { key: "version", label: "版本", width: 150 },
  { key: "status", label: "发布状态", width: 130, kind: "status" as const },
  { key: "notes", label: "更新说明", minWidth: 280 },
  { key: "exeFileName", label: "安装包", minWidth: 175 },
  { key: "exeSize", label: "安装包大小", width: 145, kind: "number" as const },
  {
    key: "publishedAt",
    label: "发布时间",
    minWidth: 165,
    kind: "date" as const,
  },
  {
    key: "createdAt",
    label: "创建时间",
    minWidth: 165,
    kind: "date" as const,
    sortable: true,
  },
];
const releaseId = computed(() => String(selected.value?.id || ""));
const files = computed(() =>
  release.value?.files && typeof release.value.files === "object"
    ? (release.value.files as DataRow)
    : {},
);
const exeName = computed(() =>
  text(
    release.value?.exeFileName ||
      (files.value.exe as DataRow | undefined)?.name,
  ),
);
const blockmapName = computed(() =>
  text(
    release.value?.blockmapFileName ||
      (files.value.blockmap as DataRow | undefined)?.name,
  ),
);
const filesReady = computed(() =>
  Boolean(
    (files.value.exe && files.value.blockmap) ||
    (release.value?.exeFileName && release.value?.blockmapFileName) ||
    (release.value?.exeUploadedAt && release.value?.blockmapUploadedAt),
  ),
);
async function selectRelease(row: DataRow) {
  selected.value = row;
  release.value = row;
  drawerOpen.value = true;
  exe.value = null;
  blockmap.value = null;
  releaseLoading.value = false;
}
async function readRelease() {
  const page=await api<{items:DataRow[]}>(`releases?search=${encodeURIComponent(String(release.value?.version || ''))}&pageSize=100`);
  const current=page.items.find(item=>item.id===releaseId.value);
  if(!current) throw new Error("未能回读版本记录，请刷新核对。");
  release.value=current;
  selected.value=current;
}
async function createRelease() {
  if (!createForm.version.trim()) return;
  const result = await mutation.mutate<DataRow>(
    "releases",
    {
      method: "POST",
      body: {
        version: createForm.version.trim(),
        notes: createForm.notes.trim(),
      },
    },
    "创建版本草稿",
  );
  if (result) {
    createOpen.value = false;
    createForm.version = "";
    createForm.notes = "";
    refreshKey.value++;
    await selectRelease(result);
  }
}
async function uploadFiles() {
  if (!releaseId.value || !exe.value || !blockmap.value) return;
  const exeFile = exe.value;
  const blockmapFile = blockmap.value;
  uploading.value = true;
  try {
    await api(
      `releases/${encodeURIComponent(releaseId.value)}/files/${encodeURIComponent(exeFile.name)}`,
      { method: "PUT", body: exeFile, raw: true },
    );
    await api(
      `releases/${encodeURIComponent(releaseId.value)}/files/${encodeURIComponent(blockmapFile.name)}`,
      { method: "PUT", body: blockmapFile, raw: true },
    );
    await readRelease();
    exe.value = null;
    blockmap.value = null;
    refreshKey.value++;
  } catch (error) {
    mutation.error.value =
      error instanceof Error
        ? error.message
        : "文件上传未完成，请核对服务端记录后再继续。";
  } finally {
    uploading.value = false;
  }
}
async function publish() {
  if (!releaseId.value) return;
  const result = await mutation.mutate(
    `releases/${encodeURIComponent(releaseId.value)}/publish`,
    { method: "POST", body: {} },
    "发布版本",
  );
  if (result) {
    publishOpen.value = false;
    await readRelease();
    refreshKey.value++;
  }
}
async function withdraw(reason: string) {
  if (!releaseId.value) return;
  const result = await mutation.mutate(
    `releases/${encodeURIComponent(releaseId.value)}/withdraw`,
    { method: "POST", body: { reason } },
    "撤回版本",
  );
  if (result) {
    withdrawOpen.value = false;
    await readRelease();
    refreshKey.value++;
  }
}
function onFile(event: Event, target: "exe" | "blockmap") {
  const file = (event.target as HTMLInputElement).files?.[0] || null;
  if (target === "exe") exe.value = file;
  else blockmap.value = file;
  (event.target as HTMLInputElement).value = "";
}
</script>
<template>
  <div class="page-stack">
    <PageHeader
      title="版本发布"
      eyebrow="RELEASE MANAGEMENT"
      subtitle="创建草稿，分别上传 Windows 安装包与更新映射文件，再发布或撤回"
      ><el-button :icon="PackagePlus" type="primary" @click="createOpen = true"
        >新建版本草稿</el-button
      ></PageHeader
    ><el-alert
      title="发布资格与文件校验由服务端再次核验。请确认 EXE 与对应 blockmap 来自同一次构建。"
      type="info"
      show-icon
      :closable="false"
      class="page-alert"
    /><DataTable
      path="releases"
      :columns="columns"
      :filters="[
        { value: 'draft', label: '草稿' },
        { value: 'published', label: '已发布' },
        { value: 'withdrawn', label: '已撤回' },
      ]"
      :refresh-key="refreshKey"
      :action-width="130"
      ><template #cell-version="{ row }"
        ><button class="table-primary-button" @click="selectRelease(row)">
          {{ text(row.version) }}
        </button></template
      ><template #cell-status="{ row }"
        ><StatusBadge :value="row.status" /></template
      ><template #actions="{ row }"
        ><el-tooltip content="管理此版本"
          ><button
            class="table-icon-link"
            :aria-label="`管理版本 ${text(row.version)}`"
            @click="selectRelease(row)"
          >
            <FileCheck2 :size="15" /></button></el-tooltip
        ><el-tooltip v-if="row.status === 'published'" content="撤回版本"
          ><button
            class="table-icon-link danger-link"
            aria-label="撤回版本"
            @click="
              selected = row;
              release = row;
              withdrawOpen = true;
              drawerOpen = true;
            "
          >
            <Undo2 :size="15" /></button></el-tooltip></template></DataTable
    ><el-drawer
      v-model="drawerOpen"
      :title="`版本草稿 · ${text(selected?.version)}`"
      :size="620"
      destroy-on-close
      ><div v-loading="releaseLoading" class="detail-drawer">
        <el-alert
          title="发布前请确认平台、版本号、EXE 安装包与 blockmap 映射文件相互匹配。"
          type="warning"
          show-icon
          :closable="false"
        />
        <div v-if="release" class="release-meta">
          <StatusBadge :value="release.status" /><span
            >版本 {{ text(release.version) }}</span
          ><span>草稿 ID {{ text(release.id) }}</span>
        </div>
        <div class="file-upload-block">
          <div class="file-upload-heading">
            <div>
              <h3>Windows 安装包</h3>
              <p>选择本版本的 `.exe` 安装程序</p>
            </div>
            <FileUp :size="19" />
          </div>
          <label class="file-picker"
            ><input
              type="file"
              accept=".exe,application/vnd.microsoft.portable-executable"
              :disabled="uploading"
              @change="onFile($event, 'exe')"
            /><span>{{ exe?.name || exeName }}</span
            ><span class="file-pick-label">选择 EXE</span></label
          >
          <p v-if="exe?.size" class="file-size">
            {{ (exe.size / 1048576).toFixed(2) }} MB
          </p>
        </div>
        <div class="file-upload-block">
          <div class="file-upload-heading">
            <div>
              <h3>更新映射文件</h3>
              <p>选择与此 EXE 同一构建生成的 `.blockmap`</p>
            </div>
            <FileArchive :size="19" />
          </div>
          <label class="file-picker"
            ><input
              type="file"
              accept=".blockmap,application/octet-stream"
              :disabled="uploading"
              @change="onFile($event, 'blockmap')"
            /><span>{{ blockmap?.name || blockmapName }}</span
            ><span class="file-pick-label">选择文件</span></label
          >
          <p v-if="blockmap?.size" class="file-size">
            {{ (blockmap.size / 1024).toFixed(1) }} KB
          </p>
        </div>
        <el-button
          type="primary"
          :icon="FileUp"
          :loading="uploading"
          :disabled="!exe || !blockmap"
          class="upload-button"
          @click="uploadFiles"
          >上传所选文件</el-button
        >
        <div class="file-check-line">
          <FileCheck2 :size="16" /><span
            >文件齐备：{{
              filesReady
                ? "服务端已记录 EXE 与 blockmap"
                : "尚未确认两个文件均已上传"
            }}</span
          >
        </div>
        <el-button
          v-if="
            release?.status !== 'published' && release?.status !== 'withdrawn'
          "
          type="primary"
          :icon="Send"
          :disabled="!filesReady"
          class="upload-button"
          @click="publishOpen = true"
          >发布此版本</el-button
        ><el-button
          v-if="release?.status === 'published'"
          type="danger"
          plain
          :icon="Undo2"
          class="upload-button"
          @click="withdrawOpen = true"
          >撤回此版本</el-button
        >
      </div></el-drawer
    ><el-dialog v-model="createOpen" title="新建版本草稿" :width="520"
      ><el-form label-position="top"
        ><el-form-item label="版本号" required
          ><el-input
            v-model="createForm.version"
            placeholder="例如 1.2.0"
            maxlength="80" /></el-form-item
        ><el-form-item label="更新说明"
          ><el-input
            v-model="createForm.notes"
            type="textarea"
            :rows="4"
            maxlength="5000"
            show-word-limit /></el-form-item></el-form
      ><template #footer
        ><el-button @click="createOpen = false">取消</el-button
        ><el-button
          type="primary"
          :loading="mutation.pending.value"
          :disabled="!createForm.version.trim()"
          @click="createRelease"
          >创建草稿</el-button
        ></template
      ></el-dialog
    ><ReasonDialog
      v-model="publishOpen"
      title="发布软件版本"
      :target="`BossTodo ${text(release?.version)}`"
      description="发布后该版本将对更新流程可见。请确认变更说明和两份发布文件经过核验。"
      :pending="mutation.pending.value"
      :require-reason="false"
      :confirmation="String(release?.version || '')"
      confirm-label="确认发布"
      @confirm="publish"
    /><ReasonDialog
      v-model="withdrawOpen"
      title="撤回已发布版本"
      :target="`BossTodo ${text(release?.version)}`"
      description="撤回会将此版本从可用更新中移除。请说明原因。"
      :pending="mutation.pending.value"
      danger
      confirm-label="确认撤回"
      @confirm="withdraw"
    />
  </div>
</template>
