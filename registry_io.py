"""登记数据的 Excel 导出 / 导入（整表覆盖）和备份恢复。

Excel 文件由前端用 SheetJS 生成和读取，这里只收发 JSON：
- 导出：GET /api/reg/export 给出每张表的表头和数据，前端写成工作簿（第一张“说明”表写格式标识）。
- 导入：前端把工作簿每张表读成“二维文本数组”发过来。
  1. POST /api/reg/import/preview：检查格式、表头、每个格子，按“编号”和现有数据逐表对比，返回差异和一个令牌；
  2. POST /api/reg/import/apply：用户二次确认后带令牌来覆盖。覆盖前先检查数据在预览之后有没有被改过（有人刚扫码登记），
     再把现有数据整份备份到 data/registry_backups/，然后在一个事务里整表替换。
- 只认本系统导出的“完整台账”。看板各页签导出的“报表”是筛过日期的，导入会把没筛进来的数据删掉，所以拒收。
"""
import datetime as dt
import json
import re
import secrets
import time
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

import registry as R
from store import DATA, db, db_txn, log_file_op

router = APIRouter()

FORMAT = "PROJECTOR-REG"
FORMAT_VERSION = 1
KIND_FULL = "完整台账"
BACKUP_DIR = DATA / "registry_backups"
KEEP_BACKUPS = 20
PENDING_TTL = 1800
MAX_ERRORS = 200

