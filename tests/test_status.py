"""status.py：对外地址的格式和检查、/api/lan、系统状态页、启动提示。"""
import time

import pytest
from fastapi.testclient import TestClient

import server
import status
import store

client = TestClient(server.app)
P = store.PORT


@pytest.fixture(autouse=True)
def no_public_url():
    store.db("DELETE FROM settings WHERE key=?", (status.PUBLIC_KEY,))
    yield
    store.db("DELETE FROM settings WHERE key=?", (status.PUBLIC_KEY,))


@pytest.mark.parametrize("raw,want", [
    ("http://192.168.112.254:8080", "http://192.168.112.254:8080"),
    ("http://192.168.112.254:8080/", "http://192.168.112.254:8080"),
    ("  192.168.112.254:8080 ", "http://192.168.112.254:8080"),
    ("HTTP://Projector.LAN:8080", "http://projector.lan:8080"),
    ("", ""),
])
def test_normalize_ok(raw, want):
    assert status.normalize_url(raw) == want


@pytest.mark.parametrize("raw", ["ftp://1.2.3.4", "http://1.2.3.4:8080/r", "http://1.2.3.4:80x", "http://", "http://a:b@1.2.3.4"])
def test_normalize_bad(raw):
    with pytest.raises(ValueError):
        status.normalize_url(raw)


def _check(pub, ips=("192.168.112.254",), hostname="DESKTOP-A1", resolve=lambda h: None):
    return status.check_public(pub, list(ips), hostname, resolve)


def test_check_public():
    assert _check("")["ok"] is None
    assert _check(f"http://192.168.112.254:{P}")["ok"] is True
    # 这次换网的情况：贴出去的码还是 .1
    r = _check(f"http://192.168.112.1:{P}")
    assert r["ok"] is False and "192.168.112.254" in r["note"]
    assert _check(f"http://192.168.112.254:{P + 1}")["ok"] is False          # 端口不对
    assert _check(f"http://localhost:{P}")["ok"] is False
    assert _check(f"http://desktop-a1:{P}")["ok"] is True                    # 电脑名
    assert _check(f"http://desktop-a1.local:{P}")["ok"] is True
    assert _check(f"http://projector.lan:{P}")["ok"] is None                 # 查不到
    assert _check(f"http://projector.lan:{P}", resolve=lambda h: ["192.168.112.254"])["ok"] is True
    assert _check(f"http://projector.lan:{P}", resolve=lambda h: ["192.168.112.1"])["ok"] is False


def test_lan_and_public_url_api(make_user):
    admin, user = make_user("boss", role="admin"), make_user("zhang")
    r = client.get("/api/lan", headers=user["headers"]).json()
    assert r["public_url"] == "" and isinstance(r["urls"], list) and r["host"].endswith(f":{P}")
    # 只有管理员能改
    assert client.put("/api/admin/public-url", json={"url": "http://1.2.3.4:8080"}, headers=user["headers"]).status_code == 403
    assert client.put("/api/admin/public-url", json={"url": "http://1.2.3.4:8080/r"}, headers=admin["headers"]).status_code == 400
    r = client.put("/api/admin/public-url", json={"url": f"10.9.8.7:{P}/"}, headers=admin["headers"])
    assert r.status_code == 200 and r.json()["public_url"] == f"http://10.9.8.7:{P}" and "ok" in r.json()
    assert client.get("/api/lan", headers=user["headers"]).json()["public_url"] == f"http://10.9.8.7:{P}"
    # 清空
    assert client.put("/api/admin/public-url", json={"url": ""}, headers=admin["headers"]).json()["public_url"] == ""


def test_status_page(make_user, monkeypatch):
    admin, user = make_user("boss", role="admin"), make_user("zhang")
    monkeypatch.setattr(status, "claude_version", lambda p: "2.5.0 (Claude Code)")
    assert client.get("/api/admin/status", headers=user["headers"]).status_code == 403
    store.db("INSERT INTO sessions (id, title, user_id, created, updated) VALUES ('s1', 't', ?, 0, 0)", (user["id"],))
    now = time.time()
    store.db("INSERT INTO messages (session_id, role, content, meta, created) VALUES ('s1','error','x','{}',?)", (now - 60,))
    store.db("INSERT INTO messages (session_id, role, content, meta, created) VALUES ('s1','error','x','{}',?)", (now - 3 * 86400,))
    store.db("INSERT INTO messages (session_id, role, content, meta, created) VALUES ('s1','assistant','x','{}',?)", (now,))
    d = client.get("/api/admin/status", headers=admin["headers"]).json()
    assert d["version"] == store.VERSION and d["errors_24h"] == 1
    assert d["claude"]["version"] == "2.5.0 (Claude Code)"
    assert d["db_bytes"] > 0 and d["disks"] and all(x["total"] >= x["free"] >= 0 for x in d["disks"])
    assert d["network"]["ok"] is None and d["backup"]["keep"] >= 1
    assert d["started"] <= d["now"]


def test_startup_lines(monkeypatch):
    assert status.startup_lines() == []
    store.set_setting(status.PUBLIC_KEY, f"http://192.168.112.1:{P}")
    monkeypatch.setattr(status, "lan_ips", lambda: ["192.168.112.254"])
    lines = status.startup_lines()
    assert "对不上" in lines[0] and "192.168.112.254" in lines[0]
    store.set_setting(status.PUBLIC_KEY, f"http://192.168.112.254:{P}")
    assert status.startup_lines() == [f"  对外地址：http://192.168.112.254:{P}"]


def test_claude_version_cached(monkeypatch, tmp_path):
    exe = tmp_path / "claude"
    exe.write_text("")
    calls = []

    class R:
        stdout, stderr = "2.5.0 (Claude Code)\n", ""

    def fake_run(*a, **kw):
        calls.append(a)
        return R()
    monkeypatch.setattr(status.subprocess, "run", fake_run)
    status._claude_cache.clear()
    assert status.claude_version(str(exe)) == "2.5.0 (Claude Code)"
    assert status.claude_version(str(exe)) == "2.5.0 (Claude Code)"
    assert len(calls) == 1
    assert status.claude_version(None) == ""
