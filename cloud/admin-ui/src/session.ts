import type { InjectionKey, ShallowRef } from "vue";
import type { Session } from "./types";
export const sessionKey: InjectionKey<ShallowRef<Session | null>> =
  Symbol("admin-session");
