// 登记看板的公共零件、总览和车辆页签；物资、油卡在 Stock.tsx，档案、印章在 Records.tsx。数据都在 stores/reg.ts 的 dash 里。
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { RegDash, RegTrip } from "../../lib/regtypes";
import { hoursText, money } from "../../lib/regtypes";
import { navigate } from "../../router";
import { act } from "../../stores/reg";
import { confirmBox } from "../../stores/ui";

// ---------- 小零件 ----------
export function Sec({ n, t, c, tools }: { n: string; t: string; c?: ComponentChildren; tools?: ComponentChildren }) {
  return (
    <div class="rg-sec">
      <span class="n">{n}</span><span class="t">{t}</span>
      {c !== undefined && <span class="c">{c}</span>}
      {tools && <span class="tools">{tools}</span>}
    </div>
  );
}

export function Stat({ k, v, u, d, red }: { k: string; v: ComponentChildren; u?: string; d?: ComponentChildren; red?: boolean }) {
  return (
    <div class={"rg-stat" + (red ? " red" : "")}>
      <div class="k">{k}</div>
      <div class="v">{v}{u && <small>{u}</small>}</div>
      <div class="d">{d ?? " "}</div>
    </div>
  );
}

export function Empty({ children }: { children: ComponentChildren }) {
  return <div class="rg-empty">{children}</div>;
}

export function VoidBtn({ table, id, what }: { table: string; id: number; what: string }) {
  const go = async () => {
    if (!(await confirmBox({ title: "作废记录", message: `作废这条记录？\n${what}\n\n作废后不再计入统计（不删除，导出台账时“作废”一栏会写“是”）。`, ok: "作废", danger: true }))) return;
    await act("/api/reg/void", { table, id }, "已作废");
  };
  return <button class="btn sm ghost rg-void" type="button" onClick={() => void go()}>作废</button>;
}

export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
export const live = <T extends { voided: number }>(xs: T[]) => xs.filter((x) => !x.voided);
export const md = (s: string) => s.slice(5);

// ---------- 总览 ----------
interface Todo { tag: string; t: string; k: string; warn?: boolean; go: () => void }

export function todos(d: RegDash): Todo[] {
  const out: Todo[] = [];
  for (const c of d.cars) if (c.out?.late) out.push({ tag: "车辆", t: `${c.plate} 超过 ${d.limits.car_hours} 小时未归还`, k: `${c.out.driver} · 已领用 ${hoursText(c.out.hours)} · ${c.out.purpose}`, go: () => navigate("/reg/car") });
  for (const a of d.archives) if (a.late_days) out.push({ tag: "档案", t: `《${a.title}》逾期 ${a.late_days} 天`, k: `${a.borrower}（${a.dept}）· 应还 ${a.due_date}`, go: () => navigate("/reg/arc") });
  for (const s of d.supplies) if (s.low) out.push({ tag: "物资", t: `${s.name} 只剩 ${s.stock}`, k: `库存低于 ${d.limits.low_stock}，补货后在“物资”里登记补货`, go: () => navigate("/reg/sup") });
  for (const c of d.cards) if (c.balance < 0) out.push({ tag: "油卡", t: `油卡 ${c.card} 余额为负：${money(c.balance)} 元`, k: `${c.label}${c.plate ? " · " + c.plate : ""} · 请核对，必要时做余额调整`, go: () => navigate("/reg/fuel") });
    else if (c.low) out.push({ tag: "油卡", t: `油卡 ${c.card} 余额 ${money(c.balance)} 元`, k: `${c.label}${c.plate ? " · " + c.plate : ""} · 低于 ${d.limits.low_balance} 元`, warn: true, go: () => navigate("/reg/fuel") });
  const gaps = d.fuel_logs.filter((f) => f.gap && !f.voided);
  if (gaps.length) out.push({ tag: "油卡", t: `${gaps.length} 笔加油的“前余额”和上一笔对不上`, k: "可能是 Excel 导入时改过余额，请在“油卡”里核对", warn: true, go: () => navigate("/reg/fuel") });
  return out;
}

interface FeedItem { ts: number; tm: string; k: string; s: string }

