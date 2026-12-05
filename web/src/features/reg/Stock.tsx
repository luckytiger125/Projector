// 登记看板：物资、油卡两个页签。拆自 Boards.tsx。
import { useState } from "preact/hooks";
import type { RegDash, RegFuelLog } from "../../lib/regtypes";
import { money } from "../../lib/regtypes";
import { act } from "../../stores/reg";
import { openDialog, closeDialog, promptBox, toast } from "../../stores/ui";
import { Sec, Stat, Empty, VoidBtn, sum, live, md } from "./Boards";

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