# 列：(表头, 字段, 类型, 必填)。类型：
#   id 编号 | text 文本 | name 姓名（去空格） | int 整数 | num 数字 | money 金额（两位小数）| card 卡号尾数（补足 4 位）
#   date 日期 | dt 时间点 | time 时刻 | bool 是/否 | enum:选项1/选项2
ID = ("编号", "id", "id", False)
VOID = ("作废", "voided", "bool", False)
SORT = ("排序", "sort", "int", False)
SHEETS = [
    {"name": "车辆", "table": "reg_cars", "unique": [("plate",)], "cols": [
        ID, ("车类型", "type", "text", True), ("车牌号", "plate", "text", True), ("用途", "label", "text", False),
        ("卡号尾数", "card", "card", False), ("停放位置", "loc", "text", False), ("剩余公里数/电量", "km", "text", False),
        ("加油/充电", "fuel", "enum:" + "/".join(R.FUEL_NEEDS), False), SORT]},
    {"name": "油卡", "table": "reg_cards", "unique": [("card",)], "cols": [
        ID, ("卡号尾数", "card", "card", True), ("用途", "label", "text", True), ("车牌", "plate", "text", False),
        ("余额", "balance", "money", True), SORT]},
    {"name": "物资", "table": "reg_supplies", "unique": [("name",)], "cols": [
        ID, ("物资名称", "name", "text", True), ("可领用数量", "stock", "int", True), ("有效期", "expiry", "date", False), SORT]},
    {"name": "项目章", "table": "reg_seals", "unique": [("company", "name")], "cols": [
        ID, ("公司", "company", "enum:" + "/".join(R.COMPANIES), True), ("项目章名称", "name", "text", True), SORT]},
    {"name": "部门", "table": "reg_depts", "unique": [("name",)], "cols": [ID, ("部门", "name", "text", True), SORT]},
    {"name": "人员", "table": "reg_staff", "unique": [], "cols": [
        ID, ("姓名", "name", "name", True), ("部门", "dept", "text", False)]},
    {"name": "用车记录", "table": "reg_trips", "unique": [], "internal": ["prev_loc", "prev_km", "prev_fuel"], "cols": [
        ID, ("车牌号", "plate", "text", True), ("领用时间", "take_at", "dt", True), ("用车事由/目的地", "purpose", "text", True),
        ("用车人", "driver", "name", True), ("归还时间", "return_at", "dt", False), ("归还人", "returner", "name", False),
        ("停放位置", "park_loc", "text", False), ("剩余公里数/电量", "km", "text", False),
        ("加油/充电", "fuel", "enum:" + "/".join(R.FUEL_NEEDS), False), VOID]},
    {"name": "档案借阅", "table": "reg_archives", "unique": [], "cols": [
        ID, ("借阅日期", "borrow_date", "date", True), ("借阅人", "borrower", "name", True), ("借阅部门", "dept", "text", False),
        ("档案年份", "year", "int", True), ("题名/档号", "title", "text", True), ("借阅事由", "reason", "text", False),
        ("预计归还", "due_date", "date", True), ("归还日期", "return_date", "date", False), ("归还人", "returner", "name", False),
        ("归还部门", "return_dept", "text", False), VOID]},
    {"name": "印章记录", "table": "reg_seal_logs", "unique": [], "cols": [
        ID, ("公司", "company", "enum:" + "/".join(R.COMPANIES), True), ("印章类型", "kind", "enum:" + "/".join(R.SEAL_KINDS), True),
        ("项目章名称", "seal", "text", False), ("用印日期", "use_date", "date", True), ("用印时间", "use_time", "time", False),
        ("申请人", "applicant", "name", False), ("用印内容", "content", "text", True), ("份数", "copies", "int", True),
        ("批准人", "approver", "name", False), ("经办部门", "dept", "text", False), ("经办人", "handler", "name", False), VOID]},
    {"name": "物资记录", "table": "reg_supply_logs", "unique": [], "internal": ["batch"], "cols": [
        ID, ("类型", "kind", "enum:" + "/".join(R.SUPPLY_KINDS), True), ("日期", "date", "date", True), ("部门", "dept", "text", False),
        ("物资名称", "item", "text", True), ("数量", "qty", "int", True), ("领用人/经办人", "person", "name", True),
        ("备注", "note", "text", False), VOID]},
    {"name": "油卡记录", "table": "reg_fuel_logs", "unique": [], "cols": [
        ID, ("类型", "kind", "enum:" + "/".join(R.FUEL_KINDS), True), ("日期", "date", "date", True),
        ("卡号尾数", "card", "card", True), ("加油站地点", "station", "text", False), ("加油量（升）", "liters", "num", False),
        ("金额", "amount", "money", True), ("前余额", "before", "money", True), ("后余额", "after", "money", True),
        ("驾驶员/经办人", "person", "name", True), ("备注", "note", "text", False), VOID]},
    {"name": "禁用记录", "table": "reg_bans", "unique": [], "cols": [
        ID, ("姓名", "name", "name", True), ("类型", "kind", "enum:" + "/".join(R.BAN_KINDS), True), ("原因", "reason", "text", True),
        ("解禁时间", "until", "until", True), ("已解除", "lifted", "bool", False)]},
]
TABLES = [s["table"] for s in SHEETS]
# 每条记录都有、但不进 Excel 的列：导入时按编号从现有数据里保留，新行用默认值
RECORD_EXTRA = {"reg_trips", "reg_archives", "reg_seal_logs", "reg_supply_logs", "reg_fuel_logs"}


# ---------- 格子 <-> 数据库值 ----------

class CellError(ValueError):
    pass


def _num(s: str) -> float:
    try:
        return float(s.replace(",", "").replace("，", "").replace("¥", "").replace("元", "").strip())
    except ValueError:
        raise CellError("要填数字")


