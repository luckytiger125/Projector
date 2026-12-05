"""扫码登记：车辆领用/归还、印章使用、物资领用、车辆加油、档案借阅/归还，以及登记看板。

- /api/reg/public/*：手机扫码页用，不要登录（同事不一定有账号）。写接口必须带 X-Reg: 1 请求头：
  别的网站能让浏览器带着表单乱提交，但加不上自定义请求头。
- 其余 /api/reg/*：看板用，要登录，且是管理员或管理员指定的“登记管理员”。
- Excel 导出导入、备份恢复在 registry_io.py。

时间都按台式机本地时间存成文本：日期 "2026-12-05"，时间点 "2026-12-05 10:20"。
车“外出”和档案“在借”都从记录推出来（有没有还没归还的那一行），不另存状态。
方案见 docs/plans/2026-12-registry.md。
"""
import datetime as dt
import re
import secrets
import time

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from store import current_user, db, db_txn, get_setting, is_admin, log_file_op, set_setting

router = APIRouter()

COMPANIES = ["城创公司", "城联公司"]
SEAL_KINDS = ["公章", "项目章"]
FUEL_NEEDS = ["不需要", "需要加油", "需要充电"]
SUPPLY_KINDS = ["领用", "补货", "调整"]
FUEL_KINDS = ["加油", "充值", "调整"]
BAN_KINDS = ["车辆", "档案"]
LOW_STOCK = 5            # 物资低于这个数标红
LOW_BALANCE = 500        # 油卡低于这个数提醒充值
CAR_LIMIT_H = 48         # 领车超过 48 小时算超时
CAR_BAN_DAYS = 3         # 超时归还停止领车 3 天
FIRST_ARCHIVE_YEAR = 2021

_db_schema = """
CREATE TABLE IF NOT EXISTS reg_cars (
    id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, plate TEXT UNIQUE, label TEXT, card TEXT,
    loc TEXT DEFAULT '', km TEXT DEFAULT '', fuel TEXT DEFAULT '', sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS reg_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT, card TEXT UNIQUE, label TEXT, plate TEXT DEFAULT '',
    balance REAL DEFAULT 0, sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS reg_supplies (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, stock INTEGER DEFAULT 0, expiry TEXT DEFAULT '',
    sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS reg_seals (
    id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT, name TEXT, sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS reg_depts (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, sort INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS reg_staff (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, dept TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS reg_trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT, plate TEXT, take_at TEXT, purpose TEXT, driver TEXT,
    return_at TEXT DEFAULT '', returner TEXT DEFAULT '', park_loc TEXT DEFAULT '', km TEXT DEFAULT '',
    fuel TEXT DEFAULT '', prev_loc TEXT DEFAULT '', prev_km TEXT DEFAULT '', prev_fuel TEXT DEFAULT '',
    voided INTEGER DEFAULT 0, created REAL, ip TEXT DEFAULT '', ua TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_reg_trips_plate ON reg_trips(plate, id);
CREATE TABLE IF NOT EXISTS reg_archives (
    id INTEGER PRIMARY KEY AUTOINCREMENT, borrow_date TEXT, borrower TEXT, dept TEXT, year INTEGER,
    title TEXT, reason TEXT, due_date TEXT, return_date TEXT DEFAULT '', returner TEXT DEFAULT '',
    return_dept TEXT DEFAULT '', voided INTEGER DEFAULT 0, created REAL, ip TEXT DEFAULT '', ua TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS reg_seal_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT, kind TEXT, seal TEXT DEFAULT '', use_date TEXT,
    use_time TEXT DEFAULT '', applicant TEXT DEFAULT '', content TEXT, copies INTEGER, approver TEXT, dept TEXT,
    handler TEXT, voided INTEGER DEFAULT 0, created REAL, ip TEXT DEFAULT '', ua TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS reg_supply_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, date TEXT, dept TEXT DEFAULT '', item TEXT, qty INTEGER,
    person TEXT, note TEXT DEFAULT '', batch TEXT DEFAULT '', voided INTEGER DEFAULT 0, created REAL,
    ip TEXT DEFAULT '', ua TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS reg_fuel_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, date TEXT, card TEXT, station TEXT DEFAULT '',
    liters REAL, amount REAL, before REAL, after REAL, person TEXT, note TEXT DEFAULT '',
    voided INTEGER DEFAULT 0, created REAL, ip TEXT DEFAULT '', ua TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_reg_fuel_card ON reg_fuel_logs(card, id);
CREATE TABLE IF NOT EXISTS reg_bans (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, kind TEXT, reason TEXT, until TEXT,
    lifted INTEGER DEFAULT 0, created REAL);
"""
db_txn(lambda c: c.executescript(_db_schema))


def _add_columns(c) -> None:
    """后加的列：dev 是手机标识（扫码页的 cookie），ret_* 是归还那一下的 IP 和手机标识。
    不登录就只能靠手填姓名，谁都能替别人填；有了这些，至少能查出是哪台手机领的、哪台手机还的。"""
    cols = [(t, "dev TEXT DEFAULT ''") for t in ("reg_trips", "reg_archives", "reg_seal_logs", "reg_supply_logs", "reg_fuel_logs")]
    cols += [(t, f"{col} TEXT DEFAULT ''") for t in ("reg_trips", "reg_archives") for col in ("ret_ip", "ret_dev")]
    have = {}
    for t, col in cols:
        if t not in have:
            have[t] = {r["name"] for r in c.execute(f"PRAGMA table_info({t})").fetchall()}
        if col.split()[0] not in have[t]:
            c.execute(f"ALTER TABLE {t} ADD COLUMN {col}")


db_txn(_add_columns)

