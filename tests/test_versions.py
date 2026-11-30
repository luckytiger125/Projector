"""成果文件存档：每轮结束把改过的成果文件另存一份带版本号的副本；内容没变不重复存；同步回本机时跳过。"""
import os
import time

import versions


def test_archive_versions(tmp_path):
    ws = tmp_path / "ws"
    (ws / "上传").mkdir(parents=True)
    out = ws / "上传" / "汇总.xlsx"
    old = ws / "旧.docx"
    old.write_bytes(b"old")
    os.utime(old, (1, 1))           # 很早以前的文件：不存
    (ws / "脚本.py").write_text("x")  # 不是成果文件：不存

    t0 = time.time() - 1
    out.write_bytes(b"v1")
    a = versions.archive_outputs(ws, t0)
    assert [x["version"] for x in a] == [1]
    assert (ws / "上传" / "历史版本").is_dir()

    # 内容没变：不重复存
    assert versions.archive_outputs(ws, t0) == []

    out.write_bytes(b"v2 longer")
    a = versions.archive_outputs(ws, t0, now=time.time() + 60)
    assert [x["version"] for x in a] == [2]
    names = sorted(p.name for p in (ws / "上传" / "历史版本").iterdir())
    assert len(names) == 2 and names[0].startswith("汇总_v1_") and names[1].startswith("汇总_v2_")
    # 存档文件夹本身不会被当成成果再存一遍
    assert versions.archive_outputs(ws, t0) == []


def test_archive_missing_ws():
    assert versions.archive_outputs(None, 0) == []
