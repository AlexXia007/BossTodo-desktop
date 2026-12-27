import { shallowRef } from "vue";
import { api, entityPath, errorText } from "../api/client";
import type { DataRow, Operation } from "../types";

export interface Job {
  id: string;
  label: string;
  status: string;
  progress?: number;
  error?: string;
}
export const jobs = shallowRef<Job[]>([]);
export const jobRevision = shallowRef(0);
export const terminal = (status: string) =>
  [
    "succeeded",
    "completed",
    "success",
    "failed",
    "cancelled",
    "canceled",
  ].includes(status);
export function trackJob(result: unknown, label: string) {
  if (!result || typeof result !== "object") return false;
  const value = result as DataRow;
  const operation = value.operation as Operation | undefined;
  const id = value.operationId || operation?.id;
  if (!id) return false;
  const job = { id: String(id), label, status: operation?.status || "queued" };
  jobs.value = [job, ...jobs.value.filter((item) => item.id !== job.id)].slice(
    0,
    50,
  );
  return true;
}
export async function refreshJob(id: string, signal?: AbortSignal) {
  try {
    const result = await api<Operation>(entityPath("operations", id), {
      signal,
    });
    if (signal?.aborted) return;
    const previous = jobs.value.find((job) => job.id === id);
    jobs.value = jobs.value.map((job) =>
      job.id === id
        ? {
            ...job,
            status: result.status || "unknown",
            progress:
              typeof result.progress === "number" ? result.progress : undefined,
            error: result.status === "failed"
              ? `操作未完成（${String(result.error_code || "UNKNOWN_ERROR")}），请查看操作记录。`
              : undefined,
          }
        : job,
    );
    if (previous && !terminal(previous.status) && terminal(result.status || ""))
      jobRevision.value++;
  } catch (cause) {
    if (!signal?.aborted)
      jobs.value = jobs.value.map((job) =>
        job.id === id ? { ...job, error: errorText(cause) } : job,
      );
  }
}
export function clearJobs() {
  jobs.value = [];
}
