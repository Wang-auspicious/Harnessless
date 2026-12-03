"""保全产品工人实际导出的提交，并生成独立编译和浏览器复验用回执。"""

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess

spec = importlib.util.spec_from_file_location(
    "blind", Path(__file__).with_name("export-blind-history.py")
)
blind = importlib.util.module_from_spec(spec)
spec.loader.exec_module(blind)


def write(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for n in ["run", "guest-home", "output"]:
        parser.add_argument("--" + n, type=Path, required=True)
    args = parser.parse_args()
    src = args.run
    dest = args.output
    dest.mkdir(exist_ok=True)
    rows = [
        json.loads(l)
        for l in (src / "transfers.jsonl").read_text(encoding="utf8").splitlines()
    ]
    seed = rows[0]["hostCommit"]
    d = rows[-1]
    assert (
        d["op"] == "export"
        and d["hostCommit"] == d["guestCommit"]
        and d["hostTree"] == d["guestTree"]
    )
    repo = args.guest_home / "product-exchange" / d["slot"] / "candidate.git"

    def git(*argv):
        return subprocess.check_output(["git", "-C", str(repo), *argv], encoding="utf8")

    assert (
        git("rev-parse", "refs/heads/product").strip() == d["hostCommit"]
        and git("rev-parse", "refs/heads/product^{tree}").strip() == d["hostTree"]
    )
    bundle = dest / "graphlens-A1.bundle"
    if not bundle.exists():
        git("bundle", "create", str(bundle.resolve()), "refs/heads/product")
    assert (
        git("bundle", "list-heads", str(bundle.resolve())).split()[0] == d["hostCommit"]
    )
    model = "opencode-go/deepseek-v4.1-flash"
    write(
        dest / "receipt.json",
        {
            "arm": "A1",
            "target": "graphlens",
            "model": model,
            "commit": d["hostCommit"],
            "tree": d["hostTree"],
            "sources": {bundle.name: hashlib.sha256(bundle.read_bytes()).hexdigest()},
        },
    )
    write(
        dest / "campaign.json",
        {
            "model": model,
            "jobs": [
                {
                    "target": "graphlens",
                    "arm": "A1",
                    "receipt": "receipt.json",
                    "browser": True,
                }
            ],
        },
    )
    db = sqlite3.connect(
        (src / "data" / "harnessless.sqlite").resolve().as_uri() + "?mode=ro", uri=True
    )
    tid, source = db.execute("SELECT id,source_post_id FROM chief_threads").fetchone()
    original = db.execute(
        "SELECT content,created_at FROM v4_collab_posts WHERE id=?", (source,)
    ).fetchone()
    events = [
        {"kind": k, "data": json.loads(data), "at": t}
        for k, data, t in db.execute(
            "SELECT kind,data_json,created_at FROM chief_thread_events WHERE thread_id=? ORDER BY id",
            (tid,),
        )
    ]
    result = blind.read(src / "result.json")
    db.close()
    write(
        dest / "施工实录.json",
        {
            "来源": source,
            "工人": tid,
            "原始委托": original[0],
            "提交时间": original[1],
            "起点": seed,
            "候选": d["hostCommit"],
            "投递状态": result["status"],
            "结束原因": result.get("error"),
            "公开执行对话": blind.worker_messages(src, tid),
            "产品事件": events,
            "完整差异": git("diff", "--no-textconv", seed, d["hostCommit"]),
        },
    )
