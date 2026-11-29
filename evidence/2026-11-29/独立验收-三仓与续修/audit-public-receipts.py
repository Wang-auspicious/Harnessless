"""Audit published counts against pinned Git objects. Requires Python 3 and Git."""
import argparse
import collections
import hashlib
import json
import subprocess
from pathlib import Path, PurePosixPath


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path, help="Vaultstream public evidence directory")
    parser.add_argument("cctv", type=Path, help="Local checkout containing the pinned CCTV objects")
    args = parser.parse_args()
    ref = load(args.archive / "cctv-reference.json")
    revision = ref["CCTV 提交"]
    listing = git(args.cctv, "ls-tree", "-rz", revision, "--", "age/testdata")
    files = {}
    for entry in listing.split(b"\0"):
        if not entry:
            continue
        meta, path = entry.split(b"\t", 1)
        mode, kind, oid = meta.decode().split()
        assert kind == "blob"
        raw = git(args.cctv, "cat-file", "blob", oid)
        identity = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\0" + raw).hexdigest()
        assert identity == oid
        name = PurePosixPath(path.decode()).name
        assert name not in files
        files[name] = hashlib.sha256(raw).hexdigest()
    phases = {}
    populations = []
    for phase in ("a", "b"):
        receipt = load(args.archive / ("cctv-" + phase + ".json"))
        rows = receipt["结果"]
        assert receipt["CCTV 提交"] == revision and len(rows) == len(files)
        assert {r["向量"] for r in rows} == set(files)
        outcomes = collections.Counter(r["结论"] for r in rows)
        assert all(receipt[k] == n for k, n in outcomes.items())
        ran = {r["向量"] for r in rows if r["结论"] in ("通过", "失败")}
        assert len(ran) == receipt["实际运行"]
        populations.append(ran)
        phases[phase.upper()] = dict(commit=receipt["候选提交"], executed=len(ran), passed=outcomes["通过"],
                                     failed=outcomes["失败"], unsupported=outcomes["不适配"], unexecuted=outcomes["未运行"],
                                     expectedSuccessPassed=sum(r["预期"]=="success" and r["结论"]=="通过" for r in rows))
    assert populations[0] == populations[1]
    assert ref["实际运行"] == len(populations[0])
    assert ref["通过"] == ref["实际运行"] and not ref["失败向量"] and not ref["跳过向量"]
    print(json.dumps(dict(cctvRevision=revision, verifiedRawBlobs=len(files), phases=phases,
                          reference=dict(commit=ref["参考提交"],executed=ref["实际运行"],passed=ref["通过"])),
                     ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
