"""扫码登记：五张表的规则、看板权限、作废、充值补货、Excel 导入（对比、二次确认、覆盖、备份恢复）。"""
import datetime as dt
import shutil
import threading

import pytest
from fastapi.testclient import TestClient

import registry as R
import registry_io as IO
import server
import store

client = TestClient(server.app)
H = {"X-Reg": "1"}
NOW = dt.datetime(2026, 12, 5, 10, 0)


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    """每个用例：清空登记表、重新预置文档里的初始数据、把“现在”固定在 2026-12-05 10:00。"""
    def wipe():
        for t in IO.TABLES:
            store.db(f"DELETE FROM {t}")
        store.db("DELETE FROM settings WHERE key IN ('reg_seeded','reg_version','reg_managers')")
        store.db("DELETE FROM file_ops")
        IO._pending.clear()
        shutil.rmtree(IO.BACKUP_DIR, ignore_errors=True)
    wipe()
    R.seed()
    clock = {"t": NOW}
    monkeypatch.setattr(R, "now", lambda: clock["t"])
    yield clock
    wipe()


@pytest.fixture
def admin(make_user):
    return make_user("boss", role="admin")


def pub(path, body):
    return client.post("/api/reg/public/" + path, json=body, headers=H)


def take(plate="粤LL6R08", driver="王敏", date="2026-12-05", time="09:00"):
    return pub("car/take", {"plate": plate, "date": date, "time": time, "purpose": "城中村项目踏勘", "driver": driver})


def open_trip(plate):
    return next(c for c in client.get("/api/reg/public/state").json()["cars"] if c["plate"] == plate)["out"]


# ---------- 扫码页 ----------

def test_seeded_state():
    s = client.get("/api/reg/public/state").json()
    assert [c["plate"] for c in s["cars"]][:2] == ["粤L0EF18", "粤LT956A"]
    assert len(s["cards"]) == 10 and {c["card"] for c in s["cards"]} >= {"0356", "0359", "0173"}
    low = {x["name"] for x in s["supplies"] if x["low"]}
    assert low == {"笔记本（黑皮）", "黑字笔（0.38）"}
    assert "综合管理部" in s["depts"] and s["years"] == [2021, 2022, 2023, 2024, 2025, 2026]


def test_public_write_needs_header():
    r = client.post("/api/reg/public/car/take", json={"plate": "粤LL6R08", "date": "2026-12-05", "time": "09:00",
                                                      "purpose": "x", "driver": "王敏"})
    assert r.status_code == 400 and "扫码" in r.json()["detail"]


def test_car_take_and_return():
    r = take()
    assert r.status_code == 200, r.text
    assert r.json()["due"] == "2026-12-07 09:00"
    t = open_trip("粤LL6R08")
    assert t["driver"] == "王敏" and not t["late"]
    assert take(driver="李强").status_code == 409            # 外出中的车不能领
    me = client.get("/api/reg/public/me", params={"name": "王 敏"}).json()   # 姓名里的空格去掉
    assert [x["plate"] for x in me["trips"]] == ["粤LL6R08"]
    r = pub("car/return", {"trip_id": t["id"], "date": "2026-12-05", "time": "09:50", "loc": "公司地下车库 B2-17",
                           "km": "320 km", "fuel": "需要加油", "returner": "王敏"})
    assert r.status_code == 200, r.text
    assert r.json()["ban_until"] == ""
    car = next(c for c in client.get("/api/reg/public/state").json()["cars"] if c["plate"] == "粤LL6R08")
    assert car["out"] is None and car["loc"] == "公司地下车库 B2-17" and car["fuel"] == "需要加油" and car["last_by"] == "王敏"


def test_car_rejects_future_and_bad_return():
    assert take(date="2026-12-06").status_code == 400
    assert take(time="12:00").status_code == 400             # 晚于现在
    take()
    t = open_trip("粤LL6R08")
    r = pub("car/return", {"trip_id": t["id"], "date": "2026-12-05", "time": "08:00", "loc": "x", "km": "1",
                           "fuel": "不需要", "returner": "王敏"})
    assert r.status_code == 400 and "早于" in r.json()["detail"]


