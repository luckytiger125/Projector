// 扫码登记页：首页五个入口 + 五张表 + 提交成功的回执。数据都从 /api/reg/public/* 取，不要登录。
// 姓名填一次存在这台手机上；网址带 ?car=车牌（车上贴的码）时直接打开这辆车的领用或归还。
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import type { RegBorrow, RegCar, RegMe, RegState, RegTrip } from "../lib/regtypes";
import { hoursText, money } from "../lib/regtypes";

type View = "home" | "car" | "seal" | "sup" | "fuel" | "arc";
type Receipt = { title: string; rows: Array<[string, string]>; note?: string };

const TITLES: Record<View, string> = {
  home: "办公室登记", car: "车辆领用 / 归还", seal: "印章使用登记", sup: "物资领用", fuel: "车辆加油登记", arc: "档案借阅 / 归还",
};
const FUEL_NEEDS = ["不需要", "需要加油", "需要充电"];

const ls = {
  get: (k: string) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 无痕模式 */ } },
};

async function call<T = any>(path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch("/api/reg/public/" + path, body === undefined ? {} : {
      method: "POST", headers: { "Content-Type": "application/json", "X-Reg": "1" }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error("连不上登记服务。请确认手机连的是办公室 Wi-Fi，再刷新试试。");
  }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof d.detail === "string" ? d.detail : "有内容没填好，请检查后再提交");
  return d as T;
}

const clean = (s: string) => s.replace(/\s+/g, "");
const hm = (now: string) => now.slice(11, 16);

// ---------- 小零件 ----------
function Field({ label, req, hint, children, right }: { label: string; req?: boolean; hint?: ComponentChildren; right?: string; children: ComponentChildren }) {
  return (
    <div class="f">
      <div class="lb">{label}{req && <i>*</i>}{right && <em>{right}</em>}</div>
      {children}
      {hint && <div class="hint">{hint}</div>}
    </div>
  );
}

