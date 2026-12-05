// 会话列表和分区。当前打开的会话在 chat.ts；这里不依赖 chat.ts（chat.ts 依赖这里）。
import { computed, signal } from "@preact/signals";
import { api, apiPages, post } from "../lib/api";
import type { Section, Session } from "../lib/types";
import { mainRoute } from "../router";
import { me } from "./auth";

export const sessions = signal<Session[]>([]);
/** 个人分组（每个人自己整理会话用，和全队共用的分区不同） */
export interface UserGroup { id: number; name: string; sort: number; collapsed: boolean; session_count?: number }
export const userGroups = signal<UserGroup[]>([]);
export const sections = signal<Section[]>([]);
/** null=全部，0=未分类，其他=分区 id */
export const currentSection = signal<number | null>(null);
/** 会话列表快照的事件序号：session 事件序号不大于它就不覆盖列表项 */
export const listSeq = signal(0);
/** 列表搜索框的内容 */
export const query = signal("");
/** 会话列表第一页到了没有（没到时侧栏显示加载占位） */
export const sessionsLoaded = signal(false);

/** home 值班板 / chat 会话页。由路由推出（老代码里是独立变量），弹层不改变它 */
export const viewMode = computed<"home" | "chat">(() => {
  const n = mainRoute.value.name;
  return n === "new" || n === "session" ? "chat" : "home";
});

// ---------- 分区 ----------

export function sectionName(id: unknown): string {
  if (id === null || id === undefined || id === "") return "全部";
  if (Number(id) === 0) return "未分类";
  const s = sections.value.find((x) => Number(x.id) === Number(id));
  return s ? s.name : "未分类";
}

export function sessionSectionName(id: unknown): string {
  if (id === null || id === undefined || Number(id) === 0) return "未分类";
  const s = sections.value.find((x) => Number(x.id) === Number(id));
  return s ? s.name : "未分类";
}

export function sectionMatch(sectionId: unknown, cur: number | null = currentSection.value): boolean {
  if (cur === null) return true;
  if (Number(cur) === 0) return sectionId === null || sectionId === undefined || Number(sectionId) === 0;
  return Number(sectionId) === Number(cur);
}

export async function loadSections(): Promise<void> {
  try {
    const d = await api("/api/sections");
    sections.value = Array.isArray(d) ? d : (d && d.sections) || [];
  } catch { sections.value = []; }
  const cur = currentSection.value;
  if (cur !== null && cur !== 0 && !sections.value.some((s) => Number(s.id) === Number(cur))) currentSection.value = null;
}

/** 选分区：重取列表（失败不抛，和老代码选分区后的行为一致由调用方处理） */
export function selectSection(id: number | null): Promise<void> {
  currentSection.value = id;
  return loadSessions();
}

// ---------- 列表 ----------

const PAGE = 200;
let loadSeq = 0;

/** 按页取：第一页一到就显示，后面的页接着取、接在后面。中途又调了一次（换分区、重连）的话，旧的那次作废 */
export async function loadSessions(): Promise<void> {
  const seq = ++loadSeq;
  const cur = currentSection.value;
  const qs = cur === null ? "" : `?section_id=${encodeURIComponent(cur)}`;
  const onSeq = (n: number) => { if (seq === loadSeq) listSeq.value = n; };
  const onPage = (rows: Session[], first: boolean): boolean => {
    if (seq !== loadSeq) return false;
    if (first) { sessions.value = rows; sessionsLoaded.value = true; return true; }
    // 取后面几页的时候，前面的会话可能已经被事件更新过：已有的不覆盖
    const have = new Set(sessions.value.map((s) => s.id));
    sessions.value = [...sessions.value, ...rows.filter((s) => !have.has(s.id))];
    return true;
  };
  let started = false;
  const page = (rows: Session[], first: boolean) => { started = true; return onPage(rows, first); };
  try { await apiPages<Session>("/api/sessions" + qs, PAGE, page, { onSeq }); }
  catch (e) {
    if (started) return;   // 第一页已经显示了，后面的页没取到：留着已有的，下次刷新再取
    if (!qs) { sessionsLoaded.value = true; throw e; }
    await apiPages<Session>("/api/sessions", PAGE, page, { onSeq }).finally(() => { sessionsLoaded.value = true; });
  }
}

/** 只处理列表这一半：自己的会话放到最前并按 updated 倒序。当前会话的更新在 chat.ts 的 upsertSession 里 */
export function upsertInList(s: Session): void {
  if (!me.value || s.user_id !== me.value.id) return;
  const list = sessions.value.filter((x) => x.id !== s.id);
  list.unshift(s);
  list.sort((a, b) => b.updated - a.updated);
  sessions.value = list;
}