def parse_cell(raw, typ: str, required: bool):
    s = "" if raw is None else str(raw).strip()
    if s == "":
        if required:
            raise CellError("不能为空")
        return {"id": None, "int": 0, "num": 0.0, "money": 0.0, "bool": 0}.get(typ.split(":")[0], "")
    if typ == "id":
        try:
            v = int(_num(s))
        except CellError:
            raise CellError("编号要是数字")
        if v <= 0:
            raise CellError("编号要大于 0")
        return v
    if typ == "text":
        if len(s) > 200:
            raise CellError("最多 200 个字")
        return s
    if typ == "name":
        s = re.sub(r"\s+", "", s)
        if len(s) > 20:
            raise CellError("姓名最多 20 个字")
        return s
    if typ == "int":
        v = _num(s)
        if v != int(v):
            raise CellError("要填整数")
        return int(v)
    if typ == "num":
        return round(_num(s), 2)
    if typ == "money":
        return round(_num(s), 2)
    if typ == "card":
        s = s.replace(" ", "")
        if re.fullmatch(r"\d+(\.0+)?", s):
            s = s.split(".")[0].zfill(4)
        if not re.fullmatch(r"\d{4}", s):
            raise CellError("卡号尾数要是 4 位数字")
        return s
    if typ == "date":
        try:   # Excel 里改过的日期格子可能读成“2026-12-05 00:00”，只取日期部分
            return R.fmt_d(R.parse_date(s.split()[0]))
        except Exception:
            raise CellError("日期要像 2026-12-05 这样")
    if typ == "dt":
        try:
            return R.fmt_dt(R.parse_dt(s))
        except Exception:
            raise CellError("时间要像 2026-12-05 10:20 这样")
    if typ == "time":
        try:
            return R.fmt_t(R.parse_time(s))
        except Exception:
            raise CellError("时刻要像 10:20 这样")
    if typ == "until":   # 车辆禁用到某个时间点，档案禁用到某一天
        for f in (lambda: R.fmt_dt(R.parse_dt(s)), lambda: R.fmt_d(R.parse_date(s))):
            try:
                return f()
            except Exception:
                continue
        raise CellError("要像 2026-12-05 或 2026-12-05 10:20 这样")
    if typ == "bool":
        if s in ("是", "1", "Y", "y", "TRUE", "true", "√"):
            return 1
        if s in ("否", "0", "N", "n", "FALSE", "false"):
            return 0
        raise CellError("填“是”或留空")
    if typ.startswith("enum:"):
        opts = typ[5:].split("/")
        if s not in opts:
            raise CellError("只能填：" + "、".join(opts))
        return s
    raise CellError("未知类型")


def show_cell(v, typ: str):
    """数据库值 -> 导出到 Excel 的值（数字保持数字，其余是文本）"""
    if typ == "bool":
        return "是" if v else ""
    if v is None:
        return ""
    return v


# ---------- 导出 ----------

def dump_tables() -> dict[str, list[dict]]:
    """所有登记表的原始行（含不进 Excel 的列），备份用"""
    return {t: db(f"SELECT * FROM {t} ORDER BY id") for t in TABLES}


@router.get("/api/reg/export")
def export(user: dict = Depends(R.require_manager)):
    sheets = []
    for sp in SHEETS:
        rows = db(f"SELECT * FROM {sp['table']} ORDER BY id")
        sheets.append({"name": sp["name"], "columns": [{"header": h, "type": t.split(":")[0]} for h, _f, t, _r in sp["cols"]],
                       "rows": [[show_cell(r.get(f), t) for _h, f, t, _r in sp["cols"]] for r in rows]})
    log_file_op(user, "导出登记台账", "登记看板", "")
    return {"meta": {"format": FORMAT, "version": FORMAT_VERSION, "kind": KIND_FULL, "exported_at": R.fmt_dt(R.now()),
                     "data_version": R.data_version()},
            "sheets": sheets}


# ---------- 导入 ----------

class ImportIn(BaseModel):
    meta: dict
    sheets: dict[str, list[list]]


class ApplyIn(BaseModel):
    token: str


_pending: dict[str, dict] = {}


def _cleanup_pending() -> None:
    cutoff = time.time() - PENDING_TTL
    for k in [k for k, v in _pending.items() if v["at"] < cutoff]:
        _pending.pop(k, None)


