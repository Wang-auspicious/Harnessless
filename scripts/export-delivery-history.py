"""从本地运行状态、实际 Git 对象和独立验收目录导出人能逐项核对的交付档案。"""

import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
import re
import subprocess


def parse(raw, default):
    return json.loads(raw) if raw else default


def assemble(database, report_file, report=None):
    if report is None:
        report = json.loads(report_file.read_text(encoding="utf-8-sig"))
    db = sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row

    def rows(sql, *args):
        return [dict(r) for r in db.execute(sql, args)]

    try:
        source = report.get("源帖")
        if not source:
            requests = rows(
                "SELECT q.post_id FROM v4_collab_post_requests q WHERE q.request_id=?",
                report.get("请求键", ""),
            )
            source = requests[0]["post_id"] if requests else None
        roots = [x for x in (report.get("立项源帖"), source) if x]
        assert roots, "派工尚未进入数据库"
        first = rows(
            "SELECT session_id,created_at FROM v4_collab_posts WHERE id=?", roots[0]
        )[0]

        def posts(sid):
            return rows(
                "SELECT id,created_at AS at,author_kind AS kind,author_name AS speaker,model_label AS model,content AS text,parent_post_id AS parent FROM v4_collab_posts WHERE session_id=? AND created_at>=? ORDER BY created_at,rowid",
                sid,
                first["created_at"],
            )

        result = {
            "version": 1,
            "source": source or roots[0],
            "intake": report.get("立项源帖"),
            "start": report["开始"],
            "end": report.get("结束"),
            "messages": posts(first["session_id"]),
            "projects": [],
            "tools": [],
            "assessment": {
                "complete": report.get("完成", False),
                "passed": report.get("当前测试范围通过"),
                "overlapMs": report.get("三方共同执行毫秒"),
                "chiefReply": (report.get("回复") or [""])[-1],
            },
        }
        for msg in result["messages"]:
            if msg["kind"] == "human":
                msg["speaker"] = "Codex · 受托提交"
        followup = report_file.parent / "监督复核回帖.json"
        if followup.is_file():
            item = json.loads(followup.read_text(encoding="utf-8-sig"))
            if item["源帖"] == source:
                roots.append(item["追问"])
                if item["答复"]:
                    result["end"] = item["答复"][-1]["created_at"]
        for pid in roots:
            for row in rows(
                "SELECT id,name,state,created_at AS at,result_json FROM v4_chief_tool_calls WHERE post_id=? ORDER BY rowid",
                pid,
            ):
                row["result"] = parse(row.pop("result_json"), None)
                result["tools"].append(row)
        threads = rows(
            "SELECT id,session_id,source_post_id,worktree_path,base_commit,branch,title,goal,status FROM chief_threads WHERE source_post_id=? ORDER BY updated_at",
            source or "",
        )
        sessions = rows(
            "SELECT id,title,workspace_path FROM v4_master_sessions WHERE session_kind='benchmark' ORDER BY created_at"
        )
        for s in sessions:
            sid = s["id"]
            title = s["title"]
            thread = next((t for t in threads if t["session_id"] == sid), None)
            proof = next((p for p in report["项目"] if p["工程"] == title), {})
            project = {
                "id": sid,
                "name": title,
                "thread": thread["id"] if thread else None,
                "goal": thread["goal"] if thread else "等待总管派工",
                "base": thread["base_commit"] if thread else None,
                "events": [],
                "messages": posts(sid),
                "meetings": [],
                "documents": [],
                "boards": [],
                "evidence": proof,
                "diff": "",
                "log": "",
            }
            if thread:
                for row in rows(
                    "SELECT id,kind,created_at AS at,data_json FROM chief_thread_events WHERE thread_id=? ORDER BY id",
                    thread["id"],
                ):
                    row["data"] = parse(row.pop("data_json"), {})
                    project["events"].append(row)
            for m in rows(
                "SELECT id,title,status,kind,created_at AS at,summary_markdown AS summary FROM v4_meetings WHERE session_id=? ORDER BY created_at",
                sid,
            ):
                m["turns"] = rows(
                    "SELECT id,seq,created_at AS at,speaker_name AS speaker,speaker_role AS role,kind,model_label AS model,content AS text,live_cli_used AS live FROM v4_meeting_turns WHERE meeting_id=? ORDER BY seq",
                    m["id"],
                )
                project["meetings"].append(m)
            project["receipts"] = []
            if thread:
                workers = {
                    str(e["data"]["workerId"])
                    for e in project["events"]
                    if e["data"].get("workerId")
                }
                for worker in sorted(workers):
                    for r in rows(
                        "SELECT receipt_json,artifact_json FROM v4_scoped_edit_receipts WHERE thread_id=?",
                        worker,
                    ):
                        project["receipts"].append(
                            {
                                "worker": worker,
                                "edits": parse(r["receipt_json"], {})["edits"],
                                "artifact": parse(r["artifact_json"], None),
                            }
                        )
            project["documents"] = rows(
                "SELECT id,title,kind,author_name AS author,created_at AS at,content_markdown AS text,meeting_id AS meeting FROM v4_notes WHERE session_id=? ORDER BY created_at",
                sid,
            )
            for b in rows(
                "SELECT id,title,summary,created_at AS at,updated_at AS updatedAt,excalidraw_json AS scene,template,elements_json,embedded_entities_json FROM v4_whiteboards WHERE session_id=? ORDER BY created_at",
                sid,
            ):
                b["elements"] = parse(b.pop("elements_json"), [])
                b["entities"] = parse(b.pop("embedded_entities_json"), [])
                project["boards"].append(b)
            # Retain authored request/reply exchanges as well as the resulting Markdown document.
            for item in report.get("开工实录", []):
                if item["会话"] == sid and item.get("绘图原文"):
                    project["drawingExchange"] = {
                        "request": item["绘图委托"],
                        "reply": item["绘图原文"],
                    }
                if item["会话"] == sid:
                    project["documentExchange"] = {
                        "request": item["文档请求"],
                        "reply": item["文档回复"],
                        "model": item["模型"],
                    }
            commit = proof.get("候选")
            if commit and thread:
                git = ["git", "-C", s["workspace_path"]]
                assert (
                    subprocess.check_output(
                        [*git, "rev-parse", commit + "^{commit}"], text=True
                    ).strip()
                    == commit
                )
                project["diff"] = subprocess.check_output(
                    [
                        *git,
                        "diff",
                        "--no-ext-diff",
                        "--no-textconv",
                        thread["base_commit"],
                        commit,
                    ],
                    encoding="utf8",
                )
                log = report_file.parent / (title + "-独立门禁.log")
                if log.exists():
                    raw = log.read_bytes()
                    assert (
                        hashlib.sha256(raw).hexdigest()
                        == proof["独立验收"]["日志SHA256"]
                    )
                    project["log"] = raw.decode("utf8")
            probe = report_file.parent / (title + "-夹具连接探针.json")
            if probe.is_file():
                measured = json.loads(probe.read_text(encoding="utf-8-sig"))
                assert measured["候选"] == commit
                project["extraProof"] = [
                    {
                        "title": "评审追问：正常返回和断言提前退出后，连接是否还能查询？",
                        "text": json.dumps(measured, ensure_ascii=False, indent=2),
                    }
                ]
            targeted = report_file.parent / (title + "-定向验收.log")
            if targeted.is_file():
                project.setdefault("extraProof", []).append(
                    {
                        "title": "独立克隆追加的定向测试原始输出",
                        "text": targeted.read_text(encoding="utf-8-sig"),
                    }
                )
            result["projects"].append(project)
        assert len(result["projects"]) == len(sessions)
        return result
    finally:
        db.close()


