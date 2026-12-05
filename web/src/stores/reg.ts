// 登记看板的数据：能不能看（登记管理员 / 管理员）、看板数据、日期范围、各种操作。
// 组件不直接 fetch：读写都在这里，每个操作做完重取一次看板数据。看板开着时每分钟自动刷新一次（同事随时在扫码登记）。
import { effect, signal } from "@preact/signals";
import { api, post } from "../lib/api";
import type { RegDash } from "../lib/regtypes";
import { overlayRoute } from "../router";
import { onEnter } from "./boot";
import { onLoginRequired } from "./auth";
import { toast } from "./ui";

export const access = signal<{ manager: boolean; admin: boolean }>({ manager: false, admin: false });
/** 权限取回来了没有（没取回来时看板显示“读取中”，不显示“没有权限”） */
export const accessLoaded = signal(false);
export const dash = signal<RegDash | null>(null);
export const state = signal<"idle" | "loading" | "ok" | "error">("idle");
export const error = signal("");
/** 日期范围；空 = 本月（服务端默认） */
export const range = signal<{ start: string; end: string }>({ start: "", end: "" });

export async function loadAccess(): Promise<void> {
  try { access.value = await api("/api/reg/access"); } catch { access.value = { manager: false, admin: false }; }
  accessLoaded.value = true;
}

let seq = 0;
export async function loadDash(quiet = false): Promise<void> {
  const my = ++seq;
  if (!quiet || !dash.value) state.value = "loading";
  const { start, end } = range.value;
  const qs = new URLSearchParams();
  if (start) qs.set("start", start);
  if (end) qs.set("end", end);
  try {
    const d = await api<RegDash>("/api/reg/dash" + (qs.toString() ? "?" + qs : ""));
    if (my !== seq) return;
    dash.value = d;
    if (!start && !end) range.value = { ...d.range };
    state.value = "ok";
  } catch (e) {
    if (my !== seq) return;
    error.value = (e as Error).message;
    if (!dash.value) state.value = "error";
    else if (!quiet) toast(error.value, "err");
  }
}

export function setRange(start: string, end: string): void {
  range.value = { start, end };
  void loadDash();
}

/** 发一个改动请求，成功后提示并重取看板；失败弹提示，返回 false */
export async function act(path: string, body: unknown, okMsg?: string, method = "POST"): Promise<any> {
  try {
    const r = await post(path, body, method);
    if (okMsg) toast(okMsg, "ok");
    void loadDash(true);
    return r ?? true;
  } catch (e) {
    toast((e as Error).message, "err", 6000);
    return false;
  }
}

export function startRegSync(): void {
  onEnter(() => { dash.value = null; state.value = "idle"; range.value = { start: "", end: "" }; void loadAccess(); });
  onLoginRequired(() => { access.value = { manager: false, admin: false }; accessLoaded.value = false; dash.value = null; });
  let timer: ReturnType<typeof setInterval> | null = null;
  effect(() => {
    const open = overlayRoute.value?.name === "reg" && access.value.manager;
    if (open) {
      if (state.peek() === "idle" || !dash.peek()) void loadDash();
      else void loadDash(true);
      timer ??= setInterval(() => { if (document.visibilityState === "visible") void loadDash(true); }, 60_000);
    } else if (timer) {
      clearInterval(timer); timer = null;
    }
  });
}
