// 登记台账的 Excel：导出（完整台账 / 报表）和导入时读回来。用已有的 SheetJS（lib/vendor.ts 按需加载）。
// 工作簿第一张是“说明”表：格式标识、版本、类型（完整台账 / 报表）、导出时间。导入只认“完整台账”。
// 数据表第一行是表头；除了数字列，格子都写成文本，免得 Excel 把卡号 0358 变成 358、把日期变成序号。

export const FORMAT = "PROJECTOR-REG";
export const KIND_FULL = "完整台账";
export const KIND_REPORT = "报表";
const META_SHEET = "说明";

export interface SheetColumn { header: string; type: string }
export interface SheetData { name: string; columns: SheetColumn[]; rows: unknown[][] }
export interface WorkbookMeta { format: string; version: number; kind: string; exported_at?: string; range?: string }
export interface ExportData { meta: WorkbookMeta; sheets: SheetData[] }
export interface ImportPayload { meta: Partial<WorkbookMeta>; sheets: Record<string, string[][]> }

const NUMERIC = new Set(["int", "num", "money", "id"]);

/** 生成工作簿对象（还没写成文件） */
export function buildWorkbook(XLSX: any, data: ExportData): any {
  const wb = XLSX.utils.book_new();
  const m = data.meta;
  const info: unknown[][] = [
    ["格式", m.format], ["版本", m.version], ["类型", m.kind], ["导出时间", m.exported_at || ""],
  ];
  if (m.range) info.push(["日期范围", m.range]);
  info.push([], ["说明", m.kind === KIND_FULL
    ? "这是登记看板导出的完整台账。可以改完再在“登记看板 → 基础数据 → 导入台账”导入，导入会整表覆盖现有数据（导入前会列出对比，二次确认）。"
    : "这是按日期筛过的报表，只用来看和打印，不能导入。"]);
  if (m.kind === KIND_FULL) {
    info.push(["", "不要删表、改表名、增删或调换列；“编号”留空的行是新增，删掉的行导入后会删除。"]);
    info.push(["", "这张“说明”表也不要删，导入时靠它认出文件。"]);
  }
  const infoWs = XLSX.utils.aoa_to_sheet(info);
  infoWs["!cols"] = [{ wch: 10 }, { wch: 90 }];
  XLSX.utils.book_append_sheet(wb, infoWs, META_SHEET);
  for (const s of data.sheets) {
    const aoa: unknown[][] = [s.columns.map((c) => c.header), ...s.rows.map((r) => r.map((v) => (v == null ? "" : v)))];
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    // 非数字列强制文本；金额列两位小数
    for (let r = 1; r < aoa.length; r++) {
      s.columns.forEach((c, ci) => {
        const ref = XLSX.utils.encode_cell({ r, c: ci });
        const cell = ws[ref];
        if (!cell) return;
        if (!NUMERIC.has(c.type) || typeof cell.v !== "number") {
          cell.t = "s"; cell.v = String(cell.v ?? ""); delete cell.w;
        } else if (c.type === "money") {
          cell.z = "0.00";
        }
      });
    }
    ws["!cols"] = s.columns.map((c) => ({ wch: Math.min(40, Math.max(6, c.header.length * 2 + 2,
      ...s.rows.slice(0, 200).map((r) => String(r[s.columns.indexOf(c)] ?? "").length * 1.6))) }));
    ws["!freeze"] = { xSplit: 0, ySplit: 1 };
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  }
  return wb;
}

/** 写成 xlsx 文件内容 */
export function workbookBlob(XLSX: any, wb: any): Blob {
  const buf = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  return new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/** 读回工作簿：说明表 -> meta，其余每张表 -> 二维文本数组。读文件时要带 cellDates: true，日期格子才会是 Date */
export function readWorkbook(XLSX: any, wb: any): ImportPayload {
  const meta: Partial<WorkbookMeta> = {};
  const ws0 = wb.Sheets[META_SHEET];
  if (ws0) {
    const rows: unknown[][] = XLSX.utils.sheet_to_json(ws0, { header: 1, raw: true, defval: "" });
    for (const r of rows) {
      const k = String(r[0] ?? "").trim(), v = r[1];
      if (k === "格式") meta.format = String(v ?? "").trim();
      else if (k === "版本") meta.version = Number(v);
      else if (k === "类型") meta.kind = String(v ?? "").trim();
      else if (k === "导出时间") meta.exported_at = String(v ?? "");
    }
  }
  const sheets: Record<string, string[][]> = {};
  for (const name of wb.SheetNames as string[]) {
    if (name === META_SHEET) continue;
    const rows: unknown[][] = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: "", blankrows: false });
    sheets[name] = rows.map((r) => r.map(cellText));
  }
  return { meta, sheets };
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** 格子 -> 文本：日期格子写成 2026-12-05（带时刻的写成 2026-12-05 10:20），数字原样，其余去掉首尾空白 */
function cellText(v: unknown): string {
  if (v instanceof Date) {
    const d = `${v.getFullYear()}-${p2(v.getMonth() + 1)}-${p2(v.getDate())}`;
    return v.getHours() || v.getMinutes() ? `${d} ${p2(v.getHours())}:${p2(v.getMinutes())}` : d;
  }
  return String(v ?? "").trim();
}

/** 读文件 -> 导入用的内容；不是 Excel 时抛出带文案的错误 */
export async function readImportFile(XLSX: any, file: File): Promise<ImportPayload> {
  if (!/\.xlsx$/i.test(file.name)) throw new Error("请选 .xlsx 文件（从登记看板“导出全部台账”得到的）");
  const buf = await file.arrayBuffer();
  let wb;
  try { wb = XLSX.read(buf, { type: "array", cellDates: true }); } catch { throw new Error("读不了这个文件，可能不是 Excel 或者已经损坏"); }
  return readWorkbook(XLSX, wb);
}
