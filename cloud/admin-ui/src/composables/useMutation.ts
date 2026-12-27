import { shallowRef } from "vue";
import { ElMessage } from "element-plus";
import { api, errorText, type RequestOptions } from "../api/client";
import { trackJob } from "./useJobs";
import type { MutationResult } from "../types";

export function useMutation() {
  const pending = shallowRef(false);
  const error = shallowRef("");
  async function mutate<T = MutationResult>(
    path: string,
    options: RequestOptions,
    label: string,
  ): Promise<T | undefined> {
    if (pending.value) return;
    pending.value = true;
    error.value = "";
    try {
      const result = await api<T>(path, options);
      const queued = trackJob(result, label);
      ElMessage.success(
        queued ? "操作已提交，请在作业中查看执行结果。" : "操作已完成。",
      );
      return result ?? ({} as T);
    } catch (cause) {
      error.value = errorText(cause);
      ElMessage.error(error.value);
    } finally {
      pending.value = false;
    }
  }
  return { pending, error, mutate };
}