def check_meta(meta: dict) -> None:
    if meta.get("format") != FORMAT:
        raise HTTPException(400, "这不是本系统导出的登记台账，只能导入从登记看板“导出全部台账”得到的 Excel")
    if meta.get("kind") != KIND_FULL:
        raise HTTPException(400, "这是按日期筛过的报表，不能导入（会把没筛进来的数据删掉）。请用“导出全部台账”导出的文件")
    if meta.get("version") != FORMAT_VERSION:
        raise HTTPException(400, f"台账格式版本不对（文件是 {meta.get('version')}，系统是 {FORMAT_VERSION}），请重新导出一份再改")


def parse_workbook(sheets_in: dict[str, list[list]]) -> tuple[dict[str, list[dict]], list[str]]:
    """把每张表的二维文本数组解析成数据库行。返回 (表名 -> 行, 错误列表)"""
    out: dict[str, list[dict]] = {}
    errors: list[str] = []

    def err(msg: str) -> None:
        if len(errors) < MAX_ERRORS:
            errors.append(msg)

    for sp in SHEETS:
        name = sp["name"]
        grid = sheets_in.get(name)
        if grid is None:
            err(f"缺少工作表“{name}”（不要删表或改表名）")
            continue
        headers = [h for h, _f, _t, _r in sp["cols"]]
        got = [str(x).strip() for x in (grid[0] if grid else [])]
        while got and got[-1] == "":
            got.pop()
        if got != headers:
            err(f"“{name}”的表头不对，应该是：{'、'.join(headers)}（不要增删、改名或调换列）")
            continue
        rows, seen = [], set()
        for i, line in enumerate(grid[1:], start=2):
            cells = list(line) + [""] * (len(headers) - len(line))
            if all(str(c).strip() == "" for c in cells[:len(headers)]):
                continue
            row, bad = {}, False
            for (h, f, t, req), raw in zip(sp["cols"], cells):
                try:
                    row[f] = parse_cell(raw, t, req)
                except CellError as e:
                    err(f"“{name}”第 {i} 行「{h}」：{e}")
                    bad = True
            if bad:
                continue
            if row["id"] is not None:
                if row["id"] in seen:
                    err(f"“{name}”第 {i} 行：编号 {row['id']} 重复了")
                    continue
                seen.add(row["id"])
            row["_line"] = i
            rows.append(row)
        for key in sp["unique"]:
            dup: dict[tuple, int] = {}
            for r in rows:
                k = tuple(r[f] for f in key)
                if k in dup:
                    err(f"“{name}”第 {r['_line']} 行和第 {dup[k]} 行重复：{' '.join(map(str, k))}")
                dup.setdefault(k, r["_line"])
        out[sp["table"]] = rows
    if errors:
        return out, errors
    _cross_check(out, err)
    return out, errors


def _cross_check(t: dict[str, list[dict]], err) -> None:
    plates = {r["plate"] for r in t["reg_cars"]}
    cards = {r["card"] for r in t["reg_cards"]}
    open_by_plate: dict[str, int] = {}
    for r in t["reg_trips"]:
        if r["plate"] not in plates:
            err(f"“用车记录”第 {r['_line']} 行：车辆表里没有 {r['plate']}")
        if r["return_at"] and r["return_at"] < r["take_at"]:
            err(f"“用车记录”第 {r['_line']} 行：归还时间早于领用时间")
        if not r["voided"] and not r["return_at"]:
            if r["plate"] in open_by_plate:
                err(f"“用车记录”第 {r['_line']} 行：{r['plate']} 在第 {open_by_plate[r['plate']]} 行也还没归还，一辆车只能有一条未归还")
            open_by_plate.setdefault(r["plate"], r["_line"])
    for r in t["reg_fuel_logs"]:
        if r["card"] not in cards:
            err(f"“油卡记录”第 {r['_line']} 行：油卡表里没有卡 {r['card']}")
    for r in t["reg_archives"]:
        if r["due_date"] < r["borrow_date"]:
            err(f"“档案借阅”第 {r['_line']} 行：预计归还早于借阅日期")
        if r["return_date"] and r["return_date"] < r["borrow_date"]:
            err(f"“档案借阅”第 {r['_line']} 行：归还日期早于借阅日期")
    for r in t["reg_seal_logs"]:
        if r["kind"] == "项目章" and not r["seal"]:
            err(f"“印章记录”第 {r['_line']} 行：项目章要填项目章名称")
    for r in t["reg_supplies"]:
        if r["stock"] < 0:
            err(f"“物资”第 {r['_line']} 行：可领用数量不能是负数")


