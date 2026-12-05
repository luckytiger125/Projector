// 外壳：竖栏、手机页签、值班目录（新会话、搜索、分区、入口、会话列表、用户卡片和菜单）。
import { useRef, useState } from "preact/hooks";
import { changePassword, pickAvatar } from "../account/dialogs";
import { avatarEl } from "../../lib/avatars";
import { isMac } from "../../lib/desktop";
import { hm, pad, sessStatus } from "../../lib/format";
import { useMenuKeys, useOutsideClick } from "../../lib/hooks";
import { Icon } from "../../lib/icons";
import type { Session } from "../../lib/types";
import { back, mainRoute, navigate, route } from "../../router";
import { isAdmin, logout, me } from "../../stores/auth";
import { access as regAccess } from "../../stores/reg";
import { current, deleteSession } from "../../stores/chat";
import { resetComposer } from "../../stores/composer";
import { freshIds } from "../../stores/attention";
import { lastKbPath, kbCount } from "../../stores/kb";
import {
  createGroup, currentSection, deleteGroup, groups, moveToGroup, query, renameGroup, renameSessionById, sections, selectSection,
  sectionName, sessionsLoaded, todayCount, toggleGroup, userGroups,
} from "../../stores/sessions";
import type { SessionGroup } from "../../stores/sessions";
import type { ComponentChildren } from "preact";
import { THEMES, confirmBox, cycleTheme, paletteOpen, promptBox, theme, toast } from "../../stores/ui";
import { loc } from "../../router";
import { EmptyState, Skeleton } from "../../components/Empty";


// ---------- 主入口：桌面在竖栏里竖排，手机在值班目录里横排 ----------
function NavItems() {
  const m = mainRoute.value;
  const r = route.value.name;
  const home = (m.name === "home" || m.name === "board") && r !== "files";
  const on = (yes: boolean) => (yes ? "on" : "");
  const kb = kbCount.value;
  const item = (yes: boolean, icon: string, label: string, go: () => void, cnt?: number) => (
    <a class={on(yes)} href="#" title={label} aria-current={yes ? "page" : undefined}
      onClick={(e) => { e.preventDefault(); go(); }}>
      <Icon name={icon} size={18} /><span class="lb">{label}</span>{cnt ? <span class="cnt">{cnt}</span> : null}
    </a>
  );
  return (
    <>
      {item(home, "chat", "值班板", () => navigate("/", { force: true }))}
      {item(r === "files", "folder", "文件库", () => navigate("/files"))}
      {item(r === "kb", "book", "知识库", () => navigate(lastKbPath.value), kb)}
      {regAccess.value.manager && item(r === "reg", "steps", "登记看板", () => navigate("/reg"))}
      {isAdmin.value && item(r === "admin", "users", "管理后台", () => navigate("/admin/users"))}
    </>
  );
}

// ---------- 竖栏（手机上是顶栏） ----------
export function Rail({ level2 }: { level2: boolean }) {
  const goBack = () => {
    const st = loc.value.state;
    if (st.app && st.idx > 0) back(); else navigate("/");
  };
  const th = THEMES[theme.value];
  return (
    <aside class="rail">
      {level2 && <button class="icon-btn m-only" title="返回" aria-label="返回" onClick={goBack}><Icon name="chevL" size={20} /></button>}
      <span class="seal" title="综合部工作台">值</span>
      <span class="vert">综合部工作台</span>
      <nav class="rail-nav" aria-label="主入口"><NavItems /></nav>
      <div class="rail-foot">
        <button class="icon-btn" title={"主题：" + th[0] + "（点击切换）"} aria-label={"主题：" + th[0]} onClick={() => { cycleTheme(); }}>
          <Icon name={th[1]} size={18} />
        </button>
        <span class="yr">{new Date().getFullYear()}</span>
      </div>
      <button class="icon-btn m-only" title="搜索" aria-label="搜索" onClick={() => { paletteOpen.value = true; }}><Icon name="search" size={20} /></button>
    </aside>
  );
}

/** 手机第一级：值班目录 / 值班板 */
export function MobileTabs() {
  const board = route.value.name === "board";
  return (
    <nav class="m-tabs">
      <a class={board ? "" : "on"} onClick={() => navigate("/", { force: true })}>值班目录</a>
      <a class={board ? "on" : ""} onClick={() => navigate("/board", { force: true })}>值班板</a>
    </nav>
  );
}

