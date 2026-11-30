// 启动和进入应用：把各个 store 串起来的编排。和老代码 enter() / 启动那几行对应。
// 本模块 import 时没有副作用；第二步由 main.tsx 调用 startApp()。
import { me, bootstrapAuth } from "./auth";
import type { User } from "../lib/types";
import { resetChat } from "./chat";
import { loadSkills, resetComposer } from "./composer";
import { connect, onReload } from "./events";
import { resetFiles } from "./files";
import { loadRoots } from "./roots";
import { loadGroups, loadSections, resetSessions } from "./sessions";
import { startAttention } from "./attention";

let stopAttention: (() => void) | null = null;

const enterHooks = new Set<(u: User) => void>();
/** 进入应用时额外要做的事（取知识库数据，见 stores/kbsync.ts） */
export function onEnter(fn: (u: User) => void): () => void {
  enterHooks.add(fn);
  return () => enterHooks.delete(fn);
}

/** 登录成功或启动取到用户后调用：重置所有状态，取分区和技能，连事件流（连上后第一次 open 会拉会话列表） */
export function enterApp(user: User): void {
  // 先重置，再设 me：设 me 会触发路由同步去取当前网址对应的会话，不能被后面的重置清掉
  resetSessions();
  resetChat();
  resetComposer();
  resetFiles();
  me.value = user;
  stopAttention?.();
  stopAttention = startAttention();   // 标题上的数字、侧栏“有新结果”（看过的记录按人存）
  void loadSections();
  void loadGroups();
  for (const fn of enterHooks) fn(user);
  connect();
  void loadSkills();
}

/** 启动：有令牌就补种 cookie、取 /api/me、进入应用；没有令牌显示登录页（登录成功后由登录组件调用 enterApp） */
export async function startApp(): Promise<void> {
  onReload(() => { void loadRoots(); });   // 整体重载时，文件库根目录还没取过就取一次（对话里缩短路径要用）
  const u = await bootstrapAuth();
  if (u) enterApp(u);
}