def diff_tables(new: dict[str, list[dict]]) -> list[dict]:
    """逐表对比：按编号配对，列出新增、删除、修改（改了哪些格）"""
    res = []
    for sp in SHEETS:
        fields = [(h, f, t) for h, f, t, _r in sp["cols"] if f != "id"]
        old = {r["id"]: r for r in db(f"SELECT * FROM {sp['table']} ORDER BY id")}
        rows = new.get(sp["table"], [])
        added, changed, keep = [], [], set()
        for r in rows:
            o = old.get(r["id"]) if r["id"] is not None else None
            if o is None:
                added.append({"line": r["_line"], "cells": [str(show_cell(r[f], t)) for _h, f, t in fields]})
                continue
            keep.add(r["id"])
            diffs = [{"col": h, "old": str(show_cell(o.get(f), t)), "new": str(show_cell(r[f], t))}
                     for h, f, t in fields if _norm(o.get(f), t) != _norm(r[f], t)]
            if diffs:
                changed.append({"id": r["id"], "line": r["_line"], "fields": diffs})
        removed = [{"id": i, "cells": [str(show_cell(o.get(f), t)) for _h, f, t in fields]}
                   for i, o in old.items() if i not in keep]
        res.append({"name": sp["name"], "headers": [h for h, _f, _t in fields], "total_old": len(old), "total_new": len(rows),
                    "added": added, "removed": removed, "changed": changed})
    return res


def _norm(v, typ):
    t = typ.split(":")[0]
    if t in ("money", "num"):
        return round(float(v or 0), 2)
    if t in ("int", "bool"):
        return int(v or 0)
    return "" if v is None else str(v)


@router.post("/api/reg/import/preview")
def import_preview(body: ImportIn, user: dict = Depends(R.require_reg_admin)):
    check_meta(body.meta)
    tables, errors = parse_workbook(body.sheets)
    if errors:
        return {"ok": False, "errors": errors, "more": len(errors) >= MAX_ERRORS}
    _cleanup_pending()
    token = secrets.token_urlsafe(16)
    _pending[token] = {"tables": tables, "version": R.data_version(), "user": user["id"], "at": time.time()}
    diff = diff_tables(tables)
    return {"ok": True, "token": token, "sheets": diff,
            "changes": sum(len(s["added"]) + len(s["removed"]) + len(s["changed"]) for s in diff)}


def _write_backup(label: str) -> str:
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    name = time.strftime("%Y%m%d-%H%M%S") + f"_{label}.json"
    path = BACKUP_DIR / name
    n = 1
    while path.exists():
        path = BACKUP_DIR / f"{time.strftime('%Y%m%d-%H%M%S')}-{n}_{label}.json"
        n += 1
    path.write_text(json.dumps({"format": FORMAT, "version": FORMAT_VERSION, "saved_at": R.fmt_dt(R.now()),
                                "tables": dump_tables()}, ensure_ascii=False), encoding="utf-8")
    for old in sorted(BACKUP_DIR.glob("*.json"))[:-KEEP_BACKUPS]:
        try:
            old.unlink()
        except OSError:
            pass
    return path.name


