// 扫码登记页：首页五个入口 + 五张表 + 提交成功的回执。数据都从 /api/reg/public/* 取，不要登录。
// 姓名填一次存在这台手机上；网址带 ?car=车牌（车上贴的码）时直接打开这辆车的领用或归还。
import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { RegMe, RegState, RegTrip } from "../lib/regtypes";
import { hoursText } from "../lib/regtypes";
import type { View, Receipt, FormProps } from "./parts";
import { TITLES, ls, call, clean, inp, Note } from "./parts";
import { CarForm, SealForm, SupplyForm, FuelForm, ArcForm } from "./forms";

// ---------- 页面 ----------
function NameSheet({ value, staff, onSave, onClose }: { value: string; staff: string[]; onSave: (n: string) => void; onClose?: () => void }) {
  const [v, setV] = useState(value);
  const n = clean(v);
  return (
    <div class="sheet-bg" onClick={(e) => { if (e.target === e.currentTarget && onClose) onClose(); }}>
      <div class="sheet">
        <h3>你的姓名</h3>
        <p>只填一次，这台手机会记住，之后每张表自动带出。</p>
        <input class="input" value={v} list="reg-staff" placeholder="例如：王敏" autoFocus onInput={inp(setV)}
          onKeyDown={(e) => { if (e.key === "Enter" && n) onSave(n); }} />
        {staff.length > 0 && n && !staff.includes(n) && <p class="tip">名单里没有“{n}”，确认没写错就行。</p>}
        <button class="btn primary block" type="button" disabled={!n} onClick={() => onSave(n)}>确定</button>
      </div>
    </div>
  );
}

function Home({ st, me, go }: { st: RegState; me: RegMe; go: (v: View) => void }) {
  const inCount = st.cars.filter((c) => !c.out).length;
  const low = st.supplies.filter((s) => s.low).map((s) => s.name);
  const entry = (no: string, v: View, t: string, s: string, warn?: boolean) => (
    <button class="entry" type="button" onClick={() => go(v)}>
      <span class="no">{no}</span><span class="tx"><b>{t}</b><span class={warn ? "warn" : ""}>{s}</span></span><span class="chev">›</span>
    </button>
  );
  const d = new Date(st.today + "T00:00:00");
  return (
    <>
      <h1 class="scan-h">今天要登记什么？<small>{d.getMonth() + 1} 月 {d.getDate()} 日 周{"日一二三四五六"[d.getDay()]} · 选一项，填完提交就行</small></h1>
      {me.trips.map((t: RegTrip) => (
        <Note key={t.id} kind={t.late ? "red" : "warn"}>你领用的 <b>{t.plate}</b> 还没归还（已 {hoursText(t.hours)}），用完记得登记归还。</Note>
      ))}
      {me.borrows.some((b) => b.due_date < st.today) && <Note kind="red">你有借阅的档案已超过预计归还日期，请尽快归还。</Note>}
      {entry("01", "car", "车辆领用 / 归还", `${inCount} 辆在库 · ${st.cars.length - inCount} 辆外出`)}
      {entry("02", "seal", "印章使用", st.companies.join(" / ") + " · 公章、项目章")}
      {entry("03", "sup", "物资领用", low.length ? `${low.join("、")} 库存不足` : "笔、笔记本等办公用品", low.length > 0)}
      {entry("04", "fuel", "车辆加油", "自动接上一笔的油卡余额")}
      {entry("05", "arc", "档案借阅 / 归还", me.borrows.length ? `你有 ${me.borrows.length} 份档案未归还` : `${st.years[0]} 年至今的档案`)}
      <p class="foot">只能在办公室 Wi-Fi 下打开。登错了请找综合管理部在看板里修改。</p>
    </>
  );
}

