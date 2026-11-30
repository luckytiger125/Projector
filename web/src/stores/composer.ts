// 输入区的引用、技能、工作目录，以及我能用的技能列表。输入框的文字不放这里（不受控，发送时读值）。
import { signal } from "@preact/signals";
import { api } from "../lib/api";
import { me, store } from "./auth";

export interface Ref { path: string; abs: string; name: string; dir: boolean }
export interface Skill { name: string; title?: string | null; description?: string; version?: number; [k: string]: unknown }

/** 技能的显示名：有中文名用中文名，没有就用内部标识 */
export const skillLabel = (s: { name: string; title?: string | null } | null | undefined): string => (s?.title || "").trim() || s?.name || "";
/** 按内部标识找显示名（输入区的技能标签用） */
export const skillTitleOf = (name: string): string => skillLabel(mySkills.value.find((s) => s.name === name) || { name });

export const refs = signal<Ref[]>([]);
/** 选中的技能名，空串表示没选 */
export const skill = signal("");
/** 新会话还没创建时先记着的工作目录 */
export const workDir = signal("");
export const mySkills = signal<Skill[]>([]);
/** 命令面板的“选择技能”要让输入区弹出技能列表：加一，输入区监听 */
export const skillPopRequest = signal(0);

/** 清掉引用和技能（发送后、新建会话时）。workDir 不动：它在会话创建时才清 */
export function resetComposer(): void {
  refs.value = [];
  skill.value = "";
}

export function addRef(entry: { abs: string; name: string; dir?: boolean }): void {
  if (refs.value.some((r) => r.abs === entry.abs)) return;
  refs.value = [...refs.value, { path: entry.abs, abs: entry.abs, name: entry.name, dir: !!entry.dir }];
}

export function removeRef(i: number): void {
  refs.value = refs.value.filter((_, j) => j !== i);
}

export async function loadSkills(): Promise<void> {
  mySkills.value = await api<Skill[]>("/api/skills/mine").catch(() => []);
}

// ---------- 草稿：每个会话各存一份（只存在这台电脑的浏览器里），切走再回来还在，发送后清掉 ----------
const DRAFT_MAX = 20000;
const draftKey = (sid: string | number | null | undefined): string => `draft:${me.peek()?.id ?? 0}:${sid ?? "new"}`;
export const loadDraft = (sid: string | number | null | undefined): string => store.get(draftKey(sid));
export function saveDraft(sid: string | number | null | undefined, text: string): void {
  if (text.trim()) store.set(draftKey(sid), text.slice(0, DRAFT_MAX)); else store.del(draftKey(sid));
}
export const clearDraft = (sid: string | number | null | undefined): void => store.del(draftKey(sid));

let draftSid: string | null | undefined;

/** 输入区换了会话：把那个会话的草稿填回输入框。
 *  从“新会话”变成刚建好的会话（发送、上传时）时，输入框里的字跟过去，不清空。命令面板等刚 set 过文字时不覆盖 */
export function restoreDraft(sid: string | null): void {
  const prev = draftSid;
  draftSid = sid;
  if (!inputEl || prev === sid || pendingText !== null) return;
  const saved = loadDraft(sid);
  if (prev === null && sid && !saved) {
    saveDraft(sid, inputEl.value);
    clearDraft(null);
    return;
  }
  inputEl.value = saved;
  inputEl.dispatchEvent(new Event("input"));
}

// ---------- 输入框本身（不受控，只留一个句柄给命令面板等用） ----------
let inputEl: HTMLTextAreaElement | null = null;
let pendingText: string | null = null;

function applyPending(): void {
  if (!inputEl || pendingText === null) return;
  const t = pendingText;
  pendingText = null;
  inputEl.value = t;
  inputEl.dispatchEvent(new Event("input"));   // 让输入区重算高度
  setTimeout(() => { inputEl?.focus(); inputEl?.setSelectionRange(t.length, t.length); }, 50);
}

/** 输入区组件挂载 / 卸载时登记 */
export function registerInput(el: HTMLTextAreaElement | null): void {
  inputEl = el;
  if (!el) { draftSid = undefined; return; }   // 卸载了：下次挂载时重新填草稿
  applyPending();
}

export const composerInput = {
  focus(): void { setTimeout(() => inputEl?.focus(), 0); },
  /** 把文字填进输入框并把光标放到末尾；输入区还没挂载（比如刚跳到新会话）就等它挂载后再填 */
  set(text: string): void { pendingText = text; applyPending(); },
  get value(): string { return inputEl ? inputEl.value : ""; },
};
