// 登记看板的六个页签：总览、车辆、物资、油卡、档案、印章。数据都在 stores/reg.ts 的 dash 里。
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { RegDash, RegFuelLog, RegTrip } from "../../lib/regtypes";
import { hoursText, money } from "../../lib/regtypes";
import { navigate } from "../../router";
import { act } from "../../stores/reg";
import { confirmBox, openDialog, closeDialog, promptBox, toast } from "../../stores/ui";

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

function VoidBtn({ table, id, what }: { table: string; id: number; what: string }) {
  const go = async () => {
    if (!(await confirmBox({ title: "作废记录", message: `作废这条记录？\n${what}\n\n作废后不再计入统计（不删除，导出台账时“作废”一栏会写“是”）。`, ok: "作废", danger: true }))) return;
    await act("/api/reg/void", { table, id }, "已作废");
  };
  return <button class="btn sm ghost rg-void" type="button" onClick={() => void go()}>作废</button>;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const live = <T extends { voided: number }>(xs: T[]) => xs.filter((x) => !x.voided);
const md = (s: string) => s.slice(5);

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

// ---------- 物资 ----------
async function askRestock(name?: string): Promise<void> {
  const item = name ?? (await promptBox({ title: "新增物资", message: "物资名称（新增后再填补货数量）", placeholder: "例如：订书机", ok: "下一步" }));
  if (!item || !item.trim()) return;
  const n = await promptBox({ title: `补货 · ${item}`, message: "这次补了多少个？会加到可领用数量上。", placeholder: "例如：20", ok: "登记补货" });
  if (n == null) return;
  const qty = parseInt(n, 10);
  if (!(qty > 0)) { toast("数量要是大于 0 的整数", "err"); return; }
  await act("/api/reg/restock", { item: item.trim(), qty, create: name === undefined }, `${item.trim()} 已加 ${qty}`);
}

async function askCount(name: string, stock: number): Promise<void> {
  const n = await promptBox({ title: `盘点 · ${name}`, message: `系统里是 ${stock} 个。实际数出来是多少？`, value: String(stock), ok: "下一步" });
  if (n == null) return;
  const real = parseInt(n, 10);
  if (!(real >= 0) || real === stock) { if (real !== stock) toast("要填 0 或以上的整数", "err"); return; }
  const why = await promptBox({ title: "调整原因", message: `${name}：${stock} → ${real}。写一下原因，会留在记录里。`, placeholder: "例如：盘点少了 2 个", ok: "调整库存" });
  if (!why || !why.trim()) return;
  await act("/api/reg/restock", { item: name, qty: real - stock, kind: "调整", note: why.trim() }, "库存已调整");
}

export function SupplyBoard({ d }: { d: RegDash }) {
  const low = d.supplies.filter((s) => s.low);
  const logs = d.supply_logs;
  const took = live(logs).filter((x) => x.kind === "领用");
  const byDept: Record<string, number> = {};
  for (const x of took) byDept[x.dept || "（未填）"] = (byDept[x.dept || "（未填）"] || 0) + x.qty;
  const depts = Object.entries(byDept).sort((a, b) => b[1] - a[1]);
  const maxDept = Math.max(1, ...depts.map((x) => x[1]));
  const usedOf = (n: string) => sum(took.filter((x) => x.item === n).map((x) => x.qty));
  return (
    <>
      <div class="rg-head"><h1>{low.length ? `${low.map((s) => s.name).join("、")}库存不足` : "库存充足"}</h1>
        <p>可领数量随每次登记自动减少，低于 {d.limits.low_stock} 的标红。补货后点“补货”加库存；数量对不上用“盘点”。</p></div>
      <div class="rg-grid2">
        <section>
          <Sec n="01" t="库存" c={`${d.supplies.length} 种`} tools={<button class="btn sm ghost" type="button" onClick={() => void askRestock()}>＋ 新增物资</button>} />
          {d.supplies.length === 0 ? <Empty>还没有物资。点“新增物资”。</Empty> : (
            <table class="rg-tbl">
              <thead><tr><th>物资</th><th class="num">可领用</th><th class="num">本期领用</th><th>有效期</th><th /></tr></thead>
              <tbody>{d.supplies.map((s) => (
                <tr key={s.id} class={s.low ? "hot" : ""}>
                  <td>{s.name}{s.low && <> <span class="tag red">不足 {d.limits.low_stock}</span></>}</td>
                  <td class="num big">{s.stock}</td><td class="num">{usedOf(s.name)}</td><td class="mut">{s.expiry || "—"}</td>
                  <td class="num"><button class="btn sm" type="button" onClick={() => void askRestock(s.name)}>补货</button>{" "}
                    <button class="btn sm ghost" type="button" onClick={() => void askCount(s.name, s.stock)}>盘点</button></td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
        <section>
          <Sec n="02" t="各部门领用" c="件" />
          {depts.length === 0 ? <Empty>这段时间没有领用。</Empty> : (
            <div class="rg-bars">{depts.map(([k, n]) => <div key={k} class="rg-bar"><span>{k}</span><i><b style={{ width: `${(n / maxDept) * 100}%` }} /></i><span class="n">{n}</span></div>)}</div>
          )}
        </section>
      </div>
      <div class="rg-gap" />
      <Sec n="03" t="领用和补货记录" c={`${logs.length} 条`} />
      {logs.length === 0 ? <Empty>这段时间没有记录。</Empty> : (
        <div class="rg-scroll"><table class="rg-tbl">
          <thead><tr><th>日期</th><th>类型</th><th>部门</th><th>物资</th><th class="num">数量</th><th>领用人 / 经办人</th><th>备注</th><th /></tr></thead>
          <tbody>{logs.map((x) => (
            <tr key={x.id} class={x.voided ? "void" : ""}>
              <td class="num">{md(x.date)}</td><td>{x.kind === "领用" ? x.kind : <span class="tag ok">{x.kind}</span>}</td><td>{x.dept}</td><td>{x.item}</td>
              <td class="num">{x.kind === "领用" ? x.qty : (x.qty > 0 ? "+" : "") + x.qty}</td><td>{x.person}</td><td class="mut">{x.note}</td>
              <td class="num">{x.voided ? <span class="tag">已作废</span> : <VoidBtn table="supply" id={x.id} what={`${x.date} ${x.person} ${x.kind} ${x.item} × ${x.qty}（库存会${x.kind === "领用" ? "加回" : "扣回"}）`} />}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  );
}

// ---------- 油卡 ----------
function TopupBody({ d, vals }: { d: RegDash; vals: Record<string, string> }) {
  const [, force] = useState(0);
  const total = sum(Object.values(vals).map((v) => Number(v) || 0));
  return (
    <div class="rg-topup">
      <p class="mut">把这次充值的金额分到各张卡上（不分的留空）。每张卡会记一笔“充值”。</p>
      <div class="rows">
        {d.cards.map((c) => (
          <label key={c.card}><span class="cd">{c.card}</span><span class="lb">{c.label}{c.plate ? " · " + c.plate : ""}</span>
            <span class="bal">余 {money(c.balance)}</span>
            <input class="input" type="number" min={0} step="0.01" placeholder="0.00" value={vals[c.card] || ""}
              onInput={(e) => { vals[c.card] = (e.target as HTMLInputElement).value; force((n) => n + 1); }} /></label>
        ))}
      </div>
      <div class="sum">合计 <b>{money(total)}</b> 元</div>
      <input class="input" placeholder="备注（可不填），例如：12 月充值" onInput={(e) => { vals.__note = (e.target as HTMLInputElement).value; }} />
    </div>
  );
}

function openTopup(d: RegDash): void {
  const vals: Record<string, string> = {};
  openDialog("分配充值", <TopupBody d={d} vals={vals} />, [
    { label: "取消" },
    { label: "分配", primary: true, onClick: async () => {
      const allocs = d.cards.map((c) => ({ card: c.card, amount: Number(vals[c.card]) || 0 })).filter((a) => a.amount > 0);
      if (!allocs.length) { toast("请至少给一张卡填金额", "err"); return false; }
      const r = await act("/api/reg/topup", { allocs, note: vals.__note || "" }, `已分配 ${money(sum(allocs.map((a) => a.amount)))} 元`);
      if (r) closeDialog();
      return false;
    } },
  ], true);
}

async function askAdjust(card: string, bal: number): Promise<void> {
  const n = await promptBox({ title: `调整余额 · 卡 ${card}`, message: `系统里是 ${money(bal)} 元。实际余额是多少？（系统外充值没录、对账有差额时用）`, value: String(bal), ok: "下一步" });
  if (n == null) return;
  const v = Number(n.replace(/,/g, ""));
  if (!Number.isFinite(v)) { toast("要填数字", "err"); return; }
  const why = await promptBox({ title: "调整原因", message: `卡 ${card}：${money(bal)} → ${money(v)}。写一下原因，会留在记录里。`, placeholder: "例如：中石化对账单余额", ok: "调整" });
  if (!why || !why.trim()) return;
  await act("/api/reg/adjust-balance", { card, balance: v, note: why.trim() }, "余额已调整");
}

export function FuelBoard({ d }: { d: RegDash }) {
  const total = sum(d.cards.map((c) => c.balance));
  const fuel = live(d.fuel_logs).filter((x) => x.kind === "加油");
  const lowCards = d.cards.filter((c) => c.low);
  const [card, setCard] = useState("");
  const logs = d.fuel_logs.filter((x) => !card || x.card === card);
  const voidable = new Set(d.voidable.fuel);
  const monthOf = (c: string) => sum(fuel.filter((x) => x.card === c).map((x) => x.amount));
  const what = (x: RegFuelLog) => `${x.date} 卡 ${x.card} ${x.kind} ${money(x.amount)} 元（余额退回 ${money(x.before)}）`;
  return (
    <>
      <div class="rg-head"><h1>油卡总余额 {money(total)} 元</h1>
        <p>每次加油登记自动从对应卡里扣；充值后点“分配充值”，把金额分到各张卡上。</p></div>
      <div class="rg-stats four">
        <Stat k="总余额" v={money(total)} u="元" d={`${d.cards.length} 张卡`} />
        <Stat k="加油" v={money(sum(fuel.map((x) => x.amount)))} u="元" d={`${fuel.length} 次 · ${sum(fuel.map((x) => x.liters)).toFixed(1)} 升`} />
        <Stat k={`余额不足 ${d.limits.low_balance}`} v={lowCards.length} u="张" d={lowCards.map((c) => c.card).join("、") || "—"} red={lowCards.length > 0} />
        <Stat k="充值" v={money(sum(live(d.fuel_logs).filter((x) => x.kind === "充值").map((x) => x.amount)))} u="元" d="日期范围内" />
      </div>
      <div class="rg-grid2">
        <section>
          <Sec n="01" t="各卡余额" tools={<button class="btn sm primary" type="button" onClick={() => openTopup(d)}>＋ 分配充值</button>} />
          <table class="rg-tbl">
            <thead><tr><th>卡号</th><th>用途</th><th>车牌</th><th class="num">加油</th><th class="num">余额</th><th /></tr></thead>
            <tbody>{d.cards.map((c) => (
              <tr key={c.card} class={c.low ? "hot" : ""}><td class="num l">{c.card}</td><td>{c.label}</td><td class="pl">{c.plate || "—"}</td>
                <td class="num">{money(monthOf(c.card))}</td><td class="num big">{money(c.balance)}</td>
                <td class="num"><button class="btn sm ghost" type="button" onClick={() => void askAdjust(c.card, c.balance)}>调整</button></td></tr>
            ))}</tbody>
          </table>
        </section>
        <section>
          <Sec n="02" t="加油和充值明细" c={`${logs.length} 条`} tools={
            <select class="input rg-q" value={card} onChange={(e) => setCard((e.target as HTMLSelectElement).value)}>
              <option value="">全部卡</option>{d.cards.map((c) => <option key={c.card} value={c.card}>{c.card}</option>)}
            </select>} />
          {logs.length === 0 ? <Empty>这段时间没有记录。</Empty> : (
            <div class="rg-scroll"><table class="rg-tbl">
              <thead><tr><th>日期</th><th>卡</th><th>类型 / 地点</th><th class="num">升</th><th class="num">前</th><th class="num">金额</th><th class="num">后</th><th>经办</th><th /></tr></thead>
              <tbody>{logs.map((x) => (
                <tr key={x.id} class={(x.voided ? "void " : "") + (x.after < 0 || x.gap ? "hot" : "")}>
                  <td class="num l">{md(x.date)}</td><td class="num l">{x.card}</td>
                  <td>{x.kind === "加油" ? x.station : <span class="tag ok">{x.kind}</span>}{x.note && <span class="mut"> {x.note}</span>}</td>
                  <td class="num">{x.kind === "加油" ? x.liters : ""}</td>
                  <td class="num">{money(x.before)}{x.gap && <div><span class="tag red">和上一笔对不上</span></div>}</td>
                  <td class="num">{x.kind === "加油" ? "−" : x.amount >= 0 ? "+" : ""}{money(Math.abs(x.amount))}</td>
                  <td class="num">{money(x.after)}</td><td>{x.person}</td>
                  <td class="num">{x.voided ? <span class="tag">已作废</span> : voidable.has(x.id) && <VoidBtn table="fuel" id={x.id} what={what(x)} />}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
          <p class="rg-note">“前”应等于这张卡上一笔的“后”，对不上的标红。只能从每张卡最近的一笔开始作废。</p>
        </section>
      </div>
    </>
  );
}

// ---------- 档案 ----------
export function ArchiveBoard({ d }: { d: RegDash }) {
  const out = d.archives.filter((a) => !a.voided && !a.return_date).sort((a, b) => b.late_days - a.late_days || a.due_date.localeCompare(b.due_date));
  const late = out.filter((a) => a.late_days);
  const done = d.archives.filter((a) => a.return_date || a.voided);
  const byYear: Record<number, number> = {};
  for (const a of live(d.archives)) byYear[a.year] = (byYear[a.year] || 0) + 1;
  const maxY = Math.max(1, ...Object.values(byYear));
  const bans = d.bans.filter((b) => b.kind === "档案");
  return (
    <>
      <div class="rg-head"><h1>{out.length} 份在借{late.length ? `，${late.length} 份逾期` : ""}</h1>
        <p>借阅最长 1 个月；逾期的标红，归还后借阅人 1 个月内不能再借。</p></div>
      <div class="rg-grid2">
        <section>
          <Sec n="01" t="在借档案" c={out.length} />
          {out.length === 0 ? <Empty>没有在借的档案。</Empty> : (
            <table class="rg-tbl">
              <thead><tr><th>借阅人</th><th className="num">年份</th><th>题名 / 档号</th><th class="num">借出</th><th class="num">应还</th><th /></tr></thead>
              <tbody>{out.map((a) => (
                <tr key={a.id} class={a.late_days ? "hot" : ""}>
                  <td>{a.borrower}<div class="mut sm">{a.dept}</div></td><td class="num">{a.year}</td>
                  <td>{a.title}<div class="mut sm">{a.reason}</div></td><td class="num">{md(a.borrow_date)}</td>
                  <td class="num">{md(a.due_date)}{a.late_days > 0 && <div><span class="tag red">逾期 {a.late_days} 天</span></div>}</td>
                  <td class="num"><VoidBtn table="archive" id={a.id} what={`${a.borrower}《${a.title}》${a.borrow_date}`} /></td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </section>
        <section>
          <Sec n="02" t="按档案年份借阅次数" />
          {Object.keys(byYear).length === 0 ? <Empty>这段时间没有借阅。</Empty> : (
            <div class="rg-bars">{d.years.map((y) => <div key={y} class="rg-bar"><span>{y} 年</span><i><b style={{ width: `${((byYear[y] || 0) / maxY) * 100}%` }} /></i><span class="n">{byYear[y] || 0}</span></div>)}</div>
          )}
          <div class="rg-gap" />
          <Sec n="03" t="禁借名单" c={bans.length} />
          {bans.length === 0 ? <Empty>没有人被禁借。</Empty> : (
            <table class="rg-tbl"><tbody>{bans.map((b, i) => (
              <tr key={i} class={b.live ? "hot" : ""}><td>{b.name}</td><td class="mut">{b.reason}</td><td class="num">{b.until}</td>
                <td class="num">{b.id ? <button class="btn sm ghost" type="button" onClick={() => void act("/api/reg/unban", { id: b.id }, "已解除")}>解除</button> : null}</td></tr>
            ))}</tbody></table>
          )}
        </section>
      </div>
      <div class="rg-gap" />
      <Sec n="04" t="已归还" c={`${done.length} 条`} />
      {done.length === 0 ? <Empty>这段时间没有归还记录。</Empty> : (
        <div class="rg-scroll"><table class="rg-tbl">
          <thead><tr><th>借阅人</th><th>题名 / 档号</th><th class="num">年份</th><th class="num">借出</th><th class="num">应还</th><th class="num">归还</th><th>归还人</th><th /></tr></thead>
          <tbody>{done.map((a) => (
            <tr key={a.id} class={a.voided ? "void" : ""}>
              <td>{a.borrower}</td><td>{a.title}</td><td class="num">{a.year}</td><td class="num">{md(a.borrow_date)}</td><td class="num">{md(a.due_date)}</td>
              <td class="num">{a.return_date ? md(a.return_date) : "—"}{a.return_date > a.due_date && <> <span class="tag red">逾期</span></>}</td><td>{a.returner}</td>
              <td class="num">{a.voided ? <span class="tag">已作废</span> : <VoidBtn table="archive" id={a.id} what={`${a.borrower}《${a.title}》`} />}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  );
}

// ---------- 印章 ----------
export function SealBoard({ d }: { d: RegDash }) {
  const [co, setCo] = useState("");
  const [kind, setKind] = useState("");
  const logs = d.seal_logs.filter((x) => (!co || x.company === co) && (!kind || x.kind === kind));
  const ok = live(d.seal_logs);
  const cell = (c: string, k: string) => {
    const xs = ok.filter((x) => x.company === c && x.kind === k);
    const by: Record<string, number> = {};
    if (k === "项目章") for (const x of xs) by[x.seal] = (by[x.seal] || 0) + 1;
    return <Stat key={c + k} k={`${c} · ${k === "公章" ? "公章" : "项目章"}`} v={xs.length} u="次"
      d={k === "公章" ? `${sum(xs.map((x) => x.copies))} 份` : Object.entries(by).map(([s, n]) => `${s.replace(/项目章$/, "")} ${n}`).join(" · ") || `${sum(xs.map((x) => x.copies))} 份`} />;
  };
  return (
    <>
      <div class="rg-head"><h1>用印 {ok.length} 次</h1>
        <p>公章按审批表上领导最终同意的日期登记；项目章名称在“基础数据”里维护。</p></div>
      <div class="rg-stats four">{d.companies.flatMap((c) => ["公章", "项目章"].map((k) => cell(c, k)))}</div>
      <Sec n="01" t="用印台账" c={`${logs.length} 条`} tools={<>
        <select class="input rg-q" value={co} onChange={(e) => setCo((e.target as HTMLSelectElement).value)}><option value="">全部公司</option>{d.companies.map((c) => <option key={c}>{c}</option>)}</select>
        <select class="input rg-q" value={kind} onChange={(e) => setKind((e.target as HTMLSelectElement).value)}><option value="">全部印章</option><option value="公章">公司公章</option><option value="项目章">项目章</option></select>
      </>} />
      {logs.length === 0 ? <Empty>这段时间没有用印记录。</Empty> : (
        <div class="rg-scroll"><table class="rg-tbl">
          <thead><tr><th>用印日期</th><th>公司</th><th>印章</th><th>申请人</th><th>用印内容</th><th class="num">份数</th><th>批准人</th><th>经办部门</th><th>经办人</th><th /></tr></thead>
          <tbody>{logs.map((x) => (
            <tr key={x.id} class={x.voided ? "void" : ""}>
              <td class="num l">{x.use_date}{x.use_time && " " + x.use_time}</td><td>{x.company}</td><td>{x.kind === "公章" ? "公司公章" : x.seal}</td>
              <td>{x.applicant}</td><td class="mut">{x.content}</td><td class="num">{x.copies}</td><td>{x.approver}</td><td>{x.dept}</td><td>{x.handler}</td>
              <td class="num">{x.voided ? <span class="tag">已作废</span> : <VoidBtn table="seal" id={x.id} what={`${x.use_date} ${x.company} ${x.kind === "公章" ? "公司公章" : x.seal} · ${x.content}`} />}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  );
}
