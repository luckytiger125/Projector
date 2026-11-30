import { describe, expect, it } from "vitest";
import type { Session } from "../lib/types";
import { isFresh } from "./attention";
import { pastedName } from "../features/files/local";

const s = (id: string, updated: number, status: string): Session => ({ id, title: id, user_id: 1, created: 1, updated, status }) as Session;

describe("有新结果", () => {
  const v = { base: 100, at: { b: 300 } };
  it("做完或停止、比上次看的新、不是正开着的", () => {
    expect(isFresh(s("a", 200, "done"), v, null)).toBe(true);
    expect(isFresh(s("a", 200, "stopped"), v, null)).toBe(true);
    expect(isFresh(s("a", 200, "running"), v, null)).toBe(false);
    expect(isFresh(s("a", 50, "done"), v, null)).toBe(false);       // 早于起点
    expect(isFresh(s("b", 250, "done"), v, null)).toBe(false);      // 已经看过
    expect(isFresh(s("b", 350, "done"), v, null)).toBe(true);
    expect(isFresh(s("a", 200, "done"), v, "a")).toBe(false);       // 正开着
  });
});

describe("粘贴的文件起名", () => {
  const now = new Date(2026, 10, 29, 9, 5, 7);
  it("截图用时间命名，有名字的保留", () => {
    expect(pastedName(new File(["x"], "image.png", { type: "image/png" }), now, 0)).toBe("截图_20261129-090507.png");
    expect(pastedName(new File(["x"], "image.png", { type: "image/jpeg" }), now, 1)).toBe("截图_20261129-090507_2.jpg");
    expect(pastedName(new File(["x"], "报价单.xlsx"), now, 0)).toBe("报价单.xlsx");
  });
});