# 《OA扫码》里给的初始数据。只在第一次启动时写入，之后以数据库为准（可以用 Excel 导入改）。
_SEED_CARS = [   # 车类型、车牌、用途（油卡表里的叫法）、卡号尾数
    ("商务车", "粤L0EF18", "公司-商务车（管理）", "0358"), ("SUV", "粤LT956A", "气象保障基地项目-SUV", "1125"),
    ("皮卡车", "粤LL6R08", "文创园项目-皮卡", "1124"), ("SUV", "粤L9KU92", "城中村项目-SUV", "2403"),
    ("皮卡车", "粤LK1U36", "城中村项目-皮卡", "2402"), ("SUV", "粤LF85626", "公司-SUV（管理）", "3589"),
    ("皮卡车", "粤LFE4999", "公司-皮卡（经营）", "0357"), ("皮卡车", "粤LF85676", "公司-皮卡（经营）", "0173"),
]
_SEED_CARDS = [  # 卡号尾数、用途、车牌
    ("0356", "主卡", ""), ("0357", "公司-皮卡（经营）", "粤LFE4999"), ("0358", "公司-商务车（管理）", "粤L0EF18"),
    ("0359", "私车公用", ""), ("0173", "公司-皮卡（经营）", "粤LF85676"), ("1124", "文创园项目-皮卡", "粤LL6R08"),
    ("1125", "气象保障基地项目-SUV", "粤LT956A"), ("2402", "城中村项目-皮卡", "粤LK1U36"),
    ("2403", "城中村项目-SUV", "粤L9KU92"), ("3589", "公司-SUV（管理）", "粤LF85626"),
]
_SEED_SUPPLIES = [("笔记本（管理层）", 20), ("笔记本（黑皮）", 3), ("笔记本（普通）", 20), ("红笔", 40),
                  ("黑字笔（0.5）", 40), ("黑字笔（0.38）", 1), ("铅笔", 50), ("橡皮擦", 15)]
_SEED_DEPTS = ["管理层", "财务管理部", "经营管理部", "综合管理部", "工程管理部", "成本合约部", "质安管理部"]


def seed() -> None:
    if get_setting("reg_seeded"):
        return

    def go(c):
        c.executemany("INSERT OR IGNORE INTO reg_cars (type, plate, label, card, sort) VALUES (?,?,?,?,?)",
                      [(*r, i) for i, r in enumerate(_SEED_CARS)])
        c.executemany("INSERT OR IGNORE INTO reg_cards (card, label, plate, sort) VALUES (?,?,?,?)",
                      [(*r, i) for i, r in enumerate(_SEED_CARDS)])
        c.executemany("INSERT OR IGNORE INTO reg_supplies (name, stock, sort) VALUES (?,?,?)",
                      [(*r, i) for i, r in enumerate(_SEED_SUPPLIES)])
        c.executemany("INSERT OR IGNORE INTO reg_depts (name, sort) VALUES (?,?)",
                      [(n, i) for i, n in enumerate(_SEED_DEPTS)])
    db_txn(go)
    set_setting("reg_seeded", True)


seed()


# ---------- 时间和文本 ----------

def now() -> dt.datetime:
    """现在（到分钟）。测试里替换这个函数来固定时间。"""
    return dt.datetime.now().replace(second=0, microsecond=0)


_DATE_RE = re.compile(r"^\s*(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?\s*$")
_TIME_RE = re.compile(r"^\s*(\d{1,2})\s*[:：]\s*(\d{2})(?:\s*[:：]\s*\d{2})?\s*$")


def parse_date(s, label="日期") -> dt.date:
    m = _DATE_RE.match(str(s or ""))
    try:
        if m:
            return dt.date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        pass
    raise HTTPException(400, f"{label}格式不对，要像 2026-12-05 这样")


def parse_time(s, label="时间") -> dt.time:
    m = _TIME_RE.match(str(s or ""))
    try:
        if m:
            return dt.time(int(m[1]), int(m[2]))
    except ValueError:
        pass
    raise HTTPException(400, f"{label}格式不对，要像 10:20 这样")


def parse_dt(s, label="时间") -> dt.datetime:
    """“2026-12-05 10:20”这种时间点"""
    parts = str(s or "").strip().replace("T", " ").split()
    if len(parts) != 2:
        raise HTTPException(400, f"{label}格式不对，要像 2026-12-05 10:20 这样")
    return dt.datetime.combine(parse_date(parts[0], label), parse_time(parts[1], label))


def fmt_d(d: dt.date) -> str:
    return d.strftime("%Y-%m-%d")


def fmt_dt(t: dt.datetime) -> str:
    return t.strftime("%Y-%m-%d %H:%M")


def add_month(d: dt.date) -> dt.date:
    """下个月的同一天；下个月没有这一天就取月底（1 月 31 日 → 2 月 28/29 日）"""
    y, m = (d.year + 1, 1) if d.month == 12 else (d.year, d.month + 1)
    for day in (d.day, 30, 29, 28):
        try:
            return dt.date(y, m, day)
        except ValueError:
            continue
    raise ValueError(d)


def clean_name(s, label="姓名") -> str:
    """姓名去掉所有空白（“王 敏”和“王敏”是同一个人）"""
    s = re.sub(r"\s+", "", str(s or ""))
    if not s:
        raise HTTPException(400, f"请填{label}")
    if len(s) > 20:
        raise HTTPException(400, f"{label}最多 20 个字")
    return s


def clean_text(s, label, limit=200, required=True) -> str:
    s = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", "", str(s or "")).strip()
    if required and not s:
        raise HTTPException(400, f"请填{label}")
    if len(s) > limit:
        raise HTTPException(400, f"{label}最多 {limit} 个字")
    return s


def not_future(d: dt.date, label: str) -> None:
    if d > now().date():
        raise HTTPException(400, f"{label}不能晚于今天")


def money(x) -> float:
    return round(float(x) + 0.0, 2)


DEV_COOKIE = "reg_dev"
_DEV_RE = re.compile(r"[A-Za-z0-9_-]{16,64}")


def _device(request: Request) -> str:
    dev = request.cookies.get(DEV_COOKIE, "")
    return dev if _DEV_RE.fullmatch(dev) else ""


def ensure_device(request: Request, response: Response) -> None:
    """扫码页一打开（取 public/state）就给这台手机发一个随机标识，之后每条登记都记下来。HttpOnly，页面脚本改不了；
    清了浏览器数据就换一个新的——只用来追查，不拿来拦人。"""
    dev = _device(request) or secrets.token_urlsafe(16)
    response.set_cookie(DEV_COOKIE, dev, max_age=5 * 365 * 86400, path="/", httponly=True, samesite="lax")


