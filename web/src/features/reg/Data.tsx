// 登记看板 · 基础数据：导出 / 导入台账（导入前逐表对比、二次确认）、导入前的备份、登记管理员、基础数据一览。
import { signal } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";
import { api, post } from "../../lib/api";
import type { RegDash } from "../../lib/regtypes";
import { money } from "../../lib/regtypes";
import { buildWorkbook, readImportFile, workbookBlob } from "../../lib/regxlsx";
import type { ExportData } from "../../lib/regxlsx";
import { loadXlsx } from "../../lib/vendor";
import { saveBlob } from "../../lib/download";
import { access, loadDash } from "../../stores/reg";
import { closeDialog, confirmBox, openDialog, toast } from "../../stores/ui";
import { Empty, Sec } from "./Boards";

const stamp = () => {
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

export async function exportAll(): Promise<void> {
  try {
    const [XLSX, data] = await Promise.all([loadXlsx(), api<ExportData>("/api/reg/export")]);
    await saveBlob(workbookBlob(XLSX, buildWorkbook(XLSX, data)), `登记台账_${stamp()}.xlsx`);
  } catch (e) { toast((e as Error).message, "err", 6000); }
}

// ---------- 导入 ----------
interface DiffSheet {
  name: string; headers: string[]; total_old: number; total_new: number;
  added: Array<{ line: number; cells: string[] }>;
  removed: Array<{ id: number; cells: string[] }>;
  changed: Array<{ id: number; line: number; fields: Array<{ col: string; old: string; new: string }> }>;
}
interface Preview { ok: boolean; errors?: string[]; more?: boolean; token?: string; sheets?: DiffSheet[]; changes?: number }

const SHOW = 40;
const brief = (headers: string[], cells: string[]) =>
  headers.map((h, i) => (cells[i] ? `${h}：${cells[i]}` : "")).filter(Boolean).slice(0, 6).join("　");

function DiffView({ p }: { p: Preview }) {
  const sheets = (p.sheets || []).filter((s) => s.added.length + s.removed.length + s.changed.length);
  const same = (p.sheets || []).filter((s) => !(s.added.length + s.removed.length + s.changed.length)).map((s) => s.name);
  return (
    <div class="rg-diff">
      <p>下面是 Excel 和现在系统里数据的差别。确认后会<b>整表覆盖</b>：Excel 里删掉的行会被删除，改过的格子以 Excel 为准。覆盖前系统会自动备份一份，覆盖错了可以在“导入前的备份”里恢复。</p>
      {sheets.map((s) => (
        <details key={s.name} open={sheets.length <= 3}>
          <summary><b>{s.name}</b>
            {s.added.length > 0 && <span class="tag ok">新增 {s.added.length}</span>}
            {s.changed.length > 0 && <span class="tag warn">修改 {s.changed.length}</span>}
            {s.removed.length > 0 && <span class="tag red">删除 {s.removed.length}</span>}
            <span class="mut">{s.total_old} 行 → {s.total_new} 行</span></summary>
          <ul>
            {s.changed.slice(0, SHOW).map((c) => (
              <li key={"c" + c.id} class="chg"><span class="k">编号 {c.id}</span>
                {c.fields.map((f, i) => <span key={i} class="f">{f.col}：<del>{f.old || "（空）"}</del> → <ins>{f.new || "（空）"}</ins></span>)}</li>
            ))}
            {s.added.slice(0, SHOW).map((a, i) => <li key={"a" + i} class="add"><span class="k">新增 · 第 {a.line} 行</span>{brief(s.headers, a.cells)}</li>)}
            {s.removed.slice(0, SHOW).map((r) => <li key={"r" + r.id} class="del"><span class="k">删除 · 编号 {r.id}</span>{brief(s.headers, r.cells)}</li>)}
            {(s.changed.length > SHOW || s.added.length > SHOW || s.removed.length > SHOW) && <li class="mut">每类只列前 {SHOW} 条。</li>}
          </ul>
        </details>
      ))}
      {same.length > 0 && <p class="mut">没有变化：{same.join("、")}</p>}
    </div>
  );
}

function ErrorList({ p }: { p: Preview }) {
  return (
    <div class="rg-diff">
      <p>文件里有下面这些问题，<b>没有导入</b>。改好后再导入一次。</p>
      <ul class="errs">{(p.errors || []).map((e, i) => <li key={i}>{e}</li>)}</ul>
      {p.more && <p class="mut">问题太多，只列前 {p.errors?.length} 条。</p>}
    </div>
  );
}

async function apply(token: string, changes: number): Promise<void> {
  const ok = await confirmBox({
    title: "再确认一次",
    message: `确定用这份 Excel 覆盖登记数据？共 ${changes} 处改动。\n覆盖前会自动备份当前数据，需要时可以在“导入前的备份”里恢复。`,
    ok: "确定覆盖", danger: true,
  });
  if (!ok) return;
  try {
    const r = await post<{ backup: string }>("/api/reg/import/apply", { token });
    toast(`已导入。覆盖前的数据备份为 ${r.backup}`, "ok", 6000);
    void loadDash(true);
    backupsTick.value++;
  } catch (e) { toast((e as Error).message, "err", 8000); }
}

export function startImport(): void {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const XLSX = await loadXlsx();
      const payload = await readImportFile(XLSX, file);
      const p = await post<Preview>("/api/reg/import/preview", payload);
      if (!p.ok) { openDialog("导入台账：文件有问题", <ErrorList p={p} />, [{ label: "知道了", primary: true }], true); return; }
      if (!p.changes) { toast("这份 Excel 和现在的数据完全一样，不用导入", "info", 5000); return; }
      openDialog(`导入台账：${file.name}`, <DiffView p={p} />, [
        { label: "取消" },
        { label: `覆盖（${p.changes} 处改动）`, danger: true, onClick: () => { closeDialog(); void apply(p.token!, p.changes!); return false; } },
      ], true, { danger: true });
    } catch (e) { toast((e as Error).message, "err", 8000); }
  };
  input.click();
}