function feed(d: RegDash): FeedItem[] {
  const items: FeedItem[] = [];
  const at = (ts?: number) => (ts ? new Date(ts * 1000) : null);
  const label = (t: Date | null, fallback: string) => (t ? `${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")} ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}` : fallback);
  const tsOf = (s: string) => Date.parse(s.replace(" ", "T")) / 1000 || 0;
  for (const t of live(d.trips)) {
    items.push({ ts: tsOf(t.take_at), tm: md(t.take_at), k: "领车", s: `${t.driver} · ${t.plate} · ${t.purpose}` });
    if (t.return_at) items.push({ ts: tsOf(t.return_at), tm: md(t.return_at), k: "还车", s: `${t.returner} · ${t.plate} · 停 ${t.park_loc}` });
  }
  for (const x of live(d.seal_logs)) items.push({ ts: x.created || 0, tm: label(at(x.created), x.use_date), k: "印章", s: `${x.handler} · ${x.company} ${x.kind === "公章" ? "公司公章" : x.seal} ${x.copies} 份` });
  for (const x of live(d.supply_logs)) items.push({ ts: x.created || 0, tm: label(at(x.created), x.date), k: "物资", s: `${x.person}${x.dept ? "（" + x.dept + "）" : ""} · ${x.kind} ${x.item} × ${x.qty}` });
  for (const x of live(d.fuel_logs)) items.push({ ts: x.created || 0, tm: label(at(x.created), x.date), k: x.kind === "加油" ? "加油" : "油卡", s: `${x.person} · 卡 ${x.card} ${x.kind} ${money(x.amount)} 元，余 ${money(x.after)}` });
  for (const x of live(d.archives)) items.push({ ts: x.created || 0, tm: label(at(x.created), x.borrow_date), k: x.return_date ? "还档案" : "借档案", s: `${x.return_date ? x.returner : x.borrower} · 《${x.title}》` });
  return items.sort((a, b) => b.ts - a.ts).slice(0, 30);
}

export function HomeBoard({ d }: { d: RegDash }) {
  const list = todos(d);
  const out = d.cars.filter((c) => c.out);
  const seals = live(d.seal_logs);
  const took = live(d.supply_logs).filter((x) => x.kind === "领用");
  const fuel = live(d.fuel_logs).filter((x) => x.kind === "加油");
  const borrowed = d.archives.filter((a) => !a.voided && !a.return_date);
  const unban = async (id: number, who: string) => {
    if (await confirmBox({ title: "解除禁用", message: `解除 ${who} 的禁用？解除后马上就能扫码登记。`, ok: "解除" })) await act("/api/reg/unban", { id }, "已解除");
  };
  const f = feed(d);
  return (
    <>
      <div class="rg-head"><h1>{list.length ? `有 ${list.length} 件事要处理` : "一切正常"}</h1>
        <p>超时、逾期、库存不足和油卡余额低的都列在这里，处理完自动消失。统计按上面选的日期范围算。</p></div>
      <div class="rg-stats">
        <Stat k="车辆在库" v={d.cars.length - out.length} u={`/ ${d.cars.length} 辆`} d={`外出 ${out.length} · 超时 ${out.filter((c) => c.out!.late).length}`} />
        <Stat k="用印" v={seals.length} u="次" d={d.companies.map((co) => `${co.slice(0, 2)} ${seals.filter((s) => s.company === co).length}`).join(" · ")} />
        <Stat k="物资领用" v={sum(took.map((x) => x.qty))} u="件" d={`${d.supplies.filter((s) => s.low).length} 种库存不足`} />
        <Stat k="加油" v={money(sum(fuel.map((x) => x.amount)))} u="元" d={`油卡总余额 ${money(sum(d.cards.map((c) => c.balance)))}`} />
        <Stat k="档案在借" v={borrowed.length} u="份" d={`逾期 ${borrowed.filter((a) => a.late_days).length}`} red={borrowed.some((a) => a.late_days > 0)} />
      </div>
      <div class="rg-grid2">
        <section>
          <Sec n="01" t="待处理" c={list.length} />
          {list.length === 0 ? <Empty>没有要处理的事。</Empty> : (
            <div class="rg-todos">
              {list.map((t, i) => (
                <button key={i} type="button" class={"rg-todo" + (t.warn ? " w" : "")} onClick={t.go}>
                  <span class={"tag " + (t.warn ? "warn" : "red")}>{t.tag}</span><span class="tt">{t.t}</span><span class="kd">{t.k}</span>
                </button>
              ))}
            </div>
          )}
          <div class="rg-gap" />
          <Sec n="03" t="禁用名单" c={d.bans.length} />
          {d.bans.length === 0 ? <Empty>没有人被禁用。</Empty> : (
            <table class="rg-tbl">
              <thead><tr><th>姓名</th><th>类型</th><th>原因</th><th>解禁</th><th /></tr></thead>
              <tbody>{d.bans.map((b, i) => (
                <tr key={i} class={b.live ? "hot" : ""}><td>{b.name}</td><td><span class="tag">{b.kind}</span></td><td class="mut">{b.reason}</td>
                  <td class="num">{b.until}</td>
                  <td class="num">{b.id ? <button class="btn sm ghost" type="button" onClick={() => void unban(b.id, b.name)}>解除</button> : <span class="mut">归还后才算</span>}</td></tr>
              ))}</tbody>
            </table>
          )}
        </section>
        <section>
          <Sec n="02" t="最近登记" c={f.length} />
          {f.length === 0 ? <Empty>这段时间还没有人登记。</Empty> : (
            <div class="rg-feed">{f.map((x, i) => <div key={i}><span class="tm">{x.tm}</span><span class="k">{x.k}</span><span>{x.s}</span></div>)}</div>
          )}
        </section>
      </div>
    </>
  );
}

