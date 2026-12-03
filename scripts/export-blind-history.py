"""从原始产品数据库、对应冻结候选与独立编译回执生成可在交付现场查看的盲建档案。"""

import argparse
import base64
import datetime
import hashlib
import importlib.util
import json
import re
from pathlib import Path
import sqlite3
import subprocess
import tempfile

spec = importlib.util.spec_from_file_location(
    "delivery", Path(__file__).with_name("export-delivery-history.py")
)
delivery = importlib.util.module_from_spec(spec)
spec.loader.exec_module(delivery)


def read(p):
    return json.loads(p.read_text(encoding="utf-8-sig"))


def git(repo, *args):
    return subprocess.check_output(
        ["git", "-C", str(repo), "-c", "core.quotepath=false", *args], encoding="utf8"
    )


def stamp(ms):
    return datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).isoformat()


def public_tool_text(text):
    patterns = [
        (
            r"(?s)-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----.*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----",
            "【私钥内容省略】",
        ),
        (r"(?i)AGE-SECRET-KEY-1[0-9A-Z]{45,}", "【测试身份内容省略】"),
        (r"(?:gh[pousr]_[A-Za-z0-9]{32,}|sk-[A-Za-z0-9_-]{40,})", "【凭证内容省略】"),
    ]
    for pattern, placeholder in patterns:
        text = re.sub(pattern, placeholder, text)
    return text


def worker_messages(run, thread):
    path = run / "data" / "chief-pi-sessions" / (thread + ".jsonl")
    if not path.is_file():
        return []
    visible = []
    for i, line in enumerate(path.read_text(encoding="utf8").splitlines()):
        entry = json.loads(line)
        if entry.get("type") != "message":
            continue
        msg = entry["message"]
        role = msg.get("role")
        if role not in ("user", "assistant", "toolResult"):
            continue
        for j, block in enumerate(msg.get("content", [])):
            if not isinstance(block, dict):
                continue
            base = {
                "id": f"{thread}-pi-{i}-{j}",
                "at": entry["timestamp"],
                "kind": "agent",
                "model": msg.get("model", ""),
            }
            if role == "assistant" and block.get("type") == "toolCall":
                visible.append(
                    {
                        **base,
                        "speaker": "实现工人调用 " + block["name"],
                        "text": public_tool_text(
                            json.dumps(
                                block.get("arguments", {}), ensure_ascii=False, indent=2
                            )
                        ),
                    }
                )
                continue
            if block.get("type") != "text" or not block.get("text", "").strip():
                continue
            if role == "toolResult":
                visible.append(
                    {
                        **base,
                        "speaker": "工具返回 · " + msg.get("toolName", "工具"),
                        "text": public_tool_text(block["text"]),
                    }
                )
                continue
            visible.append(
                {
                    "id": f"{thread}-pi-{i}-{j}",
                    "at": entry["timestamp"],
                    "kind": "agent",
                    "model": msg.get("model", ""),
                    "speaker": "实现工人 · "
                    + ("收到的原始委托" if role == "user" else "公开答复"),
                    "text": block["text"],
                }
            )
    return visible