export function removeFromList(id: string): void {
  sessions.value = sessions.value.filter((s) => s.id !== id);
}

// ---------- 个人分组 ----------

export async function loadGroups(): Promise<void> {
  userGroups.value = await api<UserGroup[]>("/api/session-groups").catch(() => [] as UserGroup[]);
}

export async function createGroup(name: string): Promise<UserGroup> {
  const g = await post("/api/session-groups", { name });
  userGroups.value = [...userGroups.value, g];
  return g;
}

export async function renameGroup(id: number, name: string): Promise<void> {
  const g = await post("/api/session-groups/" + id, { name }, "PATCH");
  userGroups.value = userGroups.value.map((x) => (x.id === id ? { ...x, name: g.name } : x));
}

/** 折叠 / 展开：先改界面，记到服务端（失败不提示，下次刷新以服务端为准） */
export function toggleGroup(id: number): void {
  const g = userGroups.value.find((x) => x.id === id);
  if (!g) return;
  userGroups.value = userGroups.value.map((x) => (x.id === id ? { ...x, collapsed: !x.collapsed } : x));
  void post("/api/session-groups/" + id, { collapsed: !g.collapsed }, "PATCH").catch(() => {});
}

/** 删分组：会话回到未分组（会话的更新由随后的 session 事件带回来，这里先改本地列表免得闪一下） */
export async function deleteGroup(id: number): Promise<void> {
  await api("/api/session-groups/" + id, { method: "DELETE" });
  userGroups.value = userGroups.value.filter((x) => x.id !== id);
  sessions.value = sessions.value.map((s) => (s.group_id === id ? { ...s, group_id: null } : s));
}

/** 把会话移进分组；gid = 0 移出分组 */
export async function moveToGroup(sid: string, gid: number): Promise<void> {
  const s = await post("/api/sessions/" + sid, { group_id: gid }, "PATCH");
  sessions.value = sessions.value.map((x) => (x.id === sid ? { ...x, group_id: s.group_id ?? null } : x));
}

export async function renameSessionById(sid: string, title: string): Promise<void> {
  const s = await post("/api/sessions/" + sid, { title }, "PATCH");
  sessions.value = sessions.value.map((x) => (x.id === sid ? { ...x, title: s.title } : x));
}

// ---------- 分组（个人分组在前，其余按今天 / 昨天 / 7 天内 / 更早） ----------

export interface SessionGroup { name: string; items: Session[]; /** 个人分组才有 */ group?: UserGroup }

/** 纯函数：把会话按更新时间分组。now 可注入。先匹配到的组优先，一个会话只出现一次 */
export function groupSessions(list: Session[], now: Date = new Date()): SessionGroup[] {
  const today = new Date(now.toDateString()).getTime() / 1000;
  const groups: [string, (s: Session) => boolean][] = [
    ["今天", (s) => s.updated >= today],
    ["昨天", (s) => s.updated >= today - 86400],
    ["7 天内", (s) => s.updated >= today - 6 * 86400],
    ["更早", () => true],
  ];
  const used = new Set<string>();
  const out: SessionGroup[] = [];
  for (const [name, test] of groups) {
    const items = list.filter((s) => !used.has(s.id) && test(s));
    if (!items.length) continue;
    items.forEach((s) => used.add(s.id));
    out.push({ name, items });
  }
  return out;
}

/** 当前分区 + 搜索词过滤后的会话 */
export const filtered = computed(() => {
  const q = query.value.trim().toLowerCase();
  return sessions.value.filter((s) => sectionMatch(s.section_id) && (!q || s.title.toLowerCase().includes(q)));
});

/** 纯函数：个人分组在前（按分组顺序，空分组也显示，搜索时除外），没分组的会话再按时间分组 */
export function groupWithUser(list: Session[], ugs: UserGroup[], searching = false, now: Date = new Date()): SessionGroup[] {
  const known = new Set(ugs.map((g) => g.id));
  const mine: SessionGroup[] = [];
  for (const g of ugs) {
    const items = list.filter((s) => s.group_id === g.id);
    if (searching && !items.length) continue;
    mine.push({ name: g.name, items, group: g });
  }
  const rest = list.filter((s) => !s.group_id || !known.has(s.group_id));
  return [...mine, ...groupSessions(rest, now)];
}

export const groups = computed(() => groupWithUser(filtered.value, userGroups.value, !!query.value.trim()));

/** 当前分区里今天有更新的会话数（左栏计数） */
export const todayCount = computed(() => {
  const today = new Date(new Date().toDateString()).getTime() / 1000;
  return sessions.value.filter((s) => sectionMatch(s.section_id) && s.updated >= today).length;
});

export function resetSessions(): void {
  sessions.value = [];
  userGroups.value = [];
  sections.value = [];
  currentSection.value = null;
}