// ---------- 备份 ----------
const backupsTick = signal(0);
interface Backup { name: string; label: string; time: string; size: number }

function Backups() {
  const [list, setList] = useState<Backup[] | null>(null);
  const tick = backupsTick.value;
  useEffect(() => { api<Backup[]>("/api/reg/backups").then(setList, () => setList([])); }, [tick]);
  const restore = async (b: Backup) => {
    const ok = await confirmBox({ title: "恢复备份", message: `把登记数据恢复到 ${b.time}（${b.label}）的样子？\n之后登记的内容会被覆盖掉。恢复前会再备份一份当前数据。`, ok: "恢复", danger: true });
    if (!ok) return;
    try {
      const r = await post<{ backup: string }>("/api/reg/backups/restore", { name: b.name });
      toast(`已恢复。恢复前的数据备份为 ${r.backup}`, "ok", 6000);
      void loadDash(true); backupsTick.value++;
    } catch (e) { toast((e as Error).message, "err", 6000); }
  };
  if (!list) return <Empty>读取中…</Empty>;
  if (!list.length) return <Empty>还没有备份。每次导入、恢复之前，系统会自动备份一份。</Empty>;
  return (
    <table class="rg-tbl">
      <thead><tr><th>时间</th><th>说明</th><th class="num">大小</th><th /></tr></thead>
      <tbody>{list.map((b) => (
        <tr key={b.name}><td class="num l">{b.time}</td><td>{b.label}</td><td class="num">{Math.max(1, Math.round(b.size / 1024))} KB</td>
          <td class="num">{access.value.admin && <button class="btn sm ghost" type="button" onClick={() => void restore(b)}>恢复到这里</button>}</td></tr>
      ))}</tbody>
    </table>
  );
}

// ---------- 登记管理员 ----------
interface MgrUser { id: number; username: string; display_name: string; role: string; disabled: number }

function Managers() {
  const [data, setData] = useState<{ ids: number[]; users: MgrUser[] } | null>(null);
  const [sel, setSel] = useState<number[]>([]);
  useEffect(() => { api<{ ids: number[]; users: MgrUser[] }>("/api/reg/managers").then((d) => { setData(d); setSel(d.ids); }, () => setData({ ids: [], users: [] })); }, []);
  if (!data) return <Empty>读取中…</Empty>;
  const save = async () => {
    try { const r = await post<{ ids: number[] }>("/api/reg/managers", { ids: sel }, "PUT"); setData({ ...data, ids: r.ids }); toast("已保存", "ok"); }
    catch (e) { toast((e as Error).message, "err"); }
  };
  const users = data.users.filter((u) => !u.disabled);
  const dirty = JSON.stringify([...sel].sort()) !== JSON.stringify([...data.ids].sort());
  return (
    <div class="rg-mgr">
      <p class="mut">勾选的人能打开登记看板：看数据、导出、作废登错的记录、补货、充值、解除禁用。导入覆盖和恢复备份只有管理员能做。管理员本来就能看。</p>
      <div class="list">
        {users.map((u) => (
          <label key={u.id} class={u.role === "admin" ? "dis" : ""}>
            <input type="checkbox" disabled={u.role === "admin"} checked={u.role === "admin" || sel.includes(u.id)}
              onChange={(e) => { const on = (e.target as HTMLInputElement).checked; setSel(on ? [...sel, u.id] : sel.filter((x) => x !== u.id)); }} />
            {u.display_name}<span class="mut">@{u.username}{u.role === "admin" ? " · 管理员" : ""}</span>
          </label>
        ))}
      </div>
      <button class="btn primary sm" type="button" disabled={!dirty} onClick={() => void save()}>保存</button>
    </div>
  );
}