function Done({ r, back }: { r: Receipt; back: () => void }) {
  return (
    <div class="done">
      <div class="stamp">已登记</div>
      <h2>提交成功</h2>
      <p>{r.title}</p>
      <dl class="receipt">{r.rows.map(([k, v], i) => <div key={i}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {r.note && <Note kind="warn"><span style="white-space:pre-line">{r.note}</span></Note>}
      <button class="btn primary block big" type="button" onClick={back}>返回首页</button>
      <p class="after">登错了？找综合管理部在看板里修改。</p>
    </div>
  );
}

const EMPTY_ME: RegMe = { name: "", trips: [], borrows: [], car_block: "", archive_block: "" };

export function Scan() {
  const q = new URLSearchParams(location.search);
  const presetCar = q.get("car") || "";
  const [st, setSt] = useState<RegState | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [name, setName] = useState(ls.get("reg_name"));
  const [askName, setAskName] = useState(false);
  const [me, setMe] = useState<RegMe>(EMPTY_ME);
  const [view, setView] = useState<View>(presetCar ? "car" : "home");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [formKey, setFormKey] = useState(0);

  const loadMe = (n: string) => call<RegMe>("me?name=" + encodeURIComponent(n));
  const reload = async (n = name) => {
    try {
      const [s, m] = await Promise.all([call<RegState>("state"), n ? loadMe(n) : Promise.resolve(EMPTY_ME)]);
      setSt(s); setMe(m); setLoadErr("");
    } catch (e) { setLoadErr((e as Error).message); }
  };
  useEffect(() => { void reload(); if (!name) setAskName(true); }, []);
  // 从别的应用切回来（比如刚拍完照）：数据可能过时了，重取一次
  useEffect(() => {
    const h = () => { if (document.visibilityState === "visible" && !receipt) void reload(); };
    document.addEventListener("visibilitychange", h);
    return () => document.removeEventListener("visibilitychange", h);
  }, [name, receipt]);

  const go = (v: View) => {
    setView(v); setReceipt(null); setFormKey((k) => k + 1); window.scrollTo(0, 0);
    if (v === "home" && presetCar) history.replaceState(null, "", location.pathname);
  };
  const saveName = (n: string) => { ls.set("reg_name", n); setName(n); setAskName(false); void reload(n); setFormKey((k) => k + 1); };
  const done = (r: Receipt) => { setReceipt(r); window.scrollTo(0, 0); void reload(); };

  const home = view === "home" && !receipt;
  let body: ComponentChildren;
  if (loadErr && !st) body = <><Note kind="red">{loadErr}</Note><button class="btn block" type="button" onClick={() => void reload()}>重试</button></>;
  else if (!st) body = <p class="loading">读取中…</p>;
  else if (receipt) body = <Done r={receipt} back={() => go("home")} />;
  else {
    const p: FormProps = { st, me, name, done };
    body = view === "home" ? <Home st={st} me={me} go={go} />
      : view === "car" ? <CarForm key={formKey} {...p} preset={presetCar} />
      : view === "seal" ? <SealForm key={formKey} {...p} />
      : view === "sup" ? <SupplyForm key={formKey} {...p} />
      : view === "fuel" ? <FuelForm key={formKey} {...p} />
      : <ArcForm key={formKey} {...p} reloadMe={loadMe} />;
  }
  return (
    <div class="rg">
      <header class="scan-top">
        {home ? <span class="seal">登</span> : <button class="back" type="button" aria-label="返回" onClick={() => go("home")}>‹</button>}
        <div class="ttl">{TITLES[view]}</div>
        <button class="who" type="button" onClick={() => setAskName(true)}>{name || "填姓名"}</button>
      </header>
      <main class="scan-body">{body}</main>
      <datalist id="reg-staff">{(st?.staff || []).map((s) => <option key={s.name} value={s.name} />)}</datalist>
      {askName && st && <NameSheet value={name} staff={st.staff.map((s) => s.name)} onSave={saveName} onClose={name ? () => setAskName(false) : undefined} />}
    </div>
  );
}

