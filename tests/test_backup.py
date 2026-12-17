"""数据库备份（backup.py）：内容一致、按份数清理、按时间触发、管理接口、Claude 读不到备份。"""
import os
import sqlite3
import time

import pytest
from fastapi.testclient import TestClient

import backup
import guard
import housekeeping
import registry_io
import runner
import server
import store

client = TestClient(server.app)


@pytest.fixture(autouse=True)
def empty_backup_dir():
    def wipe():
        if backup.BACKUP_DIR.is_dir():
            for p in backup.BACKUP_DIR.iterdir():
                p.unlink()
    wipe()
    yield
    wipe()


def _fake(name: str, mtime: float):
    backup.BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    p = backup.BACKUP_DIR / name
    p.write_bytes(b"x")
    os.utime(p, (mtime, mtime))
    return p


def test_backup_has_current_data(make_user):
    make_user("zhang")
    info = backup.backup_now()
    path = backup.BACKUP_DIR / info["name"]
    assert path.is_file() and info["bytes"] == path.stat().st_size
    conn = sqlite3.connect(path)
    try:
        names = [r[0] for r in conn.execute("SELECT username FROM users")]
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        conn.close()
    assert "zhang" in names
    assert not list(backup.BACKUP_DIR.glob("*.part"))


def test_same_second_backups_do_not_overwrite():
    a, b = backup.backup_now(), backup.backup_now()
    assert a["name"] != b["name"]
    assert len(backup.list_backups()) == 2


def test_prune_keeps_newest(monkeypatch):
    monkeypatch.setattr(backup, "KEEP", 3)
    now = time.time()
    for i in range(5):
        _fake(f"center-2026120{i + 1}-090000.db", now - (5 - i) * 86400)
    other = _fake("别的文件.txt", now - 99 * 86400)   # 不是备份的文件不动
    stale = _fake("center-20261130-090000.db.part", now - 99 * 86400)
    backup.backup_now()
    names = [b["name"] for b in backup.list_backups()]
    assert len(names) == 3
    assert names[1:] == ["center-20261205-090000.db", "center-20261204-090000.db"]
    assert other.exists() and not stale.exists()


def test_run_if_due():
    first = backup.run_if_due()
    assert isinstance(first, dict)
    assert backup.run_if_due() == "未到时间"
    assert isinstance(backup.run_if_due(now=time.time() + 24 * 3600), dict)
    assert len(backup.list_backups()) == 2


def test_housekeeping_runs_backup():
    out = housekeeping.run_all()
    assert isinstance(out["backup"], dict) and backup.list_backups()


def test_failed_check_leaves_no_file(monkeypatch):
    monkeypatch.setattr(backup, "_quick_check", lambda p: "page 3: broken")
    with pytest.raises(RuntimeError):
        backup.backup_now()
    assert not list(backup.BACKUP_DIR.iterdir())


def test_admin_api(make_user):
    admin = make_user("boss", role="admin")
    user = make_user("zhang")
    assert client.get("/api/admin/backups", headers=user["headers"]).status_code == 403
    assert client.post("/api/admin/backups", headers=user["headers"]).status_code == 403
    r = client.post("/api/admin/backups", headers=admin["headers"])
    assert r.status_code == 200 and r.json()["name"].startswith("center-")
    data = client.get("/api/admin/backups", headers=admin["headers"]).json()
    assert data["keep"] == backup.KEEP and data["last"] == data["items"][0]["time"]
    assert [b["name"] for b in data["items"]] == [r.json()["name"]]


def test_claude_cannot_read_backups(make_user):
    u = make_user("zhang")
    owner = store.db("SELECT * FROM users WHERE id=?", (u["id"],), one=True)
    pol = runner.guard_policy(owner)
    for d in (backup.BACKUP_DIR, registry_io.BACKUP_DIR):
        assert str(d) in pol.forbidden
        assert guard.check_path(pol, str(d / "center-20261201-090000.db"), str(store.FILE_ROOT))
    rules = runner._deny_rules(owner)
    assert any(r.startswith("Read(") and "backups" in r for r in rules)
