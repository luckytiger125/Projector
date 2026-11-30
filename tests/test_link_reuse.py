"""多次上传本机文件：同名文件夹接着用（不再一次多一个），同时来的请求不撞车；
再次上传只记下新传的文件，Claude 之前改过的文件仍然算“改动”，能同步回本机。"""
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

import server
import store

client = TestClient(server.app)


def test_reuse_and_partial_snapshot(make_user):
    u = make_user("li")
    H = u["headers"]
    sid = client.post("/api/sessions", json={"title": "t"}, headers=H).json()["id"]

    def create():
        return client.post(f"/api/sessions/{sid}/links", json={"name": "上传的文件", "reuse": True}, headers=H)

    with ThreadPoolExecutor(4) as ex:
        rs = list(ex.map(lambda _: create(), range(4)))
    assert all(r.status_code == 200 for r in rs), [r.text for r in rs]
    assert len({r.json()["id"] for r in rs}) == 1
    lid = rs[0].json()["id"]

    def put(rel, data):
        r = client.put(f"/api/sessions/{sid}/links/{lid}/file?path={rel}", content=data, headers=H)
        assert r.status_code == 200, r.text
        return r.json()["rel"]

    rel = put("a.txt", b"one")
    client.post(f"/api/sessions/{sid}/links/{lid}/snapshot", json={"paths": [rel]}, headers=H)

    # Claude 改了 a.txt
    sess = store.db("SELECT * FROM sessions WHERE id=?", (sid,), one=True)
    root = store.session_workspace(sess) / "上传的文件"
    (root / "a.txt").write_bytes(b"changed by claude")

    # 用户又传了一个文件：只记下 b.txt
    rel_b = put("b.txt", b"two")
    client.post(f"/api/sessions/{sid}/links/{lid}/snapshot", json={"paths": [rel_b]}, headers=H)
    ch = client.get(f"/api/sessions/{sid}/links/{lid}/changes", headers=H).json()
    assert [i["rel"] for i in ch["modified"]] == ["a.txt"] and ch["added"] == []

    # 不带 reuse 还是新建（桌面软件“添加本机文件夹”每次单独一个）
    r = client.post(f"/api/sessions/{sid}/links", json={"name": "上传的文件"}, headers=H).json()
    assert r["name"] == "上传的文件-2"