// ---------- 下拉菜单外壳：带键盘操作（lib/hooks 的 useMenuKeys） ----------
function MenuBox({ class: cls, close, children }: { class: string; close: () => void; children: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  useMenuKeys(ref, close);
  return <div ref={ref} class={cls} onClick={(e) => e.stopPropagation()}>{children}</div>;
}

// ---------- 分区选择 ----------
function SectionBar() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutsideClick(open, (t) => !!ref.current?.contains(t), () => setOpen(false));
  const cur = currentSection.value;
  const item = (value: number | null, name: string, count?: unknown) => (
    <button type="button" class={String(cur ?? "") === String(value ?? "") ? "on" : ""}
      onClick={() => { setOpen(false); void selectSection(value).catch((e) => toast(e.message, "err")); }}>
      <span>{name}</span>{count != null && count !== "" ? <small>{String(count)}</small> : null}
    </button>
  );
  return (
    <div class="sec-bar" ref={ref}>
      <button class="sec-btn" type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>分区 · <b>{sectionName(cur)}</b></button>
      {open && (
        <MenuBox class="sec-pop" close={() => setOpen(false)}>
          {item(null, "全部")}
          {item(0, "未分类")}
          {sections.value.filter((s) => !s.archived).map((s) => item(s.id, s.name, s.my_session_count ?? s.session_count))}
        </MenuBox>
      )}
    </div>
  );
}

// ---------- 会话行 ----------
function dotOf(s: Session): string {
  const [, cls] = sessStatus(s);
  if (cls === "run") return "run";
  if (cls === "wait") return "wait";
  if (s.status === "queued") return "queue";
  return "";
}

const err = (e: unknown) => toast((e as Error).message, "err");

export async function askRenameSession(s: Session): Promise<void> {
  const t = await promptBox({ title: "重命名会话", message: "给这个会话起个好找的名字", value: s.title, placeholder: "比如：九月供应商对账" });
  if (t && t.trim() && t.trim() !== s.title) await renameSessionById(String(s.id), t.trim()).catch(err);
}

export async function askNewGroup(moveSid?: string): Promise<void> {
  const n = await promptBox({ title: "新建分组", message: "分组只有你自己看得到，用来整理会话。", placeholder: "比如：客户 A、月度报表", ok: "新建" });
  if (!n || !n.trim()) return;
  try {
    const g = await createGroup(n.trim());
    if (moveSid) await moveToGroup(moveSid, g.id);
    toast(moveSid ? `已移到「${g.name}」` : `已新建分组「${g.name}」`, "ok");
  } catch (e) { err(e); }
}

/** 会话行的“更多”菜单：重命名、移到分组、删除 */
function RowMenu({ s, close }: { s: Session; close: () => void }) {
  const go = (fn: () => unknown) => (e: Event) => { e.stopPropagation(); close(); void fn(); };
  const del = async () => {
    if (!(await confirmBox({ title: "删除", message: "删除这个会话、聊天记录和上传到工作区的文件？", ok: "删除", danger: true }))) return;
    deleteSession(s.id).catch(err);
  };
  const ugs = userGroups.value;
  return (
    <MenuBox class="row-menu" close={close}>
      <button onClick={go(() => askRenameSession(s))}><Icon name="edit" size={15} />重命名</button>
      <div class="rm-h">移到分组</div>
      {ugs.map((g) => (
        <button key={g.id} class={s.group_id === g.id ? "on" : ""} disabled={s.group_id === g.id}
          onClick={go(() => moveToGroup(String(s.id), g.id).then(() => toast(`已移到「${g.name}」`, "ok"), err))}>
          <Icon name="folder" size={15} /><span>{g.name}</span>{s.group_id === g.id ? <Icon name="check" size={14} /> : null}
        </button>
      ))}
      <button onClick={go(() => askNewGroup(String(s.id)))}><Icon name="plus" size={15} />新建分组…</button>
      {s.group_id ? <button onClick={go(() => moveToGroup(String(s.id), 0).catch(err))}><Icon name="x" size={15} />移出分组</button> : null}
      <hr />
      <button class="danger" onClick={go(del)}><Icon name="trash" size={15} />删除</button>
    </MenuBox>
  );
}

