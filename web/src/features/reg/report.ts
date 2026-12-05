// 看板各页签的“导出 Excel”：按当前日期范围导出成报表（说明表里标“报表”，不能导入）。
import type { RegDash } from "../../lib/regtypes";
import type { SheetData } from "../../lib/regxlsx";
import type { RegTab } from "../../router";

const col = (header: string, type = "text") => ({ header, type });
const yes = (v: number) => (v ? "是" : "");

function trips(d: RegDash): SheetData {
  return { name: "用车记录", columns: ["车牌号", "用车人", "领用时间", "用车事由/目的地", "归还时间", "归还人", "停放位置", "剩余公里数/电量", "加油/充电"].map((h) => col(h))
    .concat([col("用时（小时）", "int"), col("超时"), col("作废")]),
    rows: d.trips.map((t) => [t.plate, t.driver, t.take_at, t.purpose, t.return_at, t.returner, t.park_loc, t.km, t.fuel, t.hours, t.late ? "是" : "", yes(t.voided)]) };
}
function cars(d: RegDash): SheetData {
  return { name: "车辆状态", columns: ["车牌号", "车类型", "用途", "卡号尾数", "状态", "用车人", "已领用", "停放位置", "剩余公里数/电量", "加油/充电"].map((h) => col(h)),
    rows: d.cars.map((c) => [c.plate, c.type, c.label, c.card, c.out ? (c.out.late ? "超时未还" : "外出") : "在库", c.out?.driver || "",
      c.out ? `${c.out.hours} 小时` : "", c.loc, c.km, c.fuel]) };
}
function stock(d: RegDash): SheetData {
  return { name: "物资库存", columns: [col("物资名称"), col("可领用数量", "int"), col("库存不足"), col("有效期")],
    rows: d.supplies.map((s) => [s.name, s.stock, s.low ? "是" : "", s.expiry]) };
}
function supply(d: RegDash): SheetData {
  return { name: "物资记录", columns: [col("日期"), col("类型"), col("部门"), col("物资名称"), col("数量", "int"), col("领用人/经办人"), col("备注"), col("作废")],
    rows: d.supply_logs.map((x) => [x.date, x.kind, x.dept, x.item, x.qty, x.person, x.note, yes(x.voided)]) };
}
function cards(d: RegDash): SheetData {
  return { name: "油卡余额", columns: [col("卡号尾数"), col("用途"), col("车牌"), col("余额", "money")],
    rows: d.cards.map((c) => [c.card, c.label, c.plate, c.balance]) };
}
function fuel(d: RegDash): SheetData {
  return { name: "油卡记录", columns: [col("日期"), col("类型"), col("卡号尾数"), col("加油站地点"), col("加油量（升）", "num"), col("金额", "money"),
    col("前余额", "money"), col("后余额", "money"), col("驾驶员/经办人"), col("备注"), col("作废")],
    rows: d.fuel_logs.map((x) => [x.date, x.kind, x.card, x.station, x.liters, x.amount, x.before, x.after, x.person, x.note, yes(x.voided)]) };
}
function archives(d: RegDash): SheetData {
  return { name: "档案借阅", columns: [col("借阅日期"), col("借阅人"), col("借阅部门"), col("档案年份", "int"), col("题名/档号"), col("借阅事由"), col("预计归还"),
    col("归还日期"), col("归还人"), col("归还部门"), col("逾期天数", "int"), col("作废")],
    rows: d.archives.map((a) => [a.borrow_date, a.borrower, a.dept, a.year, a.title, a.reason, a.due_date, a.return_date, a.returner, a.return_dept, a.late_days || "", yes(a.voided)]) };
}
function seals(d: RegDash): SheetData {
  return { name: "印章记录", columns: [col("用印日期"), col("用印时间"), col("公司"), col("印章"), col("申请人"), col("用印内容"), col("份数", "int"), col("批准人"),
    col("经办部门"), col("经办人"), col("作废")],
    rows: d.seal_logs.map((x) => [x.use_date, x.use_time, x.company, x.kind === "公章" ? "公司公章" : x.seal, x.applicant, x.content, x.copies, x.approver, x.dept, x.handler, yes(x.voided)]) };
}

export const REPORT_NAMES: Record<RegTab, string> = {
  home: "登记汇总", car: "车辆", sup: "物资", fuel: "油卡", arc: "档案借阅", seal: "用印台账", data: "",
};

export function reportSheets(tab: RegTab, d: RegDash): SheetData[] {
  switch (tab) {
    case "car": return [cars(d), trips(d)];
    case "sup": return [stock(d), supply(d)];
    case "fuel": return [cards(d), fuel(d)];
    case "arc": return [archives(d)];
    case "seal": return [seals(d)];
    default: return [cars(d), trips(d), seals(d), stock(d), supply(d), cards(d), fuel(d), archives(d)];
  }
}
