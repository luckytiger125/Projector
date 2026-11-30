"""个人分组：建、改名、折叠、把会话移进移出、删分组（会话回到未分组）；只能动自己的。"""
from fastapi.testclient import TestClient

import server

client = TestClient(server.app)


def _new_session(u, title="会话"):
    return client.post("/api/sessions", json={"title": title}, headers=u["headers"]).json()["id"]


def test_groups_crud_and_move(make_user):
    a, b = make_user("a"), make_user("b")
    g = client.post("/api/session-groups", json={"name": " 客户 A "}, headers=a["headers"]).json()
    assert g["name"] == "客户 A" and g["collapsed"] is False
    assert client.post("/api/session-groups", json={"name": "客户 A"}, headers=a["headers"]).status_code == 409
    assert client.post("/api/session-groups", json={"name": ""}, headers=a["headers"]).status_code == 400

    sid = _new_session(a)
    r = client.patch(f"/api/sessions/{sid}", json={"group_id": g["id"], "title": "九月对账"}, headers=a["headers"])
    assert r.status_code == 200 and r.json()["group_id"] == g["id"] and r.json()["title"] == "九月对账"
    assert client.get("/api/session-groups", headers=a["headers"]).json()[0]["session_count"] == 1

    # 别人看不到、也用不了这个分组
    assert client.get("/api/session-groups", headers=b["headers"]).json() == []
    sid_b = _new_session(b)
    assert client.patch(f"/api/sessions/{sid_b}", json={"group_id": g["id"]}, headers=b["headers"]).status_code == 404
    assert client.patch(f"/api/session-groups/{g['id']}", json={"name": "x"}, headers=b["headers"]).status_code == 404

    r = client.patch(f"/api/session-groups/{g['id']}", json={"name": "客户甲", "collapsed": True}, headers=a["headers"])
    assert r.json()["name"] == "客户甲" and r.json()["collapsed"] is True

    # 移出分组
    assert client.patch(f"/api/sessions/{sid}", json={"group_id": 0}, headers=a["headers"]).json()["group_id"] is None
    client.patch(f"/api/sessions/{sid}", json={"group_id": g["id"]}, headers=a["headers"])
    # 删分组：会话还在，回到未分组
    assert client.delete(f"/api/session-groups/{g['id']}", headers=a["headers"]).json()["moved"] == 1
    s = client.get(f"/api/sessions/{sid}", headers=a["headers"]).json()["session"]
    assert s["group_id"] is None


def test_auto_title(make_user):
    import sessions_api
    assert sessions_api.auto_title("请帮我把九月份的供应商对账单核对一下，看看有没有差额") == "把九月份的供应商对账单核对一下…"
    assert sessions_api.auto_title("你好") == "你好"
    assert sessions_api.auto_title("看下 D:\\合同\\报价单.xlsx 的总价") == "看下 报价单.xlsx 的总价"

    u = make_user("t")
    # 新建时叫“上传的文件”，第一条消息后换成要做的事；用户改过名字后不再自动改
    sid = client.post("/api/sessions", json={"title": "上传的文件"}, headers=u["headers"]).json()["id"]
    store_db = __import__("store").db
    s = store_db("SELECT * FROM sessions WHERE id=?", (sid,), one=True)
    assert s["title_auto"] == 1
    client.patch(f"/api/sessions/{sid}", json={"title": "我起的名字"}, headers=u["headers"])
    assert store_db("SELECT title_auto FROM sessions WHERE id=?", (sid,), one=True)["title_auto"] == 0


def test_first_message_sets_title(make_user, monkeypatch):
    import runner
    import store
    monkeypatch.setattr(runner, "run_claude", lambda run, prompt, cmd, cwd, emit: {"result": "好"})
    monkeypatch.setattr(runner, "find_claude", lambda: "claude")
    monkeypatch.setattr(runner, "build_command", lambda *a, **k: ["claude"])
    u = make_user("w")
    with TestClient(server.app) as c:
        sid = c.post("/api/sessions", json={"title": "上传的文件"}, headers=u["headers"]).json()["id"]
        assert c.post(f"/api/sessions/{sid}/messages", json={"text": "请帮我汇总发票金额"}, headers=u["headers"]).status_code == 200
        row = store.db("SELECT title, title_auto FROM sessions WHERE id=?", (sid,), one=True)
        assert row == {"title": "汇总发票金额", "title_auto": 0}
        # 改过名的会话：再发消息不会被改
        sid2 = c.post("/api/sessions", json={"title": "x"}, headers=u["headers"]).json()["id"]
        c.patch(f"/api/sessions/{sid2}", json={"title": "我的名字"}, headers=u["headers"])
        c.post(f"/api/sessions/{sid2}/messages", json={"text": "做点别的"}, headers=u["headers"])
        assert store.db("SELECT title FROM sessions WHERE id=?", (sid2,), one=True)["title"] == "我的名字"