function SessRow({ s }: { s: Session }) {
  const [label] = sessStatus(s);
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutsideClick(menu, (t) => !!ref.current?.contains(t), () => setMenu(false));
  const mine = s.user_id === me.value?.id;
  const fresh = freshIds.value.has(s.id);
  return (
    <div ref={ref} class={"row" + (s.id === current.value ? " on" : "") + (s.pending ? " unread" : "") + (fresh ? " fresh unread" : "") + (menu ? " menu-open" : "")}
      title={`${s.title}（${fresh ? "有新结果，还没看" : label}）`} draggable={mine}
      onDragStart={(e) => { e.dataTransfer?.setData("text/x-projector-session", String(s.id)); if (e.dataTransfer) e.dataTransfer.effectAllowed = "move"; }}
      onClick={() => navigate("/s/" + s.id)} onDblClick={(e) => { e.stopPropagation(); if (mine) void askRenameSession(s); }}>
      <span class={"dot " + (fresh ? "fresh" : dotOf(s))} aria-label={fresh ? "有新结果" : label} />
      <span class="t">{s.title}</span>
      <span class="tm">{hm(s.updated)}</span>
      {mine && (
        <span class="acts">
          <button class="icon-btn" title="更多：重命名、移到分组、删除" aria-label="更多" aria-haspopup="menu" aria-expanded={menu}
            onClick={(e) => { e.stopPropagation(); setMenu(!menu); }}><Icon name="more" size={15} /></button>
        </span>
      )}
      {menu && <RowMenu s={s} close={() => setMenu(false)} />}
    </div>
  );
}