// ---------- 页签 ----------
export function DataBoard({ d }: { d: RegDash }) {
  const admin = access.value.admin;
  const seals = d.companies.flatMap((c) => (d.seals[c] || []).map((s) => [c, s]));
  return (
    <>
      <div class="rg-head"><h1>基础数据</h1>
        <p>车辆、油卡、项目章、部门、人员名单都用 Excel 维护：点“导出全部台账”，改好后“导入台账”，导入前会列出和现在的差别，确认后整表覆盖。</p></div>
      <div class="rg-grid2">
        <section>
          <Sec n="01" t="导出 / 导入台账" />
          <div class="rg-io">
            <button class="btn primary" type="button" onClick={() => void exportAll()}>导出全部台账</button>
            <button class="btn" type="button" disabled={!admin} title={admin ? "" : "只有管理员能导入"} onClick={startImport}>导入台账…</button>
          </div>
          <ul class="rg-rules">
            <li>只认从这里“导出全部台账”得到的 Excel；各页签右上角导出的是报表，不能导入。</li>
            <li>不要删表、改表名、增删或调换列；“编号”留空的行是新增，删掉的行导入后会删除。</li>
            <li>导入前会逐表列出新增、修改、删除，确认两次才覆盖；覆盖前自动备份。</li>
            <li>预览之后如果有人扫码登记了，覆盖会被拦下，要重新导入看最新的对比。</li>
            {!admin && <li><b>导入覆盖只有管理员能做。</b></li>}
          </ul>
          <div class="rg-gap" />
          <Sec n="02" t="导入前的备份" c="最近 20 份" />
          <Backups />
          {admin && <><div class="rg-gap" /><Sec n="03" t="登记管理员" /><Managers /></>}
        </section>
        <section>
          <Sec n="04" t="车辆" c={`${d.cars.length} 辆`} />
          <table class="rg-tbl"><tbody>{d.cars.map((c) => <tr key={c.plate}><td class="pl">{c.plate}</td><td>{c.type}</td><td class="mut">{c.label}</td><td class="num">卡 {c.card || "—"}</td></tr>)}</tbody></table>
          <div class="rg-gap sm" />
          <Sec n="05" t="油卡" c={`${d.cards.length} 张`} />
          <table class="rg-tbl"><tbody>{d.cards.map((c) => <tr key={c.card}><td class="num l">{c.card}</td><td>{c.label}</td><td class="pl">{c.plate || "—"}</td><td class="num">{money(c.balance)}</td></tr>)}</tbody></table>
          <div class="rg-gap sm" />
          <Sec n="06" t="项目章" c={`${seals.length} 枚`} />
          {seals.length === 0 ? <Empty>还没有项目章。导出台账，在“项目章”表里填公司和名称，再导入。</Empty> :
            <table class="rg-tbl"><tbody>{seals.map(([c, s]) => <tr key={c + s}><td>{c}</td><td>{s}</td></tr>)}</tbody></table>}
          <div class="rg-gap sm" />
          <Sec n="07" t="部门" c={`${d.depts.length} 个`} />
          <p class="rg-chips">{d.depts.map((x) => <span key={x} class="tag">{x}</span>)}</p>
          <div class="rg-gap sm" />
          <Sec n="08" t="人员名单" c={`${d.staff.length} 人`} />
          {d.staff.length === 0 ? <Empty>没有名单也能用（扫码时自己填姓名）。导入名单后，填姓名时会有提示，部门也会自动带出。</Empty> :
            <p class="rg-chips">{d.staff.map((x, i) => <span key={i} class="tag">{x.name}{x.dept ? " · " + x.dept : ""}</span>)}</p>}
        </section>
      </div>
    </>
  );
}
