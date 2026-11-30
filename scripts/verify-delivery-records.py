"""用 SQLite 原始公开发言、冻结的 Git 对象和门禁日志独立核对交付现场。"""

import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile


def git(cwd, *args):
    return subprocess.check_output(["git", "-C", str(cwd), *args])


def verify(db_path, directory):
    db = sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    history = json.loads((directory / "现场/history.json").read_text(encoding="utf8"))
    output = []
    try:
        for project in history["projects"]:
            name = project["name"]
            candidate = project["evidence"]["候选"]
            root = Path(
                db.execute(
                    "SELECT workspace_path FROM v4_master_sessions WHERE id=?",
                    (project["id"],),
                ).fetchone()[0]
            )
            for m in project["meetings"]:
                stored = db.execute(
                    "SELECT content,live_cli_used FROM v4_meeting_turns WHERE meeting_id=? ORDER BY seq",
                    (m["id"],),
                ).fetchall()
                assert [x[0] for x in stored] == [x["text"] for x in m["turns"]]
                assert sum(x[1] for x in stored) == 2
            for doc in project["documents"]:
                assert (
                    db.execute(
                        "SELECT content_markdown FROM v4_notes WHERE id=?", (doc["id"],)
                    ).fetchone()[0]
                    == doc["text"]
                )
            for board in project["boards"]:
                assert (
                    json.loads(
                        db.execute(
                            "SELECT elements_json FROM v4_whiteboards WHERE id=?",
                            (board["id"],),
                        ).fetchone()[0]
                    )
                    == board["elements"]
                )
            for event in project["events"]:
                row = db.execute(
                    "SELECT kind,data_json FROM chief_thread_events WHERE thread_id=? AND id=?",
                    (project["thread"], event["id"]),
                ).fetchone()
                assert row[0] == event["kind"] and json.loads(row[1]) == event["data"]
            for msg in project["messages"] + history["messages"]:
                assert (
                    db.execute(
                        "SELECT content FROM v4_collab_posts WHERE id=?", (msg["id"],)
                    ).fetchone()[0]
                    == msg["text"]
                )
            with tempfile.TemporaryDirectory(prefix="现场独立核对-") as temp:
                git(temp, "init", "--quiet")
                git(
                    temp,
                    "fetch",
                    "--quiet",
                    "--update-shallow",
                    "--depth=1",
                    str(root),
                    project["base"] + ":refs/heads/base",
                )
                assert (
                    git(temp, "rev-parse", "base").decode().strip() == project["base"]
                )
                git(
                    temp,
                    "fetch",
                    "--quiet",
                    str((directory / (name + ".bundle")).resolve()),
                    "refs/heads/benchmark-delivery-" + name.lower(),
                )
                assert (
                    git(temp, "rev-parse", "FETCH_HEAD").decode().strip() == candidate
                )
                actual = git(
                    temp,
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    project["base"],
                    candidate,
                ).decode()
                assert actual.replace("\r\n", "\n") == project["diff"]
            raw = (directory / (name + "-独立门禁.log")).read_bytes()
            assert (
                hashlib.sha256(raw).hexdigest()
                == project["evidence"]["独立验收"]["日志SHA256"]
                and raw.decode() == project["log"]
            )
            output.append(
                {
                    "工程": name,
                    "候选": candidate,
                    "核对": [
                        "协作原文",
                        "逐条会议发言",
                        "全部项目文档",
                        "画布节点及连线",
                        "工人事件与输入输出",
                        "独立从 bundle 重新取得候选并比较完整差异",
                        "门禁原始字节及 SHA256",
                    ],
                }
            )
        return output
    finally:
        db.close()


if __name__ == "__main__":
    a = argparse.ArgumentParser(description=__doc__)
    a.add_argument("--db", type=Path, required=True)
    a.add_argument("--directory", type=Path, required=True)
    args = a.parse_args()
    result = verify(args.db, args.directory)
    (args.directory / "现场/原件逐项复核.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf8"
    )