def test_car_overdue_blocks_and_ban(fresh, admin):
    assert take(plate="粤LT956A", driver="李强", date="2026-12-03", time="06:00").status_code == 200
    # 超过 48 小时没还：不能再领别的车
    r = take(plate="粤LL6R08", driver="李强")
    assert r.status_code == 403 and "48 小时" in r.json()["detail"]
    t = open_trip("粤LT956A")
    assert t["late"] and t["hours"] == 52
    r = pub("car/return", {"trip_id": t["id"], "date": "2026-12-05", "time": "10:00", "loc": "项目部", "km": "200 km",
                           "fuel": "不需要", "returner": "李强"})
    assert r.json()["ban_until"] == "2026-12-08 10:00" and r.json()["late_hours"] == 4
    r = take(plate="粤LL6R08", driver="李强")
    assert r.status_code == 403 and "2026-12-08 10:00" in r.json()["detail"]
    # 看板里解除后就能领
    d = client.get("/api/reg/dash", headers=admin["headers"]).json()
    ban = next(b for b in d["bans"] if b["name"] == "李强")
    assert client.post("/api/reg/unban", json={"id": ban["id"]}, headers=admin["headers"]).status_code == 200
    assert take(plate="粤LL6R08", driver="李强").status_code == 200


def test_car_ban_expires(fresh):
    store.db("INSERT INTO reg_bans (name, kind, reason, until, created) VALUES ('吴昊','车辆','超时归还','2026-12-08 10:00',0)")
    assert "2026-12-08 10:00" in R.car_block(R.READ, "吴昊")
    fresh["t"] = dt.datetime(2026, 12, 8, 10, 1)
    assert R.car_block(R.READ, "吴昊") == ""


def test_car_same_time_only_one_wins():
    results = []
    def go(name):
        results.append(take(driver=name).status_code)
    ths = [threading.Thread(target=go, args=(f"人{i}",)) for i in range(6)]
    for t in ths:
        t.start()
    for t in ths:
        t.join()
    assert sorted(results) == [200, 409, 409, 409, 409, 409]


def test_supply_stock_and_limits(admin):
    body = {"dept": "财务管理部", "date": "2026-12-05", "person": "赵静",
            "items": [{"item": "黑字笔（0.5）", "qty": 2}, {"item": "黑字笔（0.38）", "qty": 3}]}
    r = pub("supply", body)
    assert r.status_code == 409 and "只剩 1" in r.json()["detail"]
    stock = {x["name"]: x["stock"] for x in client.get("/api/reg/public/state").json()["supplies"]}
    assert stock["黑字笔（0.5）"] == 40                          # 整单不提交，一样都没扣
    body["items"][1]["qty"] = 1
    r = pub("supply", body)
    assert r.status_code == 200 and r.json()["left"] == {"黑字笔（0.5）": 38, "黑字笔（0.38）": 0}
    assert pub("supply", {**body, "dept": "不存在的部"}).status_code == 400
    # 作废退回库存
    d = client.get("/api/reg/dash", headers=admin["headers"]).json()
    log = next(x for x in d["supply_logs"] if x["item"] == "黑字笔（0.5）")
    assert client.post("/api/reg/void", json={"table": "supply", "id": log["id"]}, headers=admin["headers"]).status_code == 200
    stock = {x["name"]: x["stock"] for x in client.get("/api/reg/public/state").json()["supplies"]}
    assert stock["黑字笔（0.5）"] == 40
    # 补货、盘点调整
    assert client.post("/api/reg/restock", json={"item": "黑字笔（0.38）", "qty": 20}, headers=admin["headers"]).json()["stock"] == 20
    assert client.post("/api/reg/restock", json={"item": "铅笔", "qty": -2, "kind": "调整"}, headers=admin["headers"]).status_code == 400
    assert client.post("/api/reg/restock", json={"item": "铅笔", "qty": -2, "kind": "调整", "note": "盘点少 2"},
                       headers=admin["headers"]).json()["stock"] == 48
    assert client.post("/api/reg/restock", json={"item": "订书机", "qty": 3, "create": True}, headers=admin["headers"]).json()["stock"] == 3