def _client(request: Request) -> tuple[str, str, str]:
    ip = request.client.host if request.client else ""
    return ip, (request.headers.get("user-agent") or "")[:200], _device(request)


def bump(c) -> None:
    """数据版本号 +1：导入预览之后有人改过数据，覆盖时就能发现。在写事务里调用。"""
    row = c.execute("SELECT value FROM settings WHERE key='reg_version'").fetchone()
    v = int(row["value"]) + 1 if row else 1
    c.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('reg_version', ?)", (str(v),))


def data_version() -> int:
    return int(get_setting("reg_version", 0) or 0)


# ---------- 禁用判断 ----------

def car_block(c, name: str) -> str:
    """这个人现在能不能领车；不能就返回原因"""
    lim = fmt_dt(now() - dt.timedelta(hours=CAR_LIMIT_H))
    r = c.execute("SELECT plate, take_at FROM reg_trips WHERE driver=? AND voided=0 AND return_at='' AND take_at<? "
                  "ORDER BY take_at LIMIT 1", (name, lim)).fetchone()
    if r:
        return f"你领用的 {r['plate']} 已超过 {CAR_LIMIT_H} 小时未归还，归还后 {CAR_BAN_DAYS} 天内不能领车。"
    b = c.execute("SELECT reason, until FROM reg_bans WHERE name=? AND kind='车辆' AND lifted=0 AND until>? "
                  "ORDER BY until DESC LIMIT 1", (name, fmt_dt(now()))).fetchone()
    if b:
        return f"{b['reason']}，{b['until']} 前不能领车。"
    return ""


def archive_block(c, name: str) -> str:
    today = fmt_d(now().date())
    r = c.execute("SELECT title, due_date FROM reg_archives WHERE borrower=? AND voided=0 AND return_date='' "
                  "AND due_date<? ORDER BY due_date LIMIT 1", (name, today)).fetchone()
    if r:
        return f"你借的《{r['title']}》已超过预计归还日期（{r['due_date']}），归还后一个月内不能再借阅。"
    b = c.execute("SELECT reason, until FROM reg_bans WHERE name=? AND kind='档案' AND lifted=0 AND until>? "
                  "ORDER BY until DESC LIMIT 1", (name, today)).fetchone()
    if b:
        return f"{b['reason']}，{b['until']} 前不能借阅档案。"
    return ""


class _Reader:
    """让禁用判断在只读连接上也能用（public/me 不需要拿写锁）"""
    def execute(self, sql, args=()):
        rows = db(sql, args)
        return _Rows(rows)


class _Rows:
    def __init__(self, rows):
        self.rows = rows

    def fetchone(self):
        return self.rows[0] if self.rows else None

    def fetchall(self):
        return self.rows


READ = _Reader()


# ---------- 给扫码页的数据 ----------

