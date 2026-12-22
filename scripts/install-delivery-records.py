"""将本项目真实运行的交付记录原子写入本机桌面程序的只读现场目录。"""

import argparse
import json
import os
import re
import sqlite3
import subprocess
import tempfile
from pathlib import Path


def replace(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
        temp = Path(f.name)
    try:
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def link_file_sources(target, source_db):
    """Bind installed archive entries to Git objects attested by their original runtime."""
    entries = target / "thread-file-sources"
    source = sqlite3.connect(source_db.resolve().as_uri() + "?mode=ro", uri=True)
    count = 0
    try:
        for archive in (target / "deliveries").glob("*/history.json"):
            record = json.loads(archive.read_bytes())
            for project in record.get("projects", []):
                thread = project.get("thread")
                if not isinstance(thread, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", thread):
                    continue
                row = source.execute(
                    "SELECT t.base_commit, t.worktree_path, r.local_path FROM chief_threads t "
                    "JOIN repositories r ON r.id=t.repo_id WHERE t.id=?", (thread,)
                ).fetchone()
                if not row or row[0] != project.get("base"):
                    continue
                digest = (project.get("evidence") or {}).get("候选")
                if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{40}", digest):
                    continue
                receipts = source.execute(
                    "SELECT data_json FROM chief_thread_events WHERE thread_id=? AND kind='worker-end'", (thread,)
                )
                artifact = next((a for (raw,) in receipts if isinstance(a := json.loads(raw).get("artifact"), dict)
                                 and a.get("commitSha") == digest), None)
                if not artifact or not Path(row[2]).is_dir():
                    continue
                git = ["git", "--no-replace-objects", "-C", row[2]]
                tree = subprocess.run(git + ["rev-parse", "--verify", digest + "^{tree}"],
                                      capture_output=True, text=True, check=False)
                if tree.returncode or tree.stdout.strip() != artifact.get("treeSha"):
                    continue
                if subprocess.run(git + ["merge-base", "--is-ancestor", row[0], digest], capture_output=True).returncode:
                    continue
                entries.mkdir(parents=True, exist_ok=True)
                payload = {"threadId": thread, "base": row[0], "commit": digest, "root": row[2],
                           "originalRoot": row[1], "archive": archive.parent.name}
                replace(entries / (thread + ".json"), json.dumps(payload, ensure_ascii=False).encode())
                count += 1
    finally:
        source.close()
    print(f"Verified Git sources for {count} archived threads.")

if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--source-db", type=Path, help="Original run database for linking archived file previews")
    ap.add_argument("--files-only", action="store_true", help="Link existing archives without reinstalling their conversations")
    args = ap.parse_args()
    if args.files_only:
        if args.source_db is None:
            ap.error("--files-only requires --source-db")
        link_file_sources(args.data, args.source_db)
        raise SystemExit(0)
    root = Path(__file__).resolve().parents[1] / "evidence"
    cases = [
        (root / "整项目交付记录" / n, n + " · 整项目盲建及复核")
        for n in ["vaultstream", "shortmark", "graphlens"]
    ]
    cases.extend(
        [
            (root / "整项目交付记录" / "arithmetic", "中文随机四则运算练习网站 · 冻结与验收复盘"),
            (root / "三仓协作交付" / "现场", "三仓工单 · 总管收尾失败"),
            (root / "协作交付复跑" / "现场", "三仓工单 · 派工、评审与独立复验"),
        ]
    )
    for directory, title in cases:
        path = directory / "history.json"
        data = path.read_bytes()
        record = json.loads(data)
        ident = record.get("intake") or record["source"]
        if not ident.startswith("post-") or not all(
            c.isalnum() or c == "-" for c in ident
        ):
            raise ValueError("记录标识无效")
        target = args.data / "deliveries" / ident
        target.mkdir(parents=True, exist_ok=True)
        old = target / "history.json"
        if old.exists():
            previous = json.loads(old.read_bytes())
            if (previous.get("intake") or previous["source"]) != ident:
                raise ValueError("目录已有其他来源的归档")
        replace(old, data)
        replace(
            target / "metadata.json",
            json.dumps(
                {"title": title, "updatedAt": record["end"] or record["start"]},
                ensure_ascii=False,
            ).encode(),
        )
    if args.source_db:
        link_file_sources(args.data, args.source_db)