def test_fuel_chain_topup_and_void(admin):
    h = admin["headers"]
    assert client.post("/api/reg/topup", json={"allocs": [{"card": "1124", "amount": 556.2}], "note": "11月充值"},
                       headers=h).status_code == 200
    r = pub("fuel", {"card": "1124", "date": "2026-12-05", "station": "惠州中区", "liters": 26.5, "amount": 200, "driver": "黄磊"})
    assert r.json() == {"ok": True, "before": 556.2, "after": 356.2, "negative": False, "low": True}
    r = pub("fuel", {"card": "1124", "date": "2026-12-05", "station": "惠州中区", "liters": 60, "amount": 400, "driver": "黄磊"})
    assert r.json()["after"] == -43.8 and r.json()["negative"]      # 余额不够也记下来，看板标红
    d = client.get("/api/reg/dash", headers=h).json()
    logs = sorted([x for x in d["fuel_logs"] if x["card"] == "1124"], key=lambda x: x["id"])
    assert [x["kind"] for x in logs] == ["充值", "加油", "加油"] and not any(x["gap"] for x in logs)
    # 只能从最近一笔往回作废
    assert client.post("/api/reg/void", json={"table": "fuel", "id": logs[1]["id"]}, headers=h).status_code == 409
    assert client.post("/api/reg/void", json={"table": "fuel", "id": logs[2]["id"]}, headers=h).status_code == 200
    bal = next(c for c in client.get("/api/reg/public/state").json()["cards"] if c["card"] == "1124")["balance"]
    assert bal == 356.2
    assert client.post("/api/reg/adjust-balance", json={"card": "1124", "balance": 400, "note": "对账"}, headers=h).json()["balance"] == 400


def test_archive_rules(fresh):
    base = {"date": "2026-11-01", "borrower": "刘洋", "dept": "成本合约部", "year": 2022, "title": "气象保障基地 结算书",
            "reason": "结算审计", "due": "2026-12-02"}
    r = pub("archive/borrow", base)
    assert r.status_code == 400 and "最晚 2026-12-01" in r.json()["detail"]   # 最长 1 个月
    assert pub("archive/borrow", {**base, "due": "2026-12-01"}).status_code == 200
    # 已逾期没还：不能再借
    r = pub("archive/borrow", {**base, "date": "2026-12-05", "due": "2026-12-10", "title": "另一份"})
    assert r.status_code == 403 and "超过预计归还" in r.json()["detail"]
    me = client.get("/api/reg/public/me", params={"name": "刘洋"}).json()
    assert len(me["borrows"]) == 1 and me["archive_block"]
    r = pub("archive/return", {"ids": [me["borrows"][0]["id"]], "date": "2026-12-05", "returner": "刘洋", "dept": "成本合约部"})
    assert r.json()["bans"] == [{"name": "刘洋", "title": "气象保障基地 结算书", "late_days": 4, "until": "2027-01-05"}]
    r = pub("archive/borrow", {**base, "date": "2026-12-05", "due": "2026-12-10", "title": "另一份"})
    assert r.status_code == 403 and "2027-01-05" in r.json()["detail"]
    fresh["t"] = dt.datetime(2027, 1, 6, 9, 0)
    assert R.archive_block(R.READ, "刘洋") == ""


def test_seal_rules():
    base = {"company": "城创公司", "kind": "项目章", "seal": "文创园项目章", "use_date": "2026-12-05", "use_time": "09:10",
            "content": "签证单", "copies": 2, "approver": "陈经理", "dept": "工程管理部", "handler": "刘洋"}
    assert pub("seal", base).status_code == 400                 # 项目章还没登记
    store.db("INSERT INTO reg_seals (company, name) VALUES ('城创公司', '文创园项目章')")
    assert pub("seal", base).status_code == 200
    pub_seal = {**base, "kind": "公章", "seal": "", "use_time": ""}
    assert pub("seal", pub_seal).status_code == 400              # 公章要填申请人
    assert pub("seal", {**pub_seal, "applicant": "王敏"}).status_code == 200


# ---------- 看板权限 ----------

def test_dash_permissions(make_user, admin):
    u = make_user("zhao")
    assert client.get("/api/reg/dash", headers=u["headers"]).status_code == 403
    assert client.get("/api/reg/access", headers=u["headers"]).json() == {"manager": False, "admin": False}
    assert client.put("/api/reg/managers", json={"ids": [u["id"]]}, headers=u["headers"]).status_code == 403
    assert client.put("/api/reg/managers", json={"ids": [u["id"], 99999]}, headers=admin["headers"]).json()["ids"] == [u["id"]]
    assert client.get("/api/reg/dash", headers=u["headers"]).status_code == 200
    assert client.get("/api/reg/export", headers=u["headers"]).status_code == 200
    # 导入覆盖只给管理员
    assert client.post("/api/reg/import/preview", json={"meta": {}, "sheets": {}}, headers=u["headers"]).status_code == 403