function Seg<T extends string>({ value, options, onChange, small }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; small?: boolean }) {
  return (
    <div class={"seg" + (small ? " sm" : "")}>
      {options.map(([v, l]) => <button type="button" key={v} class={v === value ? "on" : ""} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

const inp = (set: (v: string) => void) => (e: Event) => set((e.target as HTMLInputElement).value);

function Text({ value, onInput, placeholder, list }: { value: string; onInput: (v: string) => void; placeholder?: string; list?: string }) {
  return <input class="input" value={value} placeholder={placeholder} list={list} onInput={inp(onInput)} />;
}

function Select({ value, onChange, options, placeholder }: { value: string; onChange: (v: string) => void; options: Array<[string, string]>; placeholder?: string }) {
  return (
    <select class="input" value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

function Unit({ u, children }: { u: string; children: ComponentChildren }) {
  return <div class="unit" data-u={u}>{children}</div>;
}

function Note({ kind, children }: { kind?: "red" | "warn"; children: ComponentChildren }) {
  return <div class={"note" + (kind ? " " + kind : "")}>{children}</div>;
}

function Submit({ disabled, busy, onClick, label = "提交登记" }: { disabled?: boolean; busy?: boolean; onClick: () => void; label?: string }) {
  return (
    <div class="submit"><div class="inner">
      <button class="btn primary" type="button" disabled={disabled || busy} onClick={onClick}>{busy ? "提交中…" : label}</button>
    </div></div>
  );
}

/** 表单的公共部分：提交中、出错提示 */
function useSubmit(onDone: (r: Receipt) => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async (fn: () => Promise<Receipt>) => {
    if (busy) return;
    setBusy(true); setErr("");
    try { onDone(await fn()); } catch (e) { setErr((e as Error).message); window.scrollTo({ top: document.body.scrollHeight }); }
    finally { setBusy(false); }
  };
  return { busy, err, run };
}

interface FormProps { st: RegState; me: RegMe; name: string; done: (r: Receipt) => void }

const deptOf = (st: RegState, name: string) => st.staff.find((s) => s.name === name)?.dept || ls.get("reg_dept") || "";
const deptOpts = (st: RegState): Array<[string, string]> => st.depts.map((d) => [d, d]);

// ---------- 车辆 ----------
function CarPick({ c, on, disabled, onClick }: { c: RegCar; on: boolean; disabled: boolean; onClick: () => void }) {
  const t = c.out;
  return (
    <button type="button" class={"pick" + (on ? " on" : "")} disabled={disabled} onClick={onClick}>
      <span class="pl">{c.plate}</span>
      <span class="mid">{t ? t.purpose : c.loc || "—"}</span>
      <span class="st">
        {t ? <><span class={"tag " + (t.late ? "red" : "ok")}>{t.late ? "超时未还" : "外出"}</span><br /><span class="sub">{t.driver} · {hoursText(t.hours)}</span></>
          : <span class="tag">在库</span>}
      </span>
      <span class="ty">{c.type} · 卡 {c.card || "—"}</span>
    </button>
  );
}

function CarForm({ st, me, name, done, preset }: FormProps & { preset: string }) {
  const presetCar = st.cars.find((c) => c.plate === preset);
  const [mode, setMode] = useState<"take" | "back">(presetCar?.out ? "back" : "take");
  const [plate, setPlate] = useState(presetCar ? presetCar.plate : "");
  const [date, setDate] = useState(st.today);
  const [time, setTime] = useState(hm(st.now));
  const [purpose, setPurpose] = useState("");
  const [driver, setDriver] = useState(name);
  const [loc, setLoc] = useState("");
  const [km, setKm] = useState("");
  const [fuel, setFuel] = useState("不需要");
  const { busy, err, run } = useSubmit(done);
  const take = mode === "take";
  const list = take ? st.cars : st.cars.filter((c) => c.out).sort((a, b) => Number(b.out!.driver === name) - Number(a.out!.driver === name));
  const sel = st.cars.find((c) => c.plate === plate);
  const switchMode = (m: "take" | "back") => { setMode(m); setPlate(""); };
  const block = take && clean(driver) === name ? me.car_block : "";

  const submit = () => run(async () => {
    if (take) {
      const r = await call("car/take", { plate, date, time, purpose, driver });
      return { title: "领用车", rows: [["车辆", `${plate}（${sel!.type}）`], ["领用时间", r.take_at], ["用车人", clean(driver)], ["最晚归还", r.due]],
        note: `超过 ${st.limits.car_hours} 小时不归还的，停止领用车 ${st.limits.car_ban_days} 天。用完记得扫码归还。` };
    }
    const r = await call("car/return", { trip_id: sel!.out!.id, date, time, loc, km, fuel, returner: driver });
    return { title: "归还车", rows: [["车辆", plate], ["归还时间", r.return_at], ["停放位置", loc], ["剩余里程", km], ["加油 / 充电", fuel]],
      note: r.ban_until ? `这次超时 ${r.late_hours} 小时归还，${r.driver} 在 ${r.ban_until} 前不能领车。` : undefined };
  });

  const ok = !!sel && (take ? !sel.out && purpose.trim() && clean(driver) && !block : !!sel.out && loc.trim() && km.trim() && clean(driver));
  return (
    <>
      <Seg value={mode} options={[["take", "领用车"], ["back", "归还车"]]} onChange={switchMode} />
      <Field label={take ? "选择车辆" : "选择要归还的车辆"} req right={sel ? "" : take ? "外出中的车不能领" : "你领用的排在前面"}>
        {list.length === 0 && <Note>{take ? "还没有车辆，请联系综合管理部。" : "现在没有外出的车。"}</Note>}
        <div class="picks">
          {(sel ? [sel] : list).map((c) => <CarPick key={c.plate} c={c} on={c.plate === plate} disabled={take && !!c.out} onClick={() => setPlate(c.plate)} />)}
        </div>
        {sel && <button class="swap" type="button" onClick={() => setPlate("")}><span>换一辆</span></button>}
      </Field>
      {sel && take && (
        <>
          {(sel.loc || sel.km) && (
            <div class="prev"><div class="k">上一位{sel.last_by ? `（${sel.last_by}）` : ""}归还时填写</div><dl>
              <dt>停放位置</dt><dd>{sel.loc || "—"}</dd><dt>剩余里程</dt><dd>{sel.km || "—"}</dd>
              <dt>加油 / 充电</dt><dd class={sel.fuel && sel.fuel !== "不需要" ? "warn" : ""}>{sel.fuel || "—"}</dd></dl></div>
          )}
          <div class="f-row">
            <Field label="日期" req><input class="input" type="date" value={date} max={st.today} onInput={inp(setDate)} /></Field>
            <Field label="起始时间" req><input class="input" type="time" value={time} onInput={inp(setTime)} /></Field>
          </div>
          <Field label="用车事由 / 目的地" req><Text value={purpose} onInput={setPurpose} placeholder="例如：城中村项目踏勘" /></Field>
          <Field label="用车人" req><Text value={driver} onInput={setDriver} list="reg-staff" /></Field>
          {block ? <Note kind="red"><b>暂时不能领车</b><br />{block}</Note>
            : <Note>超过 {st.limits.car_hours} 小时不归还的，停止领用车 {st.limits.car_ban_days} 天。</Note>}
        </>
      )}
      {sel && !take && sel.out && (
        <>
          <div class="prev"><div class="k">{sel.out.driver} 领用</div><dl>
            <dt>领用时间</dt><dd>{sel.out.take_at}（{hoursText(sel.out.hours)}前）</dd><dt>事由</dt><dd>{sel.out.purpose}</dd></dl></div>
          {sel.out.late && <Note kind="warn">已超过 {st.limits.car_hours} 小时，归还后 {sel.out.driver} {st.limits.car_ban_days} 天内不能领车。</Note>}
          <div class="f-row">
            <Field label="归还日期" req><input class="input" type="date" value={date} max={st.today} onInput={inp(setDate)} /></Field>
            <Field label="归还时间" req><input class="input" type="time" value={time} onInput={inp(setTime)} /></Field>
          </div>
          <Field label="车辆停放位置" req><Text value={loc} onInput={setLoc} placeholder="例如：公司地下车库 B2-17" /></Field>
          <Field label="剩余公里数 / 电量" req><Text value={km} onInput={setKm} placeholder="例如：320 km 或 电量 60%" /></Field>
          <Field label="是否需要加油 / 充电" req><Seg small value={fuel} options={FUEL_NEEDS.map((v) => [v, v] as [string, string])} onChange={setFuel} /></Field>
          <Field label="归还人" req><Text value={driver} onInput={setDriver} list="reg-staff" /></Field>
        </>
      )}
      {err && <Note kind="red">{err}</Note>}
      <Submit disabled={!ok} busy={busy} onClick={submit} />
    </>
  );
}

// ---------- 印章 ----------
function SealForm({ st, name, done }: FormProps) {
  const [company, setCompany] = useState(st.companies[0]);
  const [kind, setKind] = useState<"公章" | "项目章">("公章");
  const [seal, setSeal] = useState("");
  const [date, setDate] = useState(st.today);
  const [time, setTime] = useState(hm(st.now));
  const [applicant, setApplicant] = useState("");
  const [content, setContent] = useState("");
  const [copies, setCopies] = useState("");
  const [approver, setApprover] = useState("");
  const [dept, setDept] = useState(deptOf(st, name));
  const [handler, setHandler] = useState(name);
  const { busy, err, run } = useSubmit(done);
  const pub = kind === "公章";
  const seals = st.seals[company] || [];
  const submit = () => run(async () => {
    await call("seal", { company, kind, seal, use_date: date, use_time: pub ? "" : time, applicant: pub ? applicant : "",
      content, copies: Number(copies), approver, dept, handler });
    ls.set("reg_dept", dept);
    return { title: "印章使用登记", rows: [["公司", company], ["印章", pub ? "公司公章" : seal], ["用印日期", date], ["份数", copies], ["经办人", clean(handler)]] };
  });
  const ok = content.trim() && Number(copies) > 0 && approver.trim() && dept && handler.trim() && (pub ? applicant.trim() : seal);
  return (
    <>
      <Seg value={company} options={st.companies.map((c) => [c, c] as [string, string])} onChange={(v) => { setCompany(v); setSeal(""); }} />
      <Field label="印章类型" req><Seg small value={kind} options={[["公章", "公司公章"], ["项目章", "项目章"]]} onChange={setKind} /></Field>
      {!pub && (
        <Field label="项目章名称" req>
          {seals.length ? <Select value={seal} onChange={setSeal} placeholder="请选择" options={seals.map((s) => [s, s])} />
            : <Note kind="warn">{company}还没有登记项目章，请联系综合管理部先在看板里添加。</Note>}
        </Field>
      )}
      <div class="f-row">
        <Field label="用印日期" req><input class="input" type="date" value={date} max={st.today} onInput={inp(setDate)} /></Field>
        {pub ? <Field label="用印份数" req><Unit u="份"><input class="input" type="number" inputMode="numeric" min={1} value={copies} placeholder="0" onInput={inp(setCopies)} /></Unit></Field>
          : <Field label="用印时间" req><input class="input" type="time" value={time} onInput={inp(setTime)} /></Field>}
      </div>
      {pub && <p class="tip">用印日期填审批表上领导最终同意的日期。</p>}
      {pub && <Field label="申请人（审批表上）" req><Text value={applicant} onInput={setApplicant} list="reg-staff" placeholder="姓名" /></Field>}
      <Field label="用印内容" req><textarea class="input" value={content} placeholder="例如：XX 项目施工合同补充协议" onInput={inp(setContent)} /></Field>
      {!pub && <Field label="份数" req><Unit u="份"><input class="input" type="number" inputMode="numeric" min={1} value={copies} placeholder="0" onInput={inp(setCopies)} /></Unit></Field>}
      <div class="f-row">
        <Field label="批准人" req><Text value={approver} onInput={setApprover} placeholder="姓名" /></Field>
        <Field label="经办部门" req><Select value={dept} onChange={setDept} placeholder="请选择" options={deptOpts(st)} /></Field>
      </div>
      <Field label="经办人" req><Text value={handler} onInput={setHandler} list="reg-staff" /></Field>
      {err && <Note kind="red">{err}</Note>}
      <Submit disabled={!ok} busy={busy} onClick={submit} />
    </>
  );
}

// ---------- 物资 ----------
function SupplyForm({ st, name, done }: FormProps) {
  const [dept, setDept] = useState(deptOf(st, name));
  const [date, setDate] = useState(st.today);
  const [rows, setRows] = useState([{ item: "", qty: "" }]);
  const [person, setPerson] = useState(name);
  const { busy, err, run } = useSubmit(done);
  const stock = (n: string) => st.supplies.find((s) => s.name === n);
  // 同一种物资分两行填，也按合计判断够不够
  const totals = useMemo(() => {
    const m: Record<string, number> = {};
    for (const r of rows) if (r.item) m[r.item] = (m[r.item] || 0) + (Number(r.qty) || 0);
    return m;
  }, [rows]);
  const over = (n: string) => { const s = stock(n); return !!s && totals[n] > s.stock; };
  const set = (i: number, k: "item" | "qty", v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const filled = rows.filter((r) => r.item && Number(r.qty) > 0);
  const ok = dept && clean(person) && filled.length && !rows.some((r) => r.item && over(r.item)) &&
    !rows.some((r) => r.item && !(Number(r.qty) > 0));
  const submit = () => run(async () => {
    const r = await call("supply", { dept, date, person, items: filled.map((x) => ({ item: x.item, qty: Number(x.qty) })) });
    ls.set("reg_dept", dept);
    return { title: "物资领用", rows: [...filled.map((x) => [x.item, `${x.qty} 个 · 还剩 ${r.left[x.item]}`] as [string, string]), ["部门", dept], ["领用人", clean(person)]],
      note: r.low.length ? `${r.low.join("、")} 库存已不足 ${st.limits.low_stock}，综合管理部会在看板上看到提醒。` : undefined };
  });
  return (
    <>
      <div class="f-row">
        <Field label="所在部门" req><Select value={dept} onChange={setDept} placeholder="请选择" options={deptOpts(st)} /></Field>
        <Field label="领用日期" req><input class="input" type="date" value={date} max={st.today} onInput={inp(setDate)} /></Field>
      </div>
      <Field label="领用物资" req right="提交后自动从库存里扣掉"><span /></Field>
      {rows.map((r, i) => {
        const s = stock(r.item);
        return (
          <div class="item" key={i}>
            <div class="item-h"><span>第 {i + 1} 项</span>
              {rows.length > 1 && <button class="x" type="button" aria-label="删掉这项" onClick={() => setRows(rows.filter((_, j) => j !== i))}>×</button>}
            </div>
            <Select value={r.item} onChange={(v) => set(i, "item", v)} placeholder="选择物资"
              options={st.supplies.map((x) => [x.name, `${x.name}　剩 ${x.stock}${x.low ? " · 库存不足" : ""}`])} />
            <Unit u="个"><input class={"input" + (r.item && over(r.item) ? " bad" : "")} type="number" inputMode="numeric" min={1}
              value={r.qty} disabled={!s} placeholder={s ? `最多可领 ${s.stock}` : "数量"} onInput={inp((v) => set(i, "qty", v))} /></Unit>
            {s && over(r.item) ? <div class="hint bad">超过可领用数量（剩 {s.stock}），请改小一点。</div>
              : s && s.low ? <div class="hint bad">库存只剩 {s.stock}。</div> : null}
          </div>
        );
      })}
      <button class="addrow" type="button" onClick={() => setRows([...rows, { item: "", qty: "" }])}>＋ 再领一样</button>
      <Field label="领用人" req><Text value={person} onInput={setPerson} list="reg-staff" /></Field>
      {err && <Note kind="red">{err}</Note>}
      <Submit disabled={!ok} busy={busy} onClick={submit} />
    </>
  );
}

// ---------- 加油 ----------
function FuelForm({ st, name, done }: FormProps) {
  const [card, setCard] = useState("");
  const [date, setDate] = useState(st.today);
  const [station, setStation] = useState(ls.get("reg_station"));
  const [liters, setLiters] = useState("");
  const [amount, setAmount] = useState("");
  const [driver, setDriver] = useState(name);
  const { busy, err, run } = useSubmit(done);
  const c = st.cards.find((x) => x.card === card);
  const after = c ? Math.round((c.balance - (Number(amount) || 0)) * 100) / 100 : 0;
  const label = (x: typeof st.cards[number]) => {
    const car = st.cars.find((v) => v.plate === x.plate);
    return x.plate ? `${x.plate}${car ? " · " + car.type : ""} · 卡 ${x.card}` : `${x.label} · 卡 ${x.card}`;
  };
  const ok = c && station.trim() && Number(liters) > 0 && Number(amount) > 0 && clean(driver);
  const submit = () => run(async () => {
    const r = await call("fuel", { card, date, station, liters: Number(liters), amount: Number(amount), driver });
    ls.set("reg_station", station);
    return { title: "车辆加油", rows: [["油卡", label(c!)], ["加油", `${liters} 升 · ${money(Number(amount))} 元`], ["加油前", money(r.before) + " 元"], ["加油后", money(r.after) + " 元"], ["驾驶员", clean(driver)]],
      note: r.negative ? "卡里的余额不够这次加油，已记下来，请联系综合管理部核对余额。" : r.low ? `这张卡余额不足 ${st.limits.low_balance} 元，综合管理部会在看板上看到提醒。` : undefined };
  });
  return (
    <>
      <Field label="车牌 / 油卡" req hint="主卡和私车公用卡没有车牌，也列在这里。">
        <Select value={card} onChange={setCard} placeholder="请选择" options={st.cards.map((x) => [x.card, label(x)])} />
      </Field>
      <Field label="加油日期" req><input class="input" type="date" value={date} max={st.today} onInput={inp(setDate)} /></Field>
      <Field label="加油站地点" req><Text value={station} onInput={setStation} placeholder="例如：惠州中区" /></Field>
      <Field label="油卡加油前金额" right="自动接上一位的加油后余额">
        <Unit u="元"><input class="input" readOnly value={c ? money(c.balance) : "先选车牌 / 油卡"} /></Unit>
      </Field>
      <div class="f-row">
        <Field label="加油量" req><Unit u="升"><input class="input" type="number" inputMode="decimal" min={0} step="0.01" placeholder="0.00" value={liters} onInput={inp(setLiters)} /></Unit></Field>
        <Field label="加油金额" req><Unit u="元"><input class={"input" + (c && after < 0 ? " bad" : "")} type="number" inputMode="decimal" min={0} step="0.01" placeholder="0.00" value={amount} onInput={inp(setAmount)} /></Unit></Field>
      </div>
      {c && (
        <>
          <div class={"calc" + (after < 0 ? " neg" : "")}><span>油卡加油后余额</span><b>{money(after)}<small>元</small></b></div>
          {after < 0 ? <Note kind="red">加油金额超过了卡里的余额。请核对金额；确实如此也可以提交，综合管理部会核对。</Note>
            : after < st.limits.low_balance ? <Note kind="warn">这张卡余额将不足 {st.limits.low_balance} 元。</Note> : null}
        </>
      )}
      <Field label="驾驶员" req><Text value={driver} onInput={setDriver} list="reg-staff" /></Field>
      {err && <Note kind="red">{err}</Note>}
      <Submit disabled={!ok} busy={busy} onClick={submit} />
    </>
  );
}

// ---------- 档案 ----------
function addMonth(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  const last = new Date(ny, nm, 0).getDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}
function plusDays(d: string, n: number): string {
  const t = new Date(d + "T00:00:00");
  t.setDate(t.getDate() + n);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}

function ArcForm({ st, me, name, done, reloadMe }: FormProps & { reloadMe: (n: string) => Promise<RegMe> }) {
  const [mode, setMode] = useState<"borrow" | "back">(me.borrows.length ? "back" : "borrow");
  const [date, setDate] = useState(st.today);
  const [person, setPerson] = useState(name);
  const [dept, setDept] = useState(deptOf(st, name));
  const [year, setYear] = useState(String(st.years[st.years.length - 1]));
  const [title, setTitle] = useState("");
  const [reason, setReason] = useState("");
  const [due, setDue] = useState(plusDays(st.today, 14));
  const [owner, setOwner] = useState(name);
  const [borrows, setBorrows] = useState<RegBorrow[]>(me.borrows);
  const [picked, setPicked] = useState<number[]>([]);
  const { busy, err, run } = useSubmit(done);
  const max = addMonth(date);
  const borrow = mode === "borrow";
  const block = borrow && clean(person) === name ? me.archive_block : "";
  // 归还：按“谁借的”列出没还的档案（默认是自己，替别人还时改名字）
  useEffect(() => {
    if (borrow) return;
    const n = clean(owner);
    if (!n) { setBorrows([]); return; }
    const t = setTimeout(() => { void reloadMe(n).then((m) => { setBorrows(m.borrows); setPicked([]); }).catch(() => {}); }, 300);
    return () => clearTimeout(t);
  }, [owner, borrow]);

  const submit = () => run(async () => {
    if (borrow) {
      const r = await call("archive/borrow", { date, borrower: person, dept, year: Number(year), title, reason, due });
      ls.set("reg_dept", dept);
      return { title: "档案借阅", rows: [["题名 / 档号", title], ["档案年份", year + " 年"], ["借阅人", clean(person)], ["预计归还", r.due]],
        note: "超过预计归还时间的，一个月内不可再借阅文件。" };
    }
    const r = await call("archive/return", { ids: picked, date, returner: person, dept });
    return { title: "档案归还", rows: [...r.returned.map((x: { title: string }) => ["已归还", x.title] as [string, string]), ["归还人", clean(person)]],
      note: r.bans.length ? r.bans.map((b: { name: string; late_days: number; until: string }) => `逾期 ${b.late_days} 天归还，${b.name} 在 ${b.until} 前不能借阅档案。`).join("\n") : undefined };
  });
  const ok = borrow ? clean(person) && dept && title.trim() && reason.trim() && due && due <= max && due >= date && !block
    : picked.length && clean(person) && dept;
  return (
    <>
      <Seg value={mode} options={[["borrow", "借阅"], ["back", "归还"]]} onChange={setMode} />
      {borrow ? (
        <>
          {block && <Note kind="red"><b>暂时不能借阅</b><br />{block}</Note>}
          <div class="f-row">
            <Field label="借阅日期" req><input class="input" type="date" value={date} max={st.today} onInput={inp(setDate)} /></Field>
            <Field label="预计归还" req right="最长 1 个月"><input class={"input" + (due > max ? " bad" : "")} type="date" value={due} min={date} max={max} onInput={inp(setDue)} /></Field>
          </div>
          {due > max && <p class="tip bad">预计归还最晚 {max}。</p>}
          <div class="f-row">
            <Field label="借阅人" req><Text value={person} onInput={setPerson} list="reg-staff" /></Field>
            <Field label="借阅部门" req><Select value={dept} onChange={setDept} placeholder="请选择" options={deptOpts(st)} /></Field>
          </div>
          <Field label="档案年份" req><Select value={year} onChange={setYear} options={st.years.map((y) => [String(y), y + " 年"])} /></Field>
          <Field label="借阅题名 / 档号" req><Text value={title} onInput={setTitle} placeholder="例如：文创园项目 竣工验收资料 / WC-2024-YS-004" /></Field>
          <Field label="借阅事由" req><textarea class="input" value={reason} placeholder="例如：结算审计调阅" onInput={inp(setReason)} /></Field>
          {!block && <Note>超过预计归还时间的，一个月内不可再借阅文件。</Note>}
        </>
      ) : (
        <>
          <Field label="借阅人" req hint="替别人归还时，改成借阅人的名字。"><Text value={owner} onInput={setOwner} list="reg-staff" /></Field>
          <Field label="选择要归还的档案" req>
            {borrows.length === 0 && <Note>{clean(owner) ? `“${clean(owner)}”没有未归还的档案。` : "先填借阅人。"}</Note>}
            <div class="picks">
              {borrows.map((b) => {
                const on = picked.includes(b.id);
                return (
                  <button type="button" key={b.id} class={"pick chk" + (on ? " on" : "")} onClick={() => setPicked(on ? picked.filter((x) => x !== b.id) : [...picked, b.id])}>
                    <span class="box">✓</span><span class="tt">{b.title}</span>
                    <span class="ty">{b.year} 年 · 借于 {b.borrow_date} · 应还 <b class={b.due_date < st.today ? "late" : ""}>{b.due_date}</b></span>
                  </button>
                );
              })}
            </div>
          </Field>
          <div class="f-row">
            <Field label="归还日期" req><input class="input" type="date" value={date} max={st.today} onInput={inp(setDate)} /></Field>
            <Field label="归还部门" req><Select value={dept} onChange={setDept} placeholder="请选择" options={deptOpts(st)} /></Field>
          </div>
          <Field label="归还人" req><Text value={person} onInput={setPerson} list="reg-staff" /></Field>
        </>
      )}
      {err && <Note kind="red">{err}</Note>}
      <Submit disabled={!ok} busy={busy} onClick={submit} />
    </>
  );
}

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
