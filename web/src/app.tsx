// 应用外壳：竖栏、值班目录、主区域（值班板 / 对话）、步骤记录页、通用对话框、提示条、命令面板、登录层。
import { lazy, Suspense } from "preact/compat";
import { useEffect } from "preact/hooks";
import { Skeleton } from "./components/Empty";
import { Login } from "./features/auth/Login";
import { Chat } from "./features/chat/Chat";
import { StepsPage } from "./features/chat/StepsPage";
import { FilesHost } from "./features/files/Host";
import { FilesSheet } from "./features/files/Files";
import { Board } from "./features/home/Board";
import { DialogHost, Palette, Toasts } from "./features/shell/Overlays";
import { MobileTabs, Rail, Sidebar } from "./features/shell/Shell";
import { closeOverlay, mainRoute, overlayRoute, route } from "./router";
import { loginVisible, me } from "./stores/auth";
import { dialog, dismissDialog, paletteOpen } from "./stores/ui";

// 不是人人每天都用的页面（知识库、技能、用量、手机、管理后台、登记看板）按需加载：打开时才下载那部分代码
const KbSheet = lazy(() => import("./features/kb/Kb").then((m) => ({ default: m.KbSheet })));
const SkillsSheet = lazy(() => import("./features/skills/Skills").then((m) => ({ default: m.SkillsSheet })));
const UsageSheet = lazy(() => import("./features/account/Usage").then((m) => ({ default: m.UsageSheet })));
const MobileSheet = lazy(() => import("./features/account/Mobile").then((m) => ({ default: m.MobileSheet })));
const AdminSheet = lazy(() => import("./features/admin/Admin").then((m) => ({ default: m.AdminSheet })));
const RegSheet = lazy(() => import("./features/reg/Reg").then((m) => ({ default: m.RegSheet })));
const LAZY = { kb: KbSheet, skills: SkillsSheet, usage: UsageSheet, mobile: MobileSheet, admin: AdminSheet, reg: RegSheet } as const;

/** 代码还在下载时先放一张带占位条的空册页 */
function SheetLoading() {
  return <div class="veil"><section class="sheet"><div class="pane"><Skeleton rows={6} /></div></section></div>;
}

function LazySheet() {
  const name = overlayRoute.value?.name;
  const C = name && name in LAZY ? LAZY[name as keyof typeof LAZY] : null;
  return C ? <Suspense fallback={<SheetLoading />}><C /></Suspense> : null;
}

/** 全局快捷键：Ctrl/⌘+K 命令面板；Esc 按层关闭（命令面板、对话框、各个弹层页、管理后台） */
function useGlobalKeys() {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!me.value) return;
        paletteOpen.value = !paletteOpen.value;
        return;
      }
      if (e.key !== "Escape") return;
      if (paletteOpen.value) { paletteOpen.value = false; return; }
      if (dialog.value) { dismissDialog(); return; }
      const o = overlayRoute.value?.name;
      // 知识库里有没保存的编辑时，关闭由离开守卫先问一句
      if (o === "steps" || o === "files" || o === "kb" || o === "skills" || o === "usage" || o === "mobile" || o === "admin" || o === "reg") closeOverlay();
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, []);
}

export function App() {
  useGlobalKeys();
  const m = mainRoute.value;
  const chat = m.name === "session" || m.name === "new";
  const board = route.value.name === "board";
  const u = me.value;
  return (
    <div class="px">
      <div class={"app " + (chat ? "l2" : "l1")} data-m={board ? "board" : "list"}>
        <Rail level2={chat} />
        {!chat && <MobileTabs />}
        <Sidebar />
        <main class="main">{u ? (chat ? <Chat /> : <Board />) : null}</main>
      </div>
      {u && <StepsPage />}
      {u && <FilesSheet />}
      {u && <LazySheet />}
      <FilesHost />
      <DialogHost />
      <Palette />
      {loginVisible.value && !u && <Login />}
      <Toasts />
    </div>
  );
}