# ---------- Excel 导入 ----------

def as_workbook(exp):
    """模拟前端：把导出结果变成“每张表的二维文本数组”（SheetJS raw:false 读出来就是文本）"""
    return {"meta": exp["meta"], "sheets": {s["name"]: [[c["header"] for c in s["columns"]]] +
                                            [["" if v is None else str(v) for v in row] for row in s["rows"]]
                                            for s in exp["sheets"]}}


def test_import_roundtrip_no_change(admin):
    take()
    wb = as_workbook(client.get("/api/reg/export", headers=admin["headers"]).json())
    r = client.post("/api/reg/import/preview", json=wb, headers=admin["headers"]).json()
    assert r["ok"] and r["changes"] == 0, r


def test_import_diff_apply_and_restore(admin):
    h = admin["headers"]
    take()
    wb = as_workbook(client.get("/api/reg/export", headers=h).json())
    sup = wb["sheets"]["物资"]
    idx = sup[0].index("可领用数量")
    sup[1][idx] = "35"                                           # 改一格
    sup.append(["", "订书机", "4", "", "9"])                       # 加一行（没有编号 = 新增）
    del sup[3]                                                   # 删一行
    wb["sheets"]["油卡"][1][4] = "1,000.50"                       # 带千分位的金额
    r = client.post("/api/reg/import/preview", json=wb, headers=h).json()
    assert r["ok"], r
    s = {x["name"]: x for x in r["sheets"]}
    assert s["物资"]["changed"][0]["fields"] == [{"col": "可领用数量", "old": "20", "new": "35"}]
    assert [a["cells"][0] for a in s["物资"]["added"]] == ["订书机"]
    assert [x["cells"][0] for x in s["物资"]["removed"]] == ["笔记本（普通）"]
    assert s["油卡"]["changed"][0]["fields"][0]["new"] == "1000.5"
    assert r["changes"] == 4
    a = client.post("/api/reg/import/apply", json={"token": r["token"]}, headers=h)
    assert a.status_code == 200, a.text
    st = client.get("/api/reg/public/state").json()
    names = [x["name"] for x in st["supplies"]]
    assert "订书机" in names and "笔记本（普通）" not in names
    assert next(x for x in st["supplies"] if x["name"] == "笔记本（管理层）")["stock"] == 35
    assert st["cards"][0]["balance"] == 1000.5
    trip = store.db("SELECT * FROM reg_trips", one=True)            # 不进 Excel 的列（提交时间、IP）保留下来
    assert trip["ip"] == "testclient" and trip["created"]
    assert client.post("/api/reg/import/apply", json={"token": r["token"]}, headers=h).status_code == 410   # 令牌只能用一次
    # 恢复到导入前
    b = client.get("/api/reg/backups", headers=h).json()
    assert b[0]["label"] == "导入前"
    assert client.post("/api/reg/backups/restore", json={"name": b[0]["name"]}, headers=h).status_code == 200
    st = client.get("/api/reg/public/state").json()
    assert "笔记本（普通）" in [x["name"] for x in st["supplies"]] and st["cards"][0]["balance"] == 0
    assert {x["label"] for x in client.get("/api/reg/backups", headers=h).json()} == {"导入前", "恢复前"}
    assert client.post("/api/reg/backups/restore", json={"name": "../center.db"}, headers=h).status_code == 400


def test_import_conflict_after_preview(admin):
    h = admin["headers"]
    wb = as_workbook(client.get("/api/reg/export", headers=h).json())
    r = client.post("/api/reg/import/preview", json=wb, headers=h).json()
    take()                                                       # 预览之后有人扫码登记
    a = client.post("/api/reg/import/apply", json={"token": r["token"]}, headers=h)
    assert a.status_code == 409 and "重新" in a.json()["detail"]
    assert open_trip("粤LL6R08") is not None                      # 没被覆盖掉