// ---------- 分组标题 ----------
function GroupHead({ g }: { g: SessionGroup }) {
  const ug = g.group;
  const [over, setOver] = useState(false);
  if (!ug) return <div class="grp">{g.name}<span class="n">{g.items.length}</span></div>;
  const rename = async (e: Event) => {
    e.stopPropagation();
    const n = await promptBox({ title: "重命名分组", value: ug.name, ok: "保存" });
    if (n && n.trim() && n.trim() !== ug.name) await renameGroup(ug.id, n.trim()).catch(err);
  };
  const del = async (e: Event) => {
    e.stopPropagation();
    if (!(await confirmBox({ title: "删除分组", message: `删除分组「${ug.name}」？里面的 ${g.items.length} 个会话不会删，会回到未分组。`, ok: "删除分组", danger: true }))) return;
    await deleteGroup(ug.id).catch(err);
  };
  return (
    <div class={"grp ug" + (ug.collapsed ? " collapsed" : "") + (over ? " drop" : "")} role="button" tabIndex={0}
      aria-expanded={!ug.collapsed} title="点击折叠 / 展开；可以把会话拖到这里"
      onClick={() => toggleGroup(ug.id)} onKeyDown={(e) => { if (e.key === "Enter") toggleGroup(ug.id); }}
      onDragOver={(e) => { if (e.dataTransfer?.types.includes("text/x-projector-session")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault(); setOver(false);
        const sid = e.dataTransfer?.getData("text/x-projector-session");
        if (sid) void moveToGroup(sid, ug.id).then(() => toast(`已移到「${ug.name}」`, "ok"), err);
      }}>
      <Icon name="chevD" size={12} class="gchev" /><Icon name="folder" size={13} />
      <span class="gname">{g.name}</span><span class="n">{g.items.length}</span>
      <span class="gacts">
        <button class="icon-btn" title="重命名分组" aria-label="重命名分组" onClick={rename}><Icon name="edit" size={13} /></button>
        <button class="icon-btn" title="删除分组" aria-label="删除分组" onClick={del}><Icon name="trash" size={13} /></button>
      </span>
    </div>
  );
}

/** 时间分组（未分组的会话）也接受拖放：拖回来 = 移出分组 */
function UngroupDrop({ children, first }: { children: ComponentChildren; first: boolean }) {
  const [over, setOver] = useState(false);
  if (!first) return <>{children}</>;
  return (
    <div class={over ? "ug-drop drop" : "ug-drop"}
      onDragOver={(e) => { if (e.dataTransfer?.types.includes("text/x-projector-session")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault(); setOver(false);
        const sid = e.dataTransfer?.getData("text/x-projector-session");
        if (sid) void moveToGroup(sid, 0).catch(err);
      }}>{children}</div>
  );
}

// ---------- 用户菜单 ----------
function UserMenu({ close }: { close: () => void }) {
  const u = me.value!;
  const th = THEMES[theme.value];
  const go = (fn: () => void) => () => { close(); fn(); };
  return (
    <MenuBox class="user-menu" close={close}>
      <button onClick={go(() => pickAvatar())}><Icon name="user" size={16} />更换头像</button>
      <button onClick={go(() => navigate("/skills"))}><Icon name="puzzle" size={16} />我的技能</button>
      <button onClick={go(() => navigate("/usage"))}><Icon name="steps" size={16} />我的用量</button>
      <button onClick={go(() => navigate("/mobile"))}><Icon name="phone" size={16} />在手机上打开</button>
      {u.role === "admin" && <button onClick={go(() => navigate("/admin/users"))}><Icon name="shield" size={16} />管理后台</button>}
      <hr />
      <button onClick={go(() => { cycleTheme(); })}><Icon name={th[1]} size={16} />主题：{th[0]}</button>
      <button onClick={go(() => changePassword())}><Icon name="key" size={16} />修改密码</button>
      <button onClick={go(async () => { if (await confirmBox({ title: "退出登录", message: "退出登录？", ok: "退出登录" })) await logout(); })}><Icon name="logout" size={16} />退出登录</button>
    </MenuBox>
  );
}

function UserCard() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutsideClick(open, (t) => !!ref.current?.contains(t), () => setOpen(false));
  const u = me.value;
  if (!u) return null;
  return (
    <div class="side-foot" ref={ref} onClick={() => setOpen(!open)}>
      <span class="avatar" dangerouslySetInnerHTML={{ __html: avatarEl(u.avatar, 36) }} />
      <div style="flex:1;min-width:0">
        <div class="nm">{u.display_name}</div>
        <div class="rl">{u.role === "admin" ? <span class="tag">管理员</span> : "@" + u.username}</div>
      </div>
      <button class="icon-btn" title="账号菜单" aria-label="账号菜单" aria-haspopup="menu" aria-expanded={open}><Icon name="chevD" size={16} /></button>
      {open && <UserMenu close={() => setOpen(false)} />}
    </div>
  );
}

// ---------- 值班目录 ----------
export function Sidebar() {
  const q = query.value.trim();
  const list = groups.value;
  const newSession = () => { resetComposer(); navigate("/s/new"); };
  return (
    <aside class="side" id="side">
      <div class="side-head">
        <div class="kicker"><span>今日会话</span><b>{pad(todayCount.value)}</b></div>
        <h2>值班目录</h2>
        <button class="btn primary block" onClick={newSession}><Icon name="plus" size={16} />新会话</button>
        <label class="searchbox">
          <Icon name="search" size={15} />
          <input placeholder="搜索会话" value={query.value} onInput={(e) => { query.value = (e.target as HTMLInputElement).value; }} />
          <kbd>{isMac() ? "⌘K" : "Ctrl K"}</kbd>
        </label>
        <SectionBar />
      </div>
      <nav class="nav m-nav" aria-label="主入口"><NavItems /></nav>
      <div class="side-list">
        <div class="side-list-tools">
          <button class="btn ghost sm" type="button" title="新建一个只有你看得到的分组，用来整理会话" onClick={() => void askNewGroup()}>
            <Icon name="group" size={14} />新建分组
          </button>
        </div>
        {list.length === 0 && !q && !sessionsLoaded.value && <Skeleton rows={6} class="rows" />}
        {list.length === 0 && (q || sessionsLoaded.value) && (
          q ? <EmptyState compact icon="search" title="没有匹配的会话" hint="换个词，或清空搜索框" />
            : <EmptyState compact icon="chat" title={currentSection.value === null ? "还没有会话" : "这个分区还没有会话"} action={{ label: "新会话", icon: "plus", onClick: newSession }} />
        )}
        {list.map((g, i) => {
          const firstTime = !g.group && (i === 0 || !!list[i - 1].group);
          return (
            <UngroupDrop key={g.group ? "g" + g.group.id : g.name} first={firstTime}>
              <div>
                <GroupHead g={g} />
                {!(g.group && g.group.collapsed) && g.items.map((s) => <SessRow key={s.id} s={s} />)}
                {g.group && !g.group.collapsed && g.items.length === 0 && <div class="ug-empty">把会话拖到这里，或在会话的“…”菜单里移进来</div>}
              </div>
            </UngroupDrop>
          );
        })}
      </div>
      <UserCard />
    </aside>
  );
}