def build(run, evidence, target):
    arm = target + "-A2"
    frozen = evidence / "冻结候选和指标" / arm
    result = read(frozen / "result.json")
    original = read(run / "result.json")
    assert all(
        original[k] == result[k]
        for k in (
            "arm",
            "target",
            "slot",
            "status",
            "budgetUsage",
            "finishedAt",
            "setupStartedAt",
            "contractDigest",
        )
    )
    commit = read(frozen / "receipt.json")["commit"]
    # These are greenfield projects. Compare the frozen sources to an explicitly empty tree.
    gate_dir = evidence / "九组独立编译" / arm
    gate = read(gate_dir / "G1.json")
    assert gate["commit"] == commit
    log = (gate_dir / gate["log"]).read_bytes()
    assert hashlib.sha256(log).hexdigest() == gate["logSha256"]
    database = run / "data" / "harnessless.sqlite"
    with sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True) as db:
        rows = db.execute(
            "SELECT DISTINCT source_post_id FROM chief_threads"
        ).fetchall()
    assert len(rows) == 1
    source = rows[0][0]
    report = {
        "源帖": source,
        "开始": stamp(result["setupStartedAt"]),
        "结束": stamp(result["finishedAt"]),
        "完成": True,
        "当前测试范围通过": False,
        "项目": [],
    }
    h = delivery.assemble(database, run / "result.json", report)
    (p,) = h["projects"]
    assert p["name"] == target
    p["messages"].extend(worker_messages(run, p["thread"]))
    h["title"] = target + " · 完整项目盲建 A2"
    p["evidence"] = {
        "候选": commit,
        "错误": "正式产品交付没有闭环。以下命令和日志只对应 G1 独立编译。",
        "独立验收": {
            "命令": " ".join(gate["command"]),
            "退出码": gate["exitCode"],
            "日志SHA256": gate["logSha256"],
        },
    }
    p["log"] = log.decode("utf8")
    p["base"] = "空源码树（整项目初建）"
    p["extraProof"] = [
        {
            "title": "冻结时的产品运行记录",
            "text": json.dumps(
                read(frozen / "运行观测.json"), ensure_ascii=False, indent=2
            ),
        }
    ]
    if target == "vaultstream":
        p["extraProof"].append(
            {
                "title": "19 个公开 X25519 正向互操作向量",
                "text": json.dumps(
                    read(evidence / "正向协议互操作" / "A2.json"),
                    ensure_ascii=False,
                    indent=2,
                ),
            }
        )
    with tempfile.TemporaryDirectory(prefix="blind-history-") as td:
        git(td, "init", "--quiet")
        git(
            td,
            "fetch",
            "--quiet",
            str((frozen / (arm + ".bundle")).resolve()),
            "refs/heads/product",
        )
        assert git(td, "rev-parse", "FETCH_HEAD").strip() == commit
        base = (
            subprocess.check_output(["git", "-C", td, "mktree"], input=b"")
            .decode()
            .strip()
        )
        p["diff"] = git(
            td,
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            base,
            commit,
            "--",
            ".",
            ":(exclude)external-interop/testdata/secret.key",
        )
        if target == "vaultstream":
            p["diff"] += (
                "\n测试身份文件 external-interop/testdata/secret.key 的内容省略，原件保存在冻结 bundle。\n"
            )
        for name in git(td, "ls-tree", "-r", "--name-only", commit).splitlines():
            if name.lower().endswith(".md"):
                p["documents"].append(
                    {
                        "id": commit + ":" + name,
                        "kind": "document",
                        "title": name,
                        "at": h["end"],
                        "author": "冻结候选文件",
                        "text": git(td, "show", commit + ":" + name),
                    }
                )
    for line in (run / "guest-tools.jsonl").read_text(encoding="utf8").splitlines():
        row = json.loads(line)
        if row.get("event") == "start":
            p["events"].append(
                {
                    "id": "guest-" + row["id"],
                    "kind": "工具调用",
                    "at": (
                        stamp(row["at"])
                        if isinstance(row["at"], (int, float))
                        else row["at"]
                    ),
                    "data": {
                        "summary": row["tool"],
                        "argumentDigest": row["argumentDigest"],
                    },
                }
            )
        if row.get("event") == "end":
            p["events"].append(
                {
                    "id": "guest-end-" + row["id"],
                    "kind": "工具返回",
                    "at": (
                        stamp(row["at"])
                        if isinstance(row["at"], (int, float))
                        else row["at"]
                    ),
                    "data": {
                        "summary": "完成" if row["ok"] else "失败",
                        "callId": row["id"],
                    },
                }
            )
    return h


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    for key in ["run", "evidence", "output", "target"]:
        ap.add_argument("--" + key, required=True)
    a = ap.parse_args()
    record = build(Path(a.run), Path(a.evidence), a.target)
    path = Path(a.output) / "冻结后复核.json"
    if path.is_file():
        later = read(path)
        project = record["projects"][0]
        assert later["候选"] == project["evidence"]["候选"]
        project["meetings"].append(later["会议"])
        project["documents"].extend(later["文档"])
        project["boards"].extend(later["白板"])
        project["drawingExchange"] = {
            "request": later["绘图委托"],
            "reply": later["绘图答复"],
        }
        project["documentExchange"] = {
            "request": later["规格委托"],
            "reply": later["规格答复"],
            "model": later["模型"],
        }
        project["evidence"]["错误"] += (
            " 原始运行没有会议。标有冻结后复核的材料是在之后根据同一候选新录制的。"
        )
    if a.target == "vaultstream":
        transfer = Path(a.output) / "Windows双收件人实测.json"
        if transfer.is_file():
            delivery_check = read(transfer)
            assert delivery_check["候选"] == record["projects"][0]["evidence"]["候选"]
            record["projects"][0]["extraProof"].append(
                {
                    "title": "Windows 原生程序：双收件人、第三人和二进制管道",
                    "text": json.dumps(delivery_check, ensure_ascii=False, indent=2),
                }
            )
    if a.target == "graphlens":
        project = record["projects"][0]
        project["attempts"] = []
        for label, folder, checked in [
            ("A1 · 接入可编辑的图形工作台", "入口续修", "入口独立复验"),
            ("A1 · 编辑后同步节点", "编辑同步续修", "编辑同步独立复验"),
        ]:
            original = Path(a.output) / folder / "施工实录.json"
            gate = Path(a.output) / checked / "graphlens-A1"
            if not (original.exists() and (gate / "公开浏览器实测.json").exists()):
                continue
            attempt = read(original)
            g1 = read(gate / "G1.json")
            assert g1["commit"] == attempt["候选"]
            smoke = read(gate / "公开浏览器实测.json")
            details = read(gate / "public-smoke.json")
            picture = (gate / "public-smoke.png").read_bytes()
            assert (
                picture.startswith(b"\x89PNG")
                and hashlib.sha256(picture).hexdigest()
                == smoke["附件"]["public-smoke.png"]
            )
            project["attempts"].append(
                {
                    "title": label,
                    "at": attempt["提交时间"],
                    "base": attempt["起点"],
                    "candidate": attempt["候选"],
                    "request": attempt["原始委托"],
                    "messages": attempt["公开执行对话"],
                    "diff": attempt["完整差异"],
                    "workerStatus": attempt["投递状态"],
                    "workerError": attempt["结束原因"],
                    "compiled": g1["value"] == 1,
                    "browser": details,
                    "screenshot": "data:image/png;base64,"
                    + base64.b64encode(picture).decode("ascii"),
                }
            )
    if a.target == "shortmark":
        old = Path(a.run).parent / "shortmark-A1-01"
        frozen = Path(a.evidence) / "冻结候选和指标" / "shortmark-A1"
        checked = Path(a.evidence) / "短链服务公开抽检" / "shortmark-A1"
        g1 = read(checked / "G1.json")
        proof = read(checked / "公开短链实测.json")
        raw = (checked / proof["日志"]).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == proof["SHA256"]
        with sqlite3.connect(
            (old / "data/harnessless.sqlite").resolve().as_uri() + "?mode=ro", uri=True
        ) as db:
            tid, source = db.execute(
                "SELECT id,source_post_id FROM chief_threads"
            ).fetchone()
            prompt, at = db.execute(
                "SELECT content,created_at FROM v4_collab_posts WHERE id=?", (source,)
            ).fetchone()
        result = read(frozen / "运行观测.json")
        with tempfile.TemporaryDirectory() as td:
            git(td, "init", "--quiet")
            git(
                td,
                "fetch",
                "--quiet",
                str((frozen / "shortmark-A1.bundle").resolve()),
                "refs/heads/product",
            )
            assert git(td, "rev-parse", "FETCH_HEAD").strip() == g1["commit"]
            empty = (
                subprocess.check_output(["git", "-C", td, "mktree"], input=b"")
                .decode()
                .strip()
            )
            diff = git(
                td, "diff", "--no-ext-diff", "--no-textconv", empty, g1["commit"]
            )
        record["projects"][0]["attempts"] = [
            {
                "title": "A1 · 短链服务的独立启动与实际 HTTP 操作",
                "at": at,
                "base": "空源码树（独立 A1 组）",
                "candidate": g1["commit"],
                "request": prompt,
                "messages": worker_messages(old, tid),
                "diff": diff,
                "workerStatus": result["状态"],
                "workerError": result["停止原因"],
                "compiled": g1["value"] == 1,
                "gateLabel": "HTTP 服务",
                "browser": {
                    "passed": proof["退出码"] == 0,
                    "measured": {
                        "命令": proof["命令"],
                        "日志SHA256": proof["SHA256"],
                        "原始标准输出": raw.split(b"w\x00s\x00l\x00", 1)[0].decode(
                            "utf8", errors="replace"
                        ),
                    },
                },
                "screenshot": "",
            }
        ]
        fixed = Path(a.output) / "Windows续修"
        if (fixed / "Windows书签浏览器.json").is_file():
            interaction = read(fixed / "施工实录.json")
            build_receipt = read(fixed / "Windows构建.json")
            browser = read(fixed / "Windows书签浏览器.json")
            assert (
                interaction["候选"] == build_receipt["候选"]
                and browser["程序SHA256"] == build_receipt["二进制SHA256"]
            )
            posts = [
                {
                    "id": m["id"],
                    "at": m["created_at"],
                    "kind": m["author_kind"],
                    "model": "",
                    "speaker": "Codex · 受托提交"
                    if m["author_kind"] == "human"
                    else m["author_name"],
                    "text": m["content"],
                }
                for m in interaction["消息"]
            ]
            for i, e in enumerate(interaction["工人事件"]):
                if e["kind"] not in (
                    "worker-request",
                    "worker-response",
                    "worker-end",
                    "worker-failed",
                ):
                    continue
                posts.append(
                    {
                        "id": "event-" + str(i),
                        "at": e["at"],
                        "kind": "agent",
                        "model": e["data"].get("model", ""),
                        "speaker": {
                            "worker-request": "实现工人收到的委托",
                            "worker-response": "工人原始答复",
                            "worker-end": "工人交付",
                            "worker-failed": "工人失败",
                        }[e["kind"]],
                        "text": e["data"].get("text")
                        or e["data"].get("summary")
                        or json.dumps(e["data"], ensure_ascii=False),
                    }
                )
            posts.sort(key=lambda m: m["at"])
            picture = (fixed / "Windows书签浏览器.png").read_bytes()
            record["projects"][0]["attempts"].append(
                {
                    "title": "Windows · 修复依赖校验并完成浏览器书签流程",
                    "at": posts[0]["at"],
                    "base": interaction["原始提交"],
                    "candidate": interaction["候选"],
                    "request": interaction["消息"][0]["content"],
                    "messages": posts,
                    "diff": interaction["差异"],
                    "workerStatus": "已取得工人候选与验证回执",
                    "workerError": "",
                    "compiled": True,
                    "browser": {
                        "passed": browser["通过"],
                        "measured": {
                            "用户实际操作": browser["真实操作"],
                            "独立构建": build_receipt,
                        },
                    },
                    "screenshot": "data:image/png;base64,"
                    + base64.b64encode(picture).decode("ascii"),
                }
            )
    delivery.write_archive(record, Path(a.output))