def test_import_rejects_bad_files(admin):
    h = admin["headers"]
    exp = client.get("/api/reg/export", headers=h).json()

    def preview(wb):
        return client.post("/api/reg/import/preview", json=wb, headers=h)

    wb = as_workbook(exp)
    assert "不是本系统" in preview({**wb, "meta": {"format": "x"}}).json()["detail"]
    assert "报表" in preview({**wb, "meta": {**wb["meta"], "kind": "报表"}}).json()["detail"]
    bad = as_workbook(exp); del bad["sheets"]["部门"]
    assert "缺少工作表“部门”" in preview(bad).json()["errors"][0]
    bad = as_workbook(exp); bad["sheets"]["车辆"][0][1] = "类型"
    assert "表头不对" in preview(bad).json()["errors"][0]
    bad = as_workbook(exp); bad["sheets"]["物资"][1][2] = "很多"
    assert preview(bad).json()["errors"] == ["“物资”第 2 行「可领用数量」：要填数字"]
    bad = as_workbook(exp); bad["sheets"]["物资"][2][0] = bad["sheets"]["物资"][1][0]
    assert "编号" in preview(bad).json()["errors"][0] and "重复" in preview(bad).json()["errors"][0]
    bad = as_workbook(exp); bad["sheets"]["油卡"][2][1] = "356"   # Excel 把 0356 变成了 356：补足 4 位后和 0356 重复
    assert any("重复" in e for e in preview(bad).json()["errors"])
    bad = as_workbook(exp)
    hdr = bad["sheets"]["用车记录"][0]
    row = {"车牌号": "粤LL6R08", "领用时间": "2026/12/1 9:00", "用车事由/目的地": "a", "用车人": "甲"}
    bad["sheets"]["用车记录"] += [[row.get(c, "") for c in hdr], [row.get(c, "") for c in hdr]]
    errs = preview(bad).json()["errors"]
    assert len(errs) == 1 and "只能有一条未归还" in errs[0]


def test_dash_report_shape(admin):
    take(plate="粤LT956A", driver="李强", date="2026-12-03", time="06:00")
    pub("archive/borrow", {"date": "2026-11-01", "borrower": "刘洋", "dept": "成本合约部", "year": 2022, "title": "结算书",
                           "reason": "审计", "due": "2026-12-01"})
    d = client.get("/api/reg/dash", headers=admin["headers"]).json()
    assert d["range"] == {"start": "2026-12-01", "end": "2026-12-05"}
    live = [b for b in d["bans"] if b.get("live")]
    assert {b["name"] for b in live} == {"李强", "刘洋"}
    assert d["archives"][0]["late_days"] == 4
    assert d["trips"][0]["late"]


def test_records_phone_id_for_take_and_return():
    """不登录、谁都能替别人填：至少记下是哪台手机领的、哪台手机还的（HttpOnly cookie），方便追查"""
    a, b = TestClient(server.app), TestClient(server.app)
    a.get("/api/reg/public/state")
    b.get("/api/reg/public/state")
    dev_a, dev_b = a.cookies.get(R.DEV_COOKIE), b.cookies.get(R.DEV_COOKIE)
    assert dev_a and dev_b and dev_a != dev_b
    a.get("/api/reg/public/state")
    assert a.cookies.get(R.DEV_COOKIE) == dev_a            # 再打开还是同一个标识
    r = a.post("/api/reg/public/car/take", headers=H, json={"plate": "粤LL6R08", "date": "2026-12-05", "time": "09:00",
                                                           "purpose": "踏勘", "driver": "王敏"})
    assert r.status_code == 200, r.text
    r = b.post("/api/reg/public/car/return", headers=H, json={"trip_id": r.json()["id"], "date": "2026-12-05",
               "time": "09:50", "loc": "B2", "km": "300", "fuel": "不需要", "returner": "王敏"})
    assert r.status_code == 200, r.text
    row = store.db("SELECT dev, ret_dev, ret_ip FROM reg_trips", one=True)
    assert row["dev"] == dev_a and row["ret_dev"] == dev_b and row["ret_ip"]
    # 格式不对的标识不收，打开页面时换一个新的
    r = TestClient(server.app).get("/api/reg/public/state", headers={"cookie": f"{R.DEV_COOKIE}=x"})
    new = r.cookies.get(R.DEV_COOKIE)
    assert new != "x" and R._DEV_RE.fullmatch(new) and "httponly" in r.headers["set-cookie"].lower()