def write_archive(data, out):
    out.mkdir(parents=True, exist_ok=True)

    def safe_title(title):
        return re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", title).strip(" .")[:65]

    for project in data["projects"]:
        folder = out / "原始材料" / ("工程 " + safe_title(project["name"]))
        folder.mkdir(parents=True, exist_ok=True)
        for i, doc in enumerate(project["documents"], 1):
            path = folder / (f"文档 {i:02d} " + safe_title(doc["title"]) + ".md")
            path.write_bytes(doc["text"].encode("utf8"))
        for i, meeting in enumerate(project["meetings"], 1):
            parts = ["# " + meeting["title"], "会议记录 " + meeting["id"]]
            for turn in meeting["turns"]:
                parts.extend(
                    [
                        "## " + turn["speaker"],
                        turn["at"] + "  " + str(turn.get("model") or ""),
                        turn["text"],
                    ]
                )
            path = folder / (f"会议 {i:02d} " + safe_title(meeting["title"]) + ".md")
            path.write_bytes(("\n\n".join(parts) + "\n").encode("utf8"))
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    for name, content in [
        ("history.json", payload),
        (
            "index.html",
            Path(__file__)
            .with_name("delivery-history.html")
            .read_text(encoding="utf8")
            .replace(
                "DELIVERY_PAYLOAD",
                payload.replace("<", "\\u003c")
                .replace("\u2028", "\\u2028")
                .replace("\u2029", "\\u2029"),
            ),
        ),
    ]:
        temp = out / (name + ".tmp")
        temp.write_text(content, encoding="utf8")
        temp.replace(out / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["db", "report", "output"]:
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    data = assemble(args.db, args.report)
    write_archive(data, args.output)
