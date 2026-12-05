import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { buildWorkbook, FORMAT, KIND_FULL, readWorkbook, workbookBlob } from "./regxlsx";

describe("登记台账 Excel", () => {
  const data = {
    meta: { format: FORMAT, version: 1, kind: KIND_FULL, exported_at: "2026-12-05 10:00" },
    sheets: [
      { name: "油卡", columns: [{ header: "编号", type: "id" }, { header: "卡号尾数", type: "card" }, { header: "余额", type: "money" }],
        rows: [[1, "0358", 842], [2, "0173", 1018.4]] },
      { name: "用车记录", columns: [{ header: "编号", type: "id" }, { header: "领用时间", type: "dt" }, { header: "作废", type: "bool" }],
        rows: [[7, "2026-12-05 09:00", ""]] },
    ],
  };

  it("写出去再读回来：卡号不丢 0，数字原样，说明表认得出来", async () => {
    const blob = workbookBlob(XLSX, buildWorkbook(XLSX, data));
    const wb = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: "array", cellDates: true });
    expect(wb.SheetNames).toEqual(["说明", "油卡", "用车记录"]);
    const got = readWorkbook(XLSX, wb);
    expect(got.meta).toMatchObject({ format: FORMAT, version: 1, kind: KIND_FULL });
    expect(got.sheets["油卡"]).toEqual([["编号", "卡号尾数", "余额"], ["1", "0358", "842"], ["2", "0173", "1018.4"]]);
    expect(got.sheets["用车记录"]).toEqual([["编号", "领用时间", "作废"], ["7", "2026-12-05 09:00", ""]]);
  });

  it("用户在 Excel 里把日期改成真正的日期格子，读出来是 2026-12-05", () => {
    const ws = XLSX.utils.aoa_to_sheet([["日期"], [new Date(2026, 11, 5)]], { cellDates: true });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "物资记录");
    expect(readWorkbook(XLSX, wb).sheets["物资记录"][1][0]).toBe("2026-12-05");
  });
});
