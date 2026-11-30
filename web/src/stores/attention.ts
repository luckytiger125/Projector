// 提醒：哪些会话有没看过的新结果、哪些在等你确认。
// - 侧栏把“有新结果”的会话加粗并点上朱砂点；
// - 浏览器标签 / 窗口标题前面加数字，比如“(2) Projector · 综合部工作台”；
// - 窗口不在前台时：系统通知（events.ts 里调用），桌面软件里任务栏图标闪一下。
// “看过”记在这台电脑的浏览器里（每个会话看到的最后更新时间），换电脑会重新算。
import { computed, effect, signal } from "@preact/signals";
import { invoke, isDesktop, systemNotify } from "../lib/desktop";
import type { Session } from "../lib/types";
import { me, store } from "./auth";
import { current, currentSess } from "./chat";
import { sessions } from "./sessions";

const BASE_TITLE = "Projector · 综合部工作台";
const key = (): string => `seen:${me.peek()?.id ?? 0}`;

interface Seen { base: number; at: Record<string, number> }

function readSeen(): Seen {
  try {
    const v = JSON.parse(store.get(key()) || "null");
    if (v && typeof v.base === "number" && v.at && typeof v.at === "object") return v;
  } catch { /* 坏数据：重来 */ }
  // 第一次用：以现在为起点，以前的会话都算看过
  return { base: Date.now() / 1000, at: {} };
}

export const seen = signal<Seen>({ base: Date.now() / 1000, at: {} });
/** 页面在不在前台（看不见的时候打开着的会话也不算看过） */
export const pageVisible = signal(typeof document === "undefined" || document.visibilityState === "visible");

function writeSeen(v: Seen): void {
  // 只留最近 500 个会话的记录，免得越存越多
  const ids = Object.keys(v.at);
  if (ids.length > 500) {
    const keep = ids.sort((a, b) => v.at[b] - v.at[a]).slice(0, 500);
    v = { base: v.base, at: Object.fromEntries(keep.map((k) => [k, v.at[k]])) };
  }
  seen.value = v;
  store.set(key(), JSON.stringify(v));
}

export function markSeen(s: Pick<Session, "id" | "updated">): void {
  const v = seen.peek();
  if ((v.at[s.id] || 0) >= s.updated) return;
  writeSeen({ base: v.base, at: { ...v.at, [s.id]: s.updated } });
}

/** 纯函数：有没看过的新结果（已完成或已停止，而且更新时间比上次看的晚） */
export function isFresh(s: Session, v: Seen, openId: string | null): boolean {
  if (s.id === openId) return false;
  if (s.status !== "done" && s.status !== "stopped") return false;
  return s.updated > Math.max(v.base, v.at[s.id] || 0);
}

export const freshIds = computed(() => {
  const v = seen.value;
  const open = pageVisible.value ? (current.value ? String(current.value) : null) : null;
  return new Set(sessions.value.filter((s) => isFresh(s, v, open)).map((s) => s.id));
});

/** 要你处理的会话数：等确认 / 等回答的 + 有新结果的 */
export const attentionCount = computed(() =>
  sessions.value.filter((s) => (s.pending || 0) > 0).length + freshIds.value.size);

/** 桌面软件里让任务栏图标闪一下（老版本桌面软件没这个权限：静默失败） */
export function requestAttention(): void {
  if (!isDesktop() || document.hasFocus()) return;
  invoke("plugin:window|request_user_attention", { label: "main", value: 2 }).catch(() => {});
}

/** 某个会话一轮做完了（events.ts 收到 assistant / error 消息时调用） */
export function notifyDone(sid: string, role: string): void {
  const s = sessions.peek().find((x) => x.id === sid);
  const title = s ? s.title : "会话";
  systemNotify((role === "error" ? "没做完：" : "做完了：") + title);
  requestAttention();
}

/** 开始跟踪（登录以后）。返回停止函数 */
export function startAttention(): () => void {
  seen.value = readSeen();
  const onVis = () => { pageVisible.value = document.visibilityState === "visible"; };
  document.addEventListener("visibilitychange", onVis);
  const stopSeen = effect(() => {
    const s = currentSess.value;
    if (s && pageVisible.value && (s.status === "done" || s.status === "stopped" || s.status === "idle")) markSeen(s);
  });
  const stopTitle = effect(() => {
    const n = attentionCount.value;
    document.title = n ? `(${n}) ${BASE_TITLE}` : BASE_TITLE;
  });
  return () => {
    document.removeEventListener("visibilitychange", onVis);
    stopSeen(); stopTitle();
    document.title = BASE_TITLE;
  };
}