// ---------- 车辆 ----------
export function CarBoard({ d }: { d: RegDash }) {
  const out = d.cars.filter((c) => c.out);
  const late = out.filter((c) => c.out!.late);
  const [q, setQ] = useState("");
  const trips = d.trips.filter((t) => !q || t.plate.includes(q) || t.driver.includes(q) || t.returner.includes(q));
  const voidable = new Set(d.voidable.trip);
  const what = (t: RegTrip) => `${t.plate} · ${t.driver} · 领用 ${t.take_at}${t.return_at ? `，归还 ${t.return_at}（车的位置和里程会退回归还前）` : ""}`;
  return (
    <>
      <div class="rg-head"><h1>{d.cars.length - out.length} 辆在库，{out.length} 辆外出{late.length ? `，${late.length} 辆超时` : ""}</h1>
        <p>卡片上是最近一次归还时填的停放位置和里程；超过 {d.limits.car_hours} 小时没还的标红，领用人归还后 {d.limits.car_ban_days} 天内不能领车。</p></div>
      {d.cars.length === 0 ? <Empty>还没有车辆。在“基础数据”里导出台账，在“车辆”表里添加后导入。</Empty> : (
        <div class="rg-cars">
          {d.cars.map((c) => {
            const t = c.out;
            return (
              <div key={c.plate} class={"rg-car" + (t ? (t.late ? " late" : " out") : "")}>
                <div class="hd"><span class="pl">{c.plate}</span>{t ? <span class={"tag " + (t.late ? "red" : "ok")}>{t.late ? "超时未还" : "外出"}</span> : <span class="tag">在库</span>}</div>
                <div class="ty">{c.type}{c.label ? " · " + c.label : ""}{c.card ? " · 卡 " + c.card : ""}</div>
                {t ? <div class="big">{t.driver} 在用<small>{hoursText(t.hours)} · {t.purpose}</small></div>
                  : <div class="big">{c.loc || "—"}<small>{c.last_by ? "上次归还：" + c.last_by : "还没有归还记录"}</small></div>}
                <dl><dt>剩余里程</dt><dd>{c.km || "—"}</dd><dt>加油 / 充电</dt><dd class={c.fuel && c.fuel !== "不需要" ? "warn" : ""}>{c.fuel || "—"}</dd>
                  <dt>油卡余额</dt><dd>{c.balance == null ? "—" : money(c.balance)}</dd></dl>
              </div>
            );
          })}
        </div>
      )}
      <div class="rg-gap" />
      <Sec n="01" t="领还记录" c={`${trips.length} 条`} tools={<input class="input rg-q" placeholder="搜车牌或姓名" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />} />
      {trips.length === 0 ? <Empty>这段时间没有领还记录。</Empty> : (
        <div class="rg-scroll"><table class="rg-tbl">
          <thead><tr><th>车牌</th><th>用车人</th><th>领用</th><th>事由</th><th>归还</th><th>归还人</th><th>停放位置</th><th>里程 / 加油</th><th>用时</th><th /></tr></thead>
          <tbody>{trips.map((t) => (
            <tr key={t.id} class={(t.voided ? "void " : "") + (t.late ? "hot" : "")}>
              <td class="pl">{t.plate}</td><td>{t.driver}</td><td class="num">{md(t.take_at)}</td><td class="mut">{t.purpose}</td>
              <td class="num">{t.return_at ? md(t.return_at) : <span class="tag ok">外出中</span>}</td><td>{t.returner}</td>
              <td class="mut">{t.park_loc}</td><td class="mut">{[t.km, t.fuel !== "不需要" ? t.fuel : ""].filter(Boolean).join(" · ")}</td>
              <td class="num">{t.voided ? <span class="tag">已作废</span> : t.late ? <span class="tag red">{hoursText(t.hours)}</span> : hoursText(t.hours)}</td>
              <td class="num">{!t.voided && voidable.has(t.id) && <VoidBtn table="trip" id={t.id} what={what(t)} />}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  );
}
