"""将本项目真实运行的交付记录原子写入本机桌面程序的只读现场目录。"""

import argparse
import json
import os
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


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data", type=Path, required=True)
    args = ap.parse_args()
    root = Path(__file__).resolve().parents[1] / "evidence"
    cases = [
        (root / "整项目交付记录" / n, n + " · 整项目盲建及复核")
        for n in ["vaultstream", "shortmark", "graphlens"]
    ]
    cases.extend(
        [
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
