// 扫码登记和登记看板共用的数据类型（字段和 registry.py 返回的一致）。

export interface RegTrip {
  id: number; plate: string; take_at: string; purpose: string; driver: string;
  return_at: string; returner: string; park_loc: string; km: string; fuel: string; voided: number; created?: number;
  hours: number; late: boolean; due: string;
}
export interface RegCar {
  id: number; type: string; plate: string; label: string; card: string; loc: string; km: string; fuel: string;
  last_by: string; out: RegTrip | null; balance: number | null;
}
export interface RegCard { id: number; card: string; label: string; plate: string; balance: number; low: boolean }
export interface RegSupply { id: number; name: string; stock: number; expiry: string; low: boolean }
export interface RegLimits { low_stock: number; low_balance: number; car_hours: number; car_ban_days: number }
export interface RegState {
  now: string; today: string;
  cars: RegCar[]; cards: RegCard[]; supplies: RegSupply[];
  seals: Record<string, string[]>; companies: string[]; depts: string[];
  staff: Array<{ name: string; dept: string }>; years: number[]; limits: RegLimits;
}
export interface RegBorrow { id: number; year: number; title: string; borrow_date: string; due_date: string }
export interface RegMe { name: string; trips: RegTrip[]; borrows: RegBorrow[]; car_block: string; archive_block: string }

export interface RegArchive {
  id: number; created?: number; ip?: string; borrow_date: string; borrower: string; dept: string; year: number; title: string; reason: string;
  due_date: string; return_date: string; returner: string; return_dept: string; voided: number; late_days: number;
}
export interface RegSealLog {
  id: number; created?: number; ip?: string; company: string; kind: string; seal: string; use_date: string; use_time: string; applicant: string;
  content: string; copies: number; approver: string; dept: string; handler: string; voided: number;
}
export interface RegSupplyLog {
  id: number; created?: number; ip?: string; kind: string; date: string; dept: string; item: string; qty: number; person: string; note: string; voided: number;
}
export interface RegFuelLog {
  id: number; created?: number; ip?: string; kind: string; date: string; card: string; station: string; liters: number; amount: number;
  before: number; after: number; person: string; note: string; voided: number; gap?: boolean;
}
export interface RegBan { id: number; name: string; kind: string; reason: string; until: string; live?: boolean }

export interface RegDash extends RegState {
  range: { start: string; end: string };
  trips: RegTrip[]; archives: RegArchive[]; seal_logs: RegSealLog[]; supply_logs: RegSupplyLog[]; fuel_logs: RegFuelLog[];
  bans: RegBan[]; voidable: { fuel: number[]; trip: number[] }; version: number; admin: boolean;
}

export const money = (n: number | null | undefined): string =>
  (n ?? 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 时长：“3 小时”“2 天 4 小时” */
export const hoursText = (h: number): string => (h < 24 ? `${h} 小时` : `${Math.floor(h / 24)} 天 ${h % 24} 小时`);
