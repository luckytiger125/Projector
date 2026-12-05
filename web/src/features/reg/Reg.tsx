// 登记看板：盖在主界面上的一张册页，七个页签。网址 /reg/{tab}，数据在 stores/reg.ts。
// 管理员和管理员指定的“登记管理员”能打开。方案见 docs/plans/2026-12-registry.md。
import type { SheetTab } from "../../components/Sheet";
import { Sheet } from "../../components/Sheet";
import { saveBlob } from "../../lib/download";
import { buildWorkbook, FORMAT, KIND_REPORT, workbookBlob } from "../../lib/regxlsx";
import type { RegDash } from "../../lib/regtypes";
import { loadXlsx } from "../../lib/vendor";
import { closeOverlay, overlayRoute, replace } from "../../router";
import type { RegTab } from "../../router";
import { me } from "../../stores/auth";
import { access, accessLoaded, dash, error, loadDash, range, setRange, state } from "../../stores/reg";
import { toast } from "../../stores/ui";
import { CarBoard, HomeBoard, todos } from "./Boards";
import { ArchiveBoard, SealBoard } from "./Records";
import { FuelBoard, SupplyBoard } from "./Stock";
import { DataBoard, exportAll } from "./Data";
import { openQr } from "./Qr";
import { REPORT_NAMES, reportSheets } from "./report";

const TABS: Array<[RegTab, string]> = [
  ["home", "总览"], ["car", "车辆"], ["sup", "物资"], ["fuel", "油卡"], ["arc", "档案"], ["seal", "印章"], ["data", "基础数据"],
];

function badge(tab: RegTab, d: RegDash | null): number {
  if (!d) return 0;
  switch (tab) {
    case "home": return todos(d).length;
    case "car": return d.cars.filter((c) => c.out?.late).length;
    case "sup": return d.supplies.filter((s) => s.low).length;
    case "fuel": return d.cards.filter((c) => c.low).length;
    case "arc": return d.archives.filter((a) => a.late_days).length;
    default: return 0;
  }
}

const p2 = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

function presets(today: string): Array<[string, string, string]> {
  const t = new Date(today + "T00:00:00");
  const y = t.getFullYear(), m = t.getMonth();
  return [
    ["本月", ymd(new Date(y, m, 1)), today],
    ["上月", ymd(new Date(y, m - 1, 1)), ymd(new Date(y, m, 0))],
    ["近三个月", ymd(new Date(y, m - 2, 1)), today],
    ["今年", `${y}-01-01`, today],
  ];
}

function RangeBar({ d }: { d: RegDash }) {
  const { start, end } = range.value;
  const ps = presets(d.today);
  const cur = ps.find(([, s, e]) => s === start && e === end)?.[0] ?? "";
  return (
    <div class="rg-range">
      {ps.map(([l, s, e]) => <button key={l} type="button" class={cur === l ? "on" : ""} onClick={() => setRange(s, e)}>{l}</button>)}
      <input class="input" type="date" value={start} max={end} onChange={(e) => setRange((e.target as HTMLInputElement).value, end)} />
      <span>至</span>
      <input class="input" type="date" value={end} min={start} onChange={(e) => setRange(start, (e.target as HTMLInputElement).value)} />
    </div>
  );
}

async function exportReport(tab: RegTab, d: RegDash): Promise<void> {
  try {
    const XLSX = await loadXlsx();
    const r = `${d.range.start} 至 ${d.range.end}`;
    const wb = buildWorkbook(XLSX, { meta: { format: FORMAT, version: 1, kind: KIND_REPORT, exported_at: d.now, range: r }, sheets: reportSheets(tab, d) });
    await saveBlob(workbookBlob(XLSX, wb), `${REPORT_NAMES[tab]}_${d.range.start}_${d.range.end}.xlsx`);
  } catch (e) { toast((e as Error).message, "err", 6000); }
}

function Board({ tab, d }: { tab: RegTab; d: RegDash }) {
  switch (tab) {
    case "car": return <CarBoard d={d} />;
    case "sup": return <SupplyBoard d={d} />;
    case "fuel": return <FuelBoard d={d} />;
    case "arc": return <ArchiveBoard d={d} />;
    case "seal": return <SealBoard d={d} />;
    case "data": return <DataBoard d={d} />;
    default: return <HomeBoard d={d} />;
  }
}

export function RegSheet() {
  const r = overlayRoute.value;
  if (!r || r.name !== "reg" || !me.value) return null;
  const d = dash.value;
  if (!access.value.manager) {
    return (
      <Sheet class="rgd" kicker="Projector · 扫码登记" title="登记看板" onClose={() => closeOverlay()}>
        <div class="pane"><div class="rg-empty">{accessLoaded.value ? "需要登记管理员权限，请找管理员在“登记看板 → 基础数据”里开通。" : "读取中…"}</div></div>
      </Sheet>
    );
  }
  const tabs: SheetTab[] = TABS.map(([key, label]) => {
    const n = badge(key, d);
    return { key, label: n ? <>{label} <sup>{n}</sup></> : label, on: r.tab === key, onClick: () => { replace({ name: "reg", tab: key }, { force: true }); } };
  });
  const actions = d ? (
    <>
      <button class="btn sm ghost" type="button" title="门口和车上贴的二维码" onClick={() => openQr(d)}>二维码</button>
      {r.tab === "data"
        ? <button class="btn sm" type="button" onClick={() => void exportAll()}>导出全部台账</button>
        : <button class="btn sm" type="button" title="按日期范围导出成报表（不能导入）" onClick={() => void exportReport(r.tab, d)}>导出 Excel</button>}
    </>
  ) : null;
  let body;
  if (state.value === "error" && !d) body = <div class="rg-empty">{error.value} <button class="btn sm" type="button" onClick={() => void loadDash()}>重试</button></div>;
  else if (!d) body = <div class="rg-empty">读取中…</div>;
  else body = <Board tab={r.tab} d={d} />;
  return (
    <Sheet class="rgd" kicker="Projector · 扫码登记" title="登记看板" tabs={tabs} actions={actions} onClose={() => closeOverlay()}
      below={d && r.tab !== "data" ? <RangeBar d={d} /> : undefined}>
      <div class="pane rg-body">{body}</div>
    </Sheet>
  );
}
