// 扫码登记页的公共部分：页面类型、接口调用、本机存储、表单小零件。拆自 Scan.tsx。
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import type { RegMe, RegState } from "../lib/regtypes";

export type View = "home" | "car" | "seal" | "sup" | "fuel" | "arc";
export type Receipt = { title: string; rows: Array<[string, string]>; note?: string };

export const TITLES: Record<View, string> = {
  home: "办公室登记", car: "车辆领用 / 归还", seal: "印章使用登记", sup: "物资领用", fuel: "车辆加油登记", arc: "档案借阅 / 归还",
};
export const FUEL_NEEDS = ["不需要", "需要加油", "需要充电"];

export const ls = {
  get: (k: string) => { try { return localStorage.getItem(k) || ""; } catch { return ""; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 无痕模式 */ } },
};

export async function call<T = any>(path: string, body?: unknown): Promise<T> {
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

export const clean = (s: string) => s.replace(/\s+/g, "");
export const hm = (now: string) => now.slice(11, 16);

// ---------- 小零件 ----------
export function Field({ label, req, hint, children, right }: { label: string; req?: boolean; hint?: ComponentChildren; right?: string; children: ComponentChildren }) {
  return (
    <div class="f">
      <div class="lb">{label}{req && <i>*</i>}{right && <em>{right}</em>}</div>
      {children}
      {hint && <div class="hint">{hint}</div>}
    </div>
  );
}

export function Seg<T extends string>({ value, options, onChange, small }: { value: T; options: Array<[T, string]>; onChange: (v: T) => void; small?: boolean }) {
  return (
    <div class={"seg" + (small ? " sm" : "")}>
      {options.map(([v, l]) => <button type="button" key={v} class={v === value ? "on" : ""} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

export const inp = (set: (v: string) => void) => (e: Event) => set((e.target as HTMLInputElement).value);

export function Text({ value, onInput, placeholder, list }: { value: string; onInput: (v: string) => void; placeholder?: string; list?: string }) {
  return <input class="input" value={value} placeholder={placeholder} list={list} onInput={inp(onInput)} />;
}

export function Select({ value, onChange, options, placeholder }: { value: string; onChange: (v: string) => void; options: Array<[string, string]>; placeholder?: string }) {
  return (
    <select class="input" value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}

export function Unit({ u, children }: { u: string; children: ComponentChildren }) {
  return <div class="unit" data-u={u}>{children}</div>;
}

export function Note({ kind, children }: { kind?: "red" | "warn"; children: ComponentChildren }) {
  return <div class={"note" + (kind ? " " + kind : "")}>{children}</div>;
}

export function Submit({ disabled, busy, onClick, label = "提交登记" }: { disabled?: boolean; busy?: boolean; onClick: () => void; label?: string }) {
  return (
    <div class="submit"><div class="inner">
      <button class="btn primary" type="button" disabled={disabled || busy} onClick={onClick}>{busy ? "提交中…" : label}</button>
    </div></div>
  );
}

/** 表单的公共部分：提交中、出错提示 */
export function useSubmit(onDone: (r: Receipt) => void) {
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

export interface FormProps { st: RegState; me: RegMe; name: string; done: (r: Receipt) => void }

export const deptOf = (st: RegState, name: string) => st.staff.find((s) => s.name === name)?.dept || ls.get("reg_dept") || "";
export const deptOpts = (st: RegState): Array<[string, string]> => st.depts.map((d) => [d, d]);