def _trip_view(t: dict) -> dict:
    take = parse_dt(t["take_at"])
    end = parse_dt(t["return_at"]) if t.get("return_at") else now()
    hours = max(0, int((end - take).total_seconds() // 3600))
    return {**{k: t[k] for k in ("id", "plate", "take_at", "purpose", "driver", "return_at", "returner",
                                 "park_loc", "km", "fuel", "voided", "created")},
            "hours": hours, "late": hours >= CAR_LIMIT_H,
            "due": fmt_dt(take + dt.timedelta(hours=CAR_LIMIT_H))}


def cars_view() -> list[dict]:
    cars = db("SELECT * FROM reg_cars ORDER BY sort, id")
    open_trips = {t["plate"]: t for t in db("SELECT * FROM reg_trips WHERE voided=0 AND return_at='' ORDER BY id")}
    last_ret = {r["plate"]: r["returner"] for r in db(
        "SELECT plate, returner FROM reg_trips WHERE id IN (SELECT MAX(id) FROM reg_trips WHERE voided=0 AND return_at<>'' "
        "GROUP BY plate)")}
    balances = {c["card"]: c["balance"] for c in db("SELECT card, balance FROM reg_cards")}
    out = []
    for c in cars:
        t = open_trips.get(c["plate"])
        out.append({k: c[k] for k in ("id", "type", "plate", "label", "card", "loc", "km", "fuel")} |
                   {"last_by": last_ret.get(c["plate"], ""), "out": _trip_view(t) if t else None,
                    "balance": balances.get(c["card"])})
    return out


def base_state() -> dict:
    seals = {co: [] for co in COMPANIES}
    for s in db("SELECT company, name FROM reg_seals ORDER BY sort, id"):
        seals.setdefault(s["company"], []).append(s["name"])
    n = now()
    return {
        "now": fmt_dt(n), "today": fmt_d(n.date()),
        "cars": cars_view(),
        "cards": [dict(r) | {"low": r["balance"] < LOW_BALANCE} for r in
                  db("SELECT id, card, label, plate, balance FROM reg_cards ORDER BY sort, id")],
        "supplies": [dict(r) | {"low": r["stock"] < LOW_STOCK} for r in
                     db("SELECT id, name, stock, expiry FROM reg_supplies ORDER BY sort, id")],
        "seals": seals, "companies": COMPANIES,
        "depts": [r["name"] for r in db("SELECT name FROM reg_depts ORDER BY sort, id")],
        "staff": [{"name": r["name"], "dept": r["dept"]} for r in db("SELECT name, dept FROM reg_staff ORDER BY id")],
        "years": list(range(FIRST_ARCHIVE_YEAR, n.year + 1)),
        "limits": {"low_stock": LOW_STOCK, "low_balance": LOW_BALANCE, "car_hours": CAR_LIMIT_H, "car_ban_days": CAR_BAN_DAYS},
    }


@router.get("/api/reg/public/state", dependencies=[Depends(ensure_device)])
def public_state():
    return base_state()


@router.get("/api/reg/public/me")
def public_me(name: str = ""):
    """扫码人自己的情况：没还的车、没还的档案、能不能领车 / 借档案"""
    try:
        name = clean_name(name)
    except HTTPException:
        return {"name": "", "trips": [], "borrows": [], "car_block": "", "archive_block": ""}
    trips = [_trip_view(t) for t in db("SELECT * FROM reg_trips WHERE driver=? AND voided=0 AND return_at='' ORDER BY id",
                                       (name,))]
    borrows = db("SELECT id, year, title, borrow_date, due_date FROM reg_archives WHERE borrower=? AND voided=0 "
                 "AND return_date='' ORDER BY borrow_date, id", (name,))
    return {"name": name, "trips": trips, "borrows": borrows,
            "car_block": car_block(READ, name), "archive_block": archive_block(READ, name)}


# ---------- 扫码登记（不要登录） ----------

def require_reg_header(request: Request) -> None:
    if request.headers.get("x-reg") != "1":
        raise HTTPException(400, "请从扫码登记页面提交")


class CarTake(BaseModel):
    plate: str
    date: str
    time: str
    purpose: str
    driver: str


class CarReturn(BaseModel):
    trip_id: int
    date: str
    time: str
    loc: str
    km: str
    fuel: str
    returner: str


class SealIn(BaseModel):
    company: str
    kind: str
    seal: str = ""
    use_date: str
    use_time: str = ""
    applicant: str = ""
    content: str
    copies: int
    approver: str
    dept: str
    handler: str


class SupplyItem(BaseModel):
    item: str
    qty: int


class SupplyIn(BaseModel):
    dept: str
    date: str
    items: list[SupplyItem]
    person: str


class FuelIn(BaseModel):
    card: str
    date: str
    station: str
    liters: float
    amount: float
    driver: str


class BorrowIn(BaseModel):
    date: str
    borrower: str
    dept: str
    year: int
    title: str
    reason: str
    due: str


class ReturnIn(BaseModel):
    ids: list[int]
    date: str
    returner: str
    dept: str


def _dept(c, name: str) -> str:
    name = clean_text(name, "部门", 20)
    if not c.execute("SELECT 1 FROM reg_depts WHERE name=?", (name,)).fetchone():
        raise HTTPException(400, f"没有“{name}”这个部门")
    return name


@router.post("/api/reg/public/car/take", dependencies=[Depends(require_reg_header)])
def car_take(body: CarTake, request: Request):
    driver = clean_name(body.driver, "用车人")
    purpose = clean_text(body.purpose, "用车事由/目的地", 100)
    take = dt.datetime.combine(parse_date(body.date, "日期"), parse_time(body.time, "起始时间"))
    not_future(take.date(), "日期")
    if take > now() + dt.timedelta(minutes=30):
        raise HTTPException(400, "起始时间不能晚于现在")
    ip, ua, dev = _client(request)

    def go(c):
        car = c.execute("SELECT * FROM reg_cars WHERE plate=?", (body.plate,)).fetchone()
        if not car:
            raise HTTPException(400, "没有这辆车")
        busy = c.execute("SELECT driver FROM reg_trips WHERE plate=? AND voided=0 AND return_at=''", (body.plate,)).fetchone()
        if busy:
            raise HTTPException(409, f"{body.plate} 已被 {busy['driver']} 领用，还没归还")
        if why := car_block(c, driver):
            raise HTTPException(403, why)
        cur = c.execute("INSERT INTO reg_trips (plate, take_at, purpose, driver, created, ip, ua, dev) VALUES (?,?,?,?,?,?,?,?)",
                        (body.plate, fmt_dt(take), purpose, driver, time.time(), ip, ua, dev))
        bump(c)
        return cur.lastrowid
    tid = db_txn(go)
    return {"ok": True, "id": tid, "plate": body.plate, "take_at": fmt_dt(take),
            "due": fmt_dt(take + dt.timedelta(hours=CAR_LIMIT_H))}


@router.post("/api/reg/public/car/return", dependencies=[Depends(require_reg_header)])
def car_return(body: CarReturn, request: Request):
    returner = clean_name(body.returner, "归还人")
    loc = clean_text(body.loc, "车辆停放位置", 60)
    km = clean_text(body.km, "剩余公里数/电量", 30)
    if body.fuel not in FUEL_NEEDS:
        raise HTTPException(400, "请选是否需要加油/充电")
    ret = dt.datetime.combine(parse_date(body.date, "归还日期"), parse_time(body.time, "归还时间"))
    if ret > now() + dt.timedelta(minutes=30):
        raise HTTPException(400, "归还时间不能晚于现在")
    ip, _ua, dev = _client(request)

    def go(c):
        t = c.execute("SELECT * FROM reg_trips WHERE id=? AND voided=0", (body.trip_id,)).fetchone()
        if not t:
            raise HTTPException(404, "没有这条领用记录")
        if t["return_at"]:
            raise HTTPException(409, f"{t['plate']} 已经归还过了")
        take = parse_dt(t["take_at"])
        if ret < take:
            raise HTTPException(400, f"归还时间不能早于领用时间（{t['take_at']}）")
        car = c.execute("SELECT * FROM reg_cars WHERE plate=?", (t["plate"],)).fetchone()
        c.execute("UPDATE reg_trips SET return_at=?, returner=?, park_loc=?, km=?, fuel=?, prev_loc=?, prev_km=?, prev_fuel=?, "
                  "ret_ip=?, ret_dev=? WHERE id=?", (fmt_dt(ret), returner, loc, km, body.fuel,
                                 car["loc"] if car else "", car["km"] if car else "", car["fuel"] if car else "",
                                 ip, dev, t["id"]))
        c.execute("UPDATE reg_cars SET loc=?, km=?, fuel=? WHERE plate=?", (loc, km, body.fuel, t["plate"]))
        hours = (ret - take).total_seconds() / 3600
        ban = ""
        if hours > CAR_LIMIT_H:
            ban = fmt_dt(ret + dt.timedelta(days=CAR_BAN_DAYS))
            over = int(hours - CAR_LIMIT_H) or 1
            c.execute("INSERT INTO reg_bans (name, kind, reason, until, created) VALUES (?,?,?,?,?)",
                      (t["driver"], "车辆", f"{t['plate']} 超时 {over} 小时归还", ban, time.time()))
        bump(c)
        return {"plate": t["plate"], "driver": t["driver"], "late_hours": max(0, int(hours - CAR_LIMIT_H)) if ban else 0,
                "ban_until": ban}
    out = db_txn(go)
    return {"ok": True, "return_at": fmt_dt(ret), **out}


@router.post("/api/reg/public/seal", dependencies=[Depends(require_reg_header)])
def seal_use(body: SealIn, request: Request):
    if body.company not in COMPANIES:
        raise HTTPException(400, "请选公司")
    if body.kind not in SEAL_KINDS:
        raise HTTPException(400, "请选印章类型")
    d = parse_date(body.use_date, "用印日期")
    not_future(d, "用印日期")
    use_time = fmt_t(parse_time(body.use_time, "用印时间")) if body.kind == "项目章" else ""
    applicant = clean_name(body.applicant, "申请人") if body.kind == "公章" else ""
    content = clean_text(body.content, "用印内容", 200)
    if not 1 <= body.copies <= 999:
        raise HTTPException(400, "份数要在 1 到 999 之间")
    approver = clean_name(body.approver, "批准人")
    handler = clean_name(body.handler, "经办人")
    ip, ua, dev = _client(request)

    def go(c):
        dept = _dept(c, body.dept)
        seal = ""
        if body.kind == "项目章":
            seal = clean_text(body.seal, "项目章名称", 40)
            if not c.execute("SELECT 1 FROM reg_seals WHERE company=? AND name=?", (body.company, seal)).fetchone():
                raise HTTPException(400, f"{body.company}没有“{seal}”这枚项目章")
        cur = c.execute("INSERT INTO reg_seal_logs (company, kind, seal, use_date, use_time, applicant, content, copies, "
                        "approver, dept, handler, created, ip, ua, dev) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (body.company, body.kind, seal, fmt_d(d), use_time, applicant, content, body.copies,
                         approver, dept, handler, time.time(), ip, ua, dev))
        bump(c)
        return cur.lastrowid
    return {"ok": True, "id": db_txn(go)}


def fmt_t(t: dt.time) -> str:
    return t.strftime("%H:%M")


@router.post("/api/reg/public/supply", dependencies=[Depends(require_reg_header)])
def supply_take(body: SupplyIn, request: Request):
    person = clean_name(body.person, "领用人")
    d = parse_date(body.date, "领用日期")
    not_future(d, "领用日期")
    want: dict[str, int] = {}
    for it in body.items:
        if not it.item:
            continue
        if not 1 <= it.qty <= 9999:
            raise HTTPException(400, f"{it.item} 的数量要大于 0")
        want[it.item] = want.get(it.item, 0) + it.qty
    if not want:
        raise HTTPException(400, "请选要领用的物资")
    ip, ua, dev = _client(request)
    batch = secrets.token_hex(6)

    def go(c):
        dept = _dept(c, body.dept)
        left = {}
        for name, qty in want.items():
            s = c.execute("SELECT stock FROM reg_supplies WHERE name=?", (name,)).fetchone()
            if not s:
                raise HTTPException(400, f"没有“{name}”这种物资")
            if qty > s["stock"]:
                raise HTTPException(409, f"{name} 只剩 {s['stock']}，不够领 {qty}")
            left[name] = s["stock"] - qty
        for name, qty in want.items():
            c.execute("UPDATE reg_supplies SET stock=stock-? WHERE name=?", (qty, name))
            c.execute("INSERT INTO reg_supply_logs (kind, date, dept, item, qty, person, batch, created, ip, ua, dev) "
                      "VALUES ('领用',?,?,?,?,?,?,?,?,?,?)", (fmt_d(d), dept, name, qty, person, batch, time.time(), ip, ua, dev))
        bump(c)
        return left
    left = db_txn(go)
    return {"ok": True, "left": left, "low": [n for n, v in left.items() if v < LOW_STOCK]}


@router.post("/api/reg/public/fuel", dependencies=[Depends(require_reg_header)])
def fuel_add(body: FuelIn, request: Request):
    driver = clean_name(body.driver, "驾驶员")
    station = clean_text(body.station, "加油站地点", 40)
    d = parse_date(body.date, "加油日期")
    not_future(d, "加油日期")
    if not 0 < body.amount <= 100000:
        raise HTTPException(400, "加油金额要大于 0")
    if not 0 < body.liters <= 2000:
        raise HTTPException(400, "加油量要大于 0")
    ip, ua, dev = _client(request)

    def go(c):
        card = c.execute("SELECT * FROM reg_cards WHERE card=?", (body.card,)).fetchone()
        if not card:
            raise HTTPException(400, "没有这张油卡")
        before = money(card["balance"])
        after = money(before - body.amount)
        c.execute("UPDATE reg_cards SET balance=? WHERE card=?", (after, body.card))
        c.execute("INSERT INTO reg_fuel_logs (kind, date, card, station, liters, amount, before, after, person, created, ip, ua, dev) "
                  "VALUES ('加油',?,?,?,?,?,?,?,?,?,?,?,?)",
                  (fmt_d(d), body.card, station, round(body.liters, 2), money(body.amount), before, after, driver,
                   time.time(), ip, ua, dev))
        bump(c)
        return before, after
    before, after = db_txn(go)
    return {"ok": True, "before": before, "after": after, "negative": after < 0, "low": after < LOW_BALANCE}


@router.post("/api/reg/public/archive/borrow", dependencies=[Depends(require_reg_header)])
def archive_borrow(body: BorrowIn, request: Request):
    borrower = clean_name(body.borrower, "借阅人")
    d = parse_date(body.date, "借阅日期")
    not_future(d, "借阅日期")
    due = parse_date(body.due, "预计归还时间")
    if due < d:
        raise HTTPException(400, "预计归还时间不能早于借阅日期")
    if due > add_month(d):
        raise HTTPException(400, f"预计归还时间最长 1 个月，最晚 {fmt_d(add_month(d))}")
    if not FIRST_ARCHIVE_YEAR <= body.year <= now().year:
        raise HTTPException(400, "档案年份不对")
    title = clean_text(body.title, "借阅题名/档号", 100)
    reason = clean_text(body.reason, "借阅事由", 100)
    ip, ua, dev = _client(request)

    def go(c):
        dept = _dept(c, body.dept)
        if why := archive_block(c, borrower):
            raise HTTPException(403, why)
        cur = c.execute("INSERT INTO reg_archives (borrow_date, borrower, dept, year, title, reason, due_date, created, ip, ua, dev) "
                        "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                        (fmt_d(d), borrower, dept, body.year, title, reason, fmt_d(due), time.time(), ip, ua, dev))
        bump(c)
        return cur.lastrowid
    return {"ok": True, "id": db_txn(go), "due": fmt_d(due)}


@router.post("/api/reg/public/archive/return", dependencies=[Depends(require_reg_header)])
def archive_return(body: ReturnIn, request: Request):
    returner = clean_name(body.returner, "归还人")
    d = parse_date(body.date, "归还日期")
    not_future(d, "归还日期")
    if not body.ids:
        raise HTTPException(400, "请选要归还的档案")
    ip, _ua, dev = _client(request)

    def go(c):
        dept = _dept(c, body.dept)
        done, bans = [], []
        for i in dict.fromkeys(body.ids):
            a = c.execute("SELECT * FROM reg_archives WHERE id=? AND voided=0", (i,)).fetchone()
            if not a:
                raise HTTPException(404, "没有这条借阅记录")
            if a["return_date"]:
                raise HTTPException(409, f"《{a['title']}》已经归还过了")
            if fmt_d(d) < a["borrow_date"]:
                raise HTTPException(400, f"归还日期不能早于借阅日期（{a['borrow_date']}）")
            c.execute("UPDATE reg_archives SET return_date=?, returner=?, return_dept=?, ret_ip=?, ret_dev=? WHERE id=?",
                      (fmt_d(d), returner, dept, ip, dev, i))
            if fmt_d(d) > a["due_date"]:
                late = (d - parse_date(a["due_date"])).days
                until = fmt_d(add_month(d))
                c.execute("INSERT INTO reg_bans (name, kind, reason, until, created) VALUES (?,?,?,?,?)",
                          (a["borrower"], "档案", f"《{a['title']}》逾期 {late} 天归还", until, time.time()))
                bans.append({"name": a["borrower"], "title": a["title"], "late_days": late, "until": until})
            done.append({"id": i, "title": a["title"]})
        bump(c)
        return done, bans
    done, bans = db_txn(go)
    return {"ok": True, "returned": done, "bans": bans}


# ---------- 看板（要登录） ----------

def is_manager(user: dict) -> bool:
    return is_admin(user) or user.get("id") in (get_setting("reg_managers", []) or [])


def require_manager(user: dict = Depends(current_user)) -> dict:
    if not is_manager(user):
        raise HTTPException(403, "需要登记管理员权限，请找管理员开通")
    return user


def require_reg_admin(user: dict = Depends(current_user)) -> dict:
    if user.get("role") != "admin":
        raise HTTPException(403, "只有管理员能做这一步")
    return user


@router.get("/api/reg/access")
def access(user: dict = Depends(current_user)):
    return {"manager": is_manager(user), "admin": user.get("role") == "admin"}


def _month_range(start: str, end: str) -> tuple[str, str]:
    today = now().date()
    s = parse_date(start, "开始日期") if start else today.replace(day=1)
    e = parse_date(end, "结束日期") if end else today
    if e < s:
        s, e = e, s
    return fmt_d(s), fmt_d(e)


def _fuel_chain(rows: list[dict]) -> None:
    """同一张卡相邻两笔：这一笔的“前”应等于上一笔的“后”。对不上的标 gap=True（rows 按 id 升序）"""
    last: dict[str, float] = {}
    for r in rows:
        if r["voided"]:
            continue
        prev = last.get(r["card"])
        r["gap"] = prev is not None and abs(prev - r["before"]) > 0.005
        last[r["card"]] = r["after"]


@router.get("/api/reg/dash")
def dash(start: str = "", end: str = "", user: dict = Depends(require_manager)):
    s, e = _month_range(start, end)
    e_next = fmt_d(parse_date(e) + dt.timedelta(days=1))
    st = base_state()
    trips = [_trip_view(t) for t in db(
        "SELECT * FROM reg_trips WHERE (take_at>=? AND take_at<?) OR (return_at>=? AND return_at<?) OR "
        "(return_at='' AND voided=0) ORDER BY take_at DESC, id DESC", (s, e_next, s, e_next))]
    today = fmt_d(now().date())
    archives = db("SELECT * FROM reg_archives WHERE (borrow_date BETWEEN ? AND ?) OR (return_date BETWEEN ? AND ?) OR "
                  "(return_date='' AND voided=0) ORDER BY borrow_date DESC, id DESC", (s, e, s, e))
    for a in archives:
        a["late_days"] = (parse_date(today) - parse_date(a["due_date"])).days \
            if not a["return_date"] and not a["voided"] and a["due_date"] < today else 0
    seals = db("SELECT * FROM reg_seal_logs WHERE use_date BETWEEN ? AND ? ORDER BY use_date DESC, use_time DESC, id DESC", (s, e))
    supply = db("SELECT * FROM reg_supply_logs WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC", (s, e))
    fuel_all = db("SELECT * FROM reg_fuel_logs ORDER BY id")
    _fuel_chain(fuel_all)
    fuel = sorted([r for r in fuel_all if s <= r["date"] <= e], key=lambda r: (r["date"], r["id"]), reverse=True)
    n = fmt_dt(now())
    bans = db("SELECT * FROM reg_bans WHERE lifted=0 AND ((kind='车辆' AND until>?) OR (kind='档案' AND until>?)) "
              "ORDER BY until DESC", (n, today))
    for t in trips:
        if t["late"] and not t["return_at"] and not t["voided"]:
            bans.insert(0, {"id": 0, "name": t["driver"], "kind": "车辆", "reason": f"{t['plate']} 超时未归还",
                            "until": "归还后 3 天", "live": True})
    for a in archives:
        if a["late_days"]:
            bans.insert(0, {"id": 0, "name": a["borrower"], "kind": "档案", "reason": f"《{a['title']}》逾期未归还",
                            "until": "归还后 1 个月", "live": True})
    # 每张卡、每辆车的最近一笔有效记录：看板上只有这些能作废
    last_fuel = {r["card"]: r["id"] for r in fuel_all if not r["voided"]}
    last_trip = {r["plate"]: r["id"] for r in db("SELECT plate, MAX(id) AS id FROM reg_trips WHERE voided=0 GROUP BY plate")}
    return {**st, "range": {"start": s, "end": e}, "trips": trips, "archives": archives, "seal_logs": seals,
            "supply_logs": supply, "fuel_logs": fuel, "bans": bans,
            "voidable": {"fuel": list(last_fuel.values()), "trip": list(last_trip.values())},
            "version": data_version(), "admin": user.get("role") == "admin"}


class VoidIn(BaseModel):
    table: str
    id: int


@router.post("/api/reg/void")
def void(body: VoidIn, user: dict = Depends(require_manager)):
    """作废一条记录（不删行）。物资退回库存；加油/用车只能从最近一笔往回作废。"""
    def go(c):
        if body.table == "seal":
            r = c.execute("SELECT * FROM reg_seal_logs WHERE id=? AND voided=0", (body.id,)).fetchone()
            if not r:
                raise HTTPException(404, "没有这条记录，或已经作废了")
            c.execute("UPDATE reg_seal_logs SET voided=1 WHERE id=?", (body.id,))
            desc = f"印章 {r['company']} {r['seal'] or '公司公章'} {r['use_date']}"
        elif body.table == "archive":
            r = c.execute("SELECT * FROM reg_archives WHERE id=? AND voided=0", (body.id,)).fetchone()
            if not r:
                raise HTTPException(404, "没有这条记录，或已经作废了")
            c.execute("UPDATE reg_archives SET voided=1 WHERE id=?", (body.id,))
            desc = f"档案 {r['borrower']}《{r['title']}》"
        elif body.table == "supply":
            r = c.execute("SELECT * FROM reg_supply_logs WHERE id=? AND voided=0", (body.id,)).fetchone()
            if not r:
                raise HTTPException(404, "没有这条记录，或已经作废了")
            back = r["qty"] if r["kind"] == "领用" else -r["qty"]
            s = c.execute("SELECT stock FROM reg_supplies WHERE name=?", (r["item"],)).fetchone()
            if s and s["stock"] + back < 0:
                raise HTTPException(409, f"作废后 {r['item']} 库存会变成负数，请先核对库存")
            c.execute("UPDATE reg_supplies SET stock=stock+? WHERE name=?", (back, r["item"]))
            c.execute("UPDATE reg_supply_logs SET voided=1 WHERE id=?", (body.id,))
            desc = f"物资{r['kind']} {r['item']} × {r['qty']}"
        elif body.table == "fuel":
            r = c.execute("SELECT * FROM reg_fuel_logs WHERE id=? AND voided=0", (body.id,)).fetchone()
            if not r:
                raise HTTPException(404, "没有这条记录，或已经作废了")
            last = c.execute("SELECT MAX(id) AS id FROM reg_fuel_logs WHERE card=? AND voided=0", (r["card"],)).fetchone()
            if last["id"] != r["id"]:
                raise HTTPException(409, f"卡 {r['card']} 后面还有记录，要从最近的一笔开始作废")
            c.execute("UPDATE reg_cards SET balance=? WHERE card=?", (r["before"], r["card"]))
            c.execute("UPDATE reg_fuel_logs SET voided=1 WHERE id=?", (body.id,))
            desc = f"油卡{r['kind']} 卡 {r['card']} {r['amount']:.2f} 元"
        elif body.table == "trip":
            r = c.execute("SELECT * FROM reg_trips WHERE id=? AND voided=0", (body.id,)).fetchone()
            if not r:
                raise HTTPException(404, "没有这条记录，或已经作废了")
            last = c.execute("SELECT MAX(id) AS id FROM reg_trips WHERE plate=? AND voided=0", (r["plate"],)).fetchone()
            if last["id"] != r["id"]:
                raise HTTPException(409, f"{r['plate']} 后面还有用车记录，要从最近的一次开始作废")
            if r["return_at"]:
                c.execute("UPDATE reg_cars SET loc=?, km=?, fuel=? WHERE plate=?",
                          (r["prev_loc"], r["prev_km"], r["prev_fuel"], r["plate"]))
            c.execute("UPDATE reg_trips SET voided=1 WHERE id=?", (body.id,))
            desc = f"用车 {r['plate']} {r['driver']} {r['take_at']}"
        else:
            raise HTTPException(400, "不认识的记录类型")
        bump(c)
        return desc
    desc = db_txn(go)
    log_file_op(user, "登记作废", "登记看板", desc)
    return {"ok": True}


class RestockIn(BaseModel):
    item: str
    qty: int
    kind: str = "补货"     # 补货：qty>0；调整（盘点）：qty 可正可负，要写原因
    note: str = ""
    create: bool = False


@router.post("/api/reg/restock")
def restock(body: RestockIn, user: dict = Depends(require_manager)):
    """补货（qty>0）或盘点调整（qty 可正可负，必须写备注）；create=True 时没有这种物资就新建"""
    name = clean_text(body.item, "物资名称", 40)
    note = clean_text(body.note, "备注", 100, required=False)
    if body.qty == 0 or abs(body.qty) > 99999:
        raise HTTPException(400, "数量不对")
    kind = body.kind
    if kind not in ("补货", "调整"):
        raise HTTPException(400, "类型只能是补货或调整")
    if kind == "补货" and body.qty < 0:
        raise HTTPException(400, "补货数量要大于 0；要减少库存请用“盘点调整”")
    if kind == "调整" and not note:
        raise HTTPException(400, "盘点调整要写原因（比如：盘点少了 2 个）")
    who = user.get("display_name") or user.get("username") or "管理员"

    def go(c):
        s = c.execute("SELECT stock FROM reg_supplies WHERE name=?", (name,)).fetchone()
        if not s:
            if not body.create:
                raise HTTPException(404, f"没有“{name}”这种物资")
            if body.qty < 0:
                raise HTTPException(400, "新物资的数量要大于 0")
            sort = c.execute("SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM reg_supplies").fetchone()["n"]
            c.execute("INSERT INTO reg_supplies (name, stock, sort) VALUES (?,?,?)", (name, 0, sort))
            s = {"stock": 0}
        if s["stock"] + body.qty < 0:
            raise HTTPException(409, f"{name} 只有 {s['stock']}，不能减 {-body.qty}")
        c.execute("UPDATE reg_supplies SET stock=stock+? WHERE name=?", (body.qty, name))
        c.execute("INSERT INTO reg_supply_logs (kind, date, item, qty, person, note, created, ip) VALUES (?,?,?,?,?,?,?,?)",
                  (kind, fmt_d(now().date()), name, body.qty, who, note, time.time(), "看板"))
        bump(c)
        return s["stock"] + body.qty
    left = db_txn(go)
    log_file_op(user, "物资" + kind, "登记看板", f"{name} {body.qty:+d}，现有 {left}" + (f"（{note}）" if note else ""))
    return {"ok": True, "stock": left}


class Alloc(BaseModel):
    card: str
    amount: float


class TopupIn(BaseModel):
    allocs: list[Alloc]
    note: str = ""


@router.post("/api/reg/topup")
def topup(body: TopupIn, user: dict = Depends(require_manager)):
    """充值分配：把一笔充值分到各张卡上，每张卡记一笔“充值”"""
    note = clean_text(body.note, "备注", 100, required=False)
    allocs = [a for a in body.allocs if a.amount]
    if not allocs:
        raise HTTPException(400, "请填要分配的金额")
    if any(a.amount < 0 or a.amount > 1000000 for a in allocs):
        raise HTTPException(400, "分配金额要大于 0")
    who = user.get("display_name") or user.get("username") or "管理员"

    def go(c):
        out = []
        for a in allocs:
            card = c.execute("SELECT balance FROM reg_cards WHERE card=?", (a.card,)).fetchone()
            if not card:
                raise HTTPException(400, f"没有卡 {a.card}")
            before = money(card["balance"])
            after = money(before + a.amount)
            c.execute("UPDATE reg_cards SET balance=? WHERE card=?", (after, a.card))
            c.execute("INSERT INTO reg_fuel_logs (kind, date, card, liters, amount, before, after, person, note, created, ip) "
                      "VALUES ('充值',?,?,0,?,?,?,?,?,?,?)",
                      (fmt_d(now().date()), a.card, money(a.amount), before, after, who, note, time.time(), "看板"))
            out.append({"card": a.card, "after": after})
        bump(c)
        return out
    out = db_txn(go)
    total = sum(a.amount for a in allocs)
    log_file_op(user, "油卡充值", "登记看板", f"分配 {total:.2f} 元：" + "、".join(f"{a.card} +{a.amount:.2f}" for a in allocs))
    return {"ok": True, "cards": out}


class AdjustIn(BaseModel):
    card: str
    balance: float
    note: str


@router.post("/api/reg/adjust-balance")
def adjust_balance(body: AdjustIn, user: dict = Depends(require_manager)):
    """把油卡余额改成实际数（系统外充值没录、对账发现差额），记一笔“调整”"""
    note = clean_text(body.note, "调整原因", 100)
    who = user.get("display_name") or user.get("username") or "管理员"

    def go(c):
        card = c.execute("SELECT balance FROM reg_cards WHERE card=?", (body.card,)).fetchone()
        if not card:
            raise HTTPException(400, f"没有卡 {body.card}")
        before, after = money(card["balance"]), money(body.balance)
        c.execute("UPDATE reg_cards SET balance=? WHERE card=?", (after, body.card))
        c.execute("INSERT INTO reg_fuel_logs (kind, date, card, liters, amount, before, after, person, note, created, ip) "
                  "VALUES ('调整',?,?,0,?,?,?,?,?,?,?)",
                  (fmt_d(now().date()), body.card, money(after - before), before, after, who, note, time.time(), "看板"))
        bump(c)
        return before, after
    before, after = db_txn(go)
    log_file_op(user, "油卡余额调整", "登记看板", f"卡 {body.card}：{before:.2f} → {after:.2f}（{note}）")
    return {"ok": True, "balance": after}


class UnbanIn(BaseModel):
    id: int


@router.post("/api/reg/unban")
def unban(body: UnbanIn, user: dict = Depends(require_manager)):
    def go(c):
        b = c.execute("SELECT * FROM reg_bans WHERE id=? AND lifted=0", (body.id,)).fetchone()
        if not b:
            raise HTTPException(404, "没有这条禁用记录，或已经解除了")
        c.execute("UPDATE reg_bans SET lifted=1 WHERE id=?", (body.id,))
        bump(c)
        return b
    b = db_txn(go)
    log_file_op(user, "解除禁用", "登记看板", f"{b['name']}（{b['kind']}）：{b['reason']}")
    return {"ok": True}


class ManagersIn(BaseModel):
    ids: list[int]


@router.get("/api/reg/managers")
def managers(user: dict = Depends(require_reg_admin)):
    ids = get_setting("reg_managers", []) or []
    users = db("SELECT id, username, display_name, role, disabled FROM users WHERE role IN ('admin','user') ORDER BY id")
    return {"ids": ids, "users": users}


@router.put("/api/reg/managers")
def set_managers(body: ManagersIn, user: dict = Depends(require_reg_admin)):
    valid = {r["id"] for r in db("SELECT id FROM users")}
    ids = sorted({i for i in body.ids if i in valid})
    set_setting("reg_managers", ids)
    log_file_op(user, "登记管理员", "登记看板", "、".join(str(i) for i in ids) or "（清空）")
    return {"ok": True, "ids": ids}