def _replace_all(c, tables: dict[str, list[dict]]) -> None:
    """整表替换（在写事务里调用）。rows 里的列名就是数据库列名，_line 这类以下划线开头的忽略"""
    for table, rows in tables.items():
        cols = {r["name"] for r in c.execute(f"PRAGMA table_info({table})").fetchall()}
        c.execute(f"DELETE FROM {table}")
        for r in rows:
            data = {k: v for k, v in r.items() if k in cols and not k.startswith("_") and v is not None}
            keys = list(data)
            c.execute(f"INSERT INTO {table} ({','.join(keys)}) VALUES ({','.join('?' * len(keys))})",
                      [data[k] for k in keys])


@router.post("/api/reg/import/apply")
def import_apply(body: ApplyIn, user: dict = Depends(R.require_reg_admin)):
    _cleanup_pending()
    p = _pending.get(body.token)
    if not p or p["user"] != user["id"]:
        raise HTTPException(410, "预览已过期，请重新选择文件导入")
    if R.data_version() != p["version"]:
        _pending.pop(body.token, None)
        raise HTTPException(409, "预览之后数据有变动（可能有人刚扫码登记），请重新选择文件，看过最新的对比再覆盖")
    # 不进 Excel 的列（提交时间、IP、归还前的位置等）：按编号从现有数据里接上；新行给默认值
    tables = {}
    now_ts = time.time()
    for sp in SHEETS:
        t = sp["table"]
        extra = list(sp.get("internal", [])) + (["created", "ip", "ua", "dev"] if t in RECORD_EXTRA else []) \
            + (["ret_ip", "ret_dev"] if t in ("reg_trips", "reg_archives") else [])
        old = {r["id"]: r for r in db(f"SELECT * FROM {t}")} if extra else {}
        rows = []
        for r in p["tables"][t]:
            r = dict(r)
            o = old.get(r["id"]) if r["id"] is not None else None
            for k in extra:
                r[k] = o[k] if o else ({"created": now_ts, "ip": "导入"}.get(k, ""))
            rows.append(r)
        tables[t] = rows
    backup = _write_backup("导入前")

    def go(c):
        _replace_all(c, tables)
        R.bump(c)
    db_txn(go)
    _pending.pop(body.token, None)
    counts = "、".join(f"{sp['name']} {len(tables[sp['table']])}" for sp in SHEETS)
    log_file_op(user, "导入登记台账", "登记看板", f"整表覆盖（{counts}），覆盖前的数据备份为 {backup}")
    return {"ok": True, "backup": backup}


# ---------- 备份 ----------

_BACKUP_RE = re.compile(r"^[\w\-]+\.json$")


@router.get("/api/reg/backups")
def backups(user: dict = Depends(R.require_manager)):
    if not BACKUP_DIR.is_dir():
        return []
    out = []
    for p in sorted(BACKUP_DIR.glob("*.json"), reverse=True):
        stem = p.stem
        label = stem.split("_", 1)[1] if "_" in stem else ""
        try:
            when = dt.datetime.strptime(stem[:15], "%Y%m%d-%H%M%S").strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            when = ""
        out.append({"name": p.name, "label": label, "time": when, "size": p.stat().st_size})
    return out


class RestoreIn(BaseModel):
    name: str


@router.post("/api/reg/backups/restore")
def restore(body: RestoreIn, user: dict = Depends(R.require_reg_admin)):
    if not _BACKUP_RE.match(body.name):
        raise HTTPException(400, "备份文件名不对")
    path = BACKUP_DIR / body.name
    if not path.is_file():
        raise HTTPException(404, "没有这份备份")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        tables = data["tables"]
        assert data.get("format") == FORMAT and set(tables) <= set(TABLES)
    except Exception:
        raise HTTPException(400, "备份文件损坏，不能恢复")
    current = _write_backup("恢复前")

    def go(c):
        _replace_all(c, {t: tables.get(t, []) for t in TABLES})
        R.bump(c)
    db_txn(go)
    log_file_op(user, "恢复登记备份", "登记看板", f"恢复到 {body.name}，恢复前的数据备份为 {current}")
    return {"ok": True, "backup": current}
