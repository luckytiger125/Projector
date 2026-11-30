"""技能中文名：SKILL.md 的 name 可以写中文，内部标识自动生成；管理员能改显示名；插件里的 SKILL.md 用英文标识。"""
import shutil

from fastapi.testclient import TestClient

import server
import skills_api
import store

client = TestClient(server.app)


def _submit(user, skill_md: str, changelog=""):
    sub = client.post("/api/skills/submissions", headers=user["headers"]).json()
    r = client.put(f"/api/skills/submissions/{sub['id']}/file?path=SKILL.md", content=skill_md.encode("utf-8"),
                   headers=user["headers"])
    assert r.status_code == 200, r.text
    r = client.post(f"/api/skills/submissions/{sub['id']}/submit", json={"changelog": changelog}, headers=user["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _approve(admin, sub_id):
    r = client.post(f"/api/skills/submissions/{sub_id}/review", json={"approve": True}, headers=admin["headers"])
    assert r.status_code == 200, r.text
    return r.json()


def _cleanup(*names):
    for n in names:
        for sql in ("DELETE FROM library WHERE name=?", "DELETE FROM skill_access WHERE name=?",
                    "DELETE FROM skill_versions WHERE name=?", "DELETE FROM submissions WHERE name=?"):
            store.db(sql, (n,))
        shutil.rmtree(store.LIBRARY / n, ignore_errors=True)
        shutil.rmtree(store.VERSIONS / n, ignore_errors=True)


def test_slugify_chinese_is_stable_and_unique():
    a, b = skills_api.slugify("周报生成"), skills_api.slugify("合同检查")
    assert a == skills_api.slugify("周报生成") and a != b
    assert skills_api.NAME_RE.match(a) and skills_api.NAME_RE.match(b)
    assert skills_api.slugify("weekly-report") == "weekly-report"


def test_chinese_name_submit_update_and_rename(make_user):
    admin, user = make_user("boss", role="admin"), make_user("wang")
    md = "---\nname: 周报生成\ndescription: 写周报时用\n---\n正文"
    s = _submit(user, md)
    name = s["name"]
    try:
        assert skills_api.NAME_RE.match(name) and s["title"] == "周报生成"
        _approve(admin, s["id"])
        mine = client.get("/api/skills/mine", headers=user["headers"]).json()
        assert [(r["name"], r["title"]) for r in mine] == [(name, "周报生成")]

        # 管理员改名：只改显示名
        r = client.put(f"/api/admin/library/{name}/title", json={"title": "每周汇报"}, headers=admin["headers"])
        assert r.status_code == 200, r.text
        assert client.get(f"/api/skills/{name}", headers=user["headers"]).json()["skill"]["title"] == "每周汇报"
        # 普通用户不能改
        assert client.put(f"/api/admin/library/{name}/title", json={"title": "x"}, headers=user["headers"]).status_code == 403

        # 用原来的中文名再提交 = 更新同一个技能，显示名保持管理员改的
        s2 = _submit(user, md.replace("正文", "正文2"), "加了一段")
        assert s2["name"] == name
        assert _approve(admin, s2["id"])["version"] == 2
        assert client.get(f"/api/skills/{name}", headers=user["headers"]).json()["skill"]["title"] == "每周汇报"

        # 用新显示名提交也认得出是同一个
        s3 = _submit(user, md.replace("周报生成", "每周汇报"), "改名后提交")
        assert s3["name"] == name

        # 插件里的 SKILL.md：name 是英文标识，description 带上中文名
        plugin = skills_api.plugin_dir_for(store.get_user(user["id"]))
        text = (plugin / "skills" / name / "SKILL.md").read_text(encoding="utf-8")
        assert f"name: {name}" in text and "【每周汇报】" in text and "正文2" in text
    finally:
        _cleanup(name)


def test_rename_conflict_and_clear(make_user):
    admin = make_user("boss", role="admin")
    for n in ("aa-skill", "bb-skill"):
        store.db("INSERT INTO library (name, description, everyone, updated) VALUES (?,?,0,0)", (n, "d"))
    try:
        assert client.put("/api/admin/library/aa-skill/title", json={"title": "报表"}, headers=admin["headers"]).status_code == 200
        r = client.put("/api/admin/library/bb-skill/title", json={"title": "报表"}, headers=admin["headers"])
        assert r.status_code == 409
        assert client.put("/api/admin/library/aa-skill/title", json={"title": " "}, headers=admin["headers"]).status_code == 200
        assert store.db("SELECT title FROM library WHERE name='aa-skill'", one=True)["title"] is None
    finally:
        _cleanup("aa-skill", "bb-skill")


def test_plugin_skill_md_rewrite():
    out = skills_api._plugin_skill_md('---\nname: 周报\ndescription: "写周报"\n---\nbody', "skill-abc", "周报")
    assert out.startswith("---\nname: skill-abc\ndescription: \"【周报】写周报\"\n---") and out.endswith("body")
    # 没有中文名时不动 description
    out = skills_api._plugin_skill_md("---\nname: a\ndescription: x\n---\n", "a", "")
    assert "description: x" in out
