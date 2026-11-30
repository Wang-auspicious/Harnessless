"""把冻结的 A0 / A1 / A2 原始运行转换成 ForgeBench 的评价侧回执。"""

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save(path, value):
    with path.open("x", encoding="utf-8", newline="\n") as f:
        json.dump(value, f, ensure_ascii=False, indent=2)
        f.write("\n")
    return {"file": path.name, "sha256": digest(path)}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()


def collect(item, base, output):
    target, arm = item["target"], item["arm"]
    assert target in ("shortmark", "graphlens", "vaultstream") and arm in (
        "A0",
        "A1",
        "A2",
    )
    source = (base / item["run"]).resolve()
    dest = output / (target + "-" + arm)
    dest.mkdir()
    model = "opencode-go/deepseek-v4.1-flash"
    files, metrics = {}, {}
    gitdir = None
    if arm == "A0":
        summary, stage = read(source / "summary.json"), read(source / "stage-A.json")
        assert summary["case"] == stage["target"] == target and summary[
            "modelIdentities"
        ] == [model]
        commit, tree = stage["candidateGitSha"], stage["sourceTree"]
        duration, tokens = (
            summary["wallSeconds"],
            summary["providerUsage"]["totalTokens"],
        )
        observed = {
            "状态": stage["state"] if "state" in stage else "已冻结",
            "阶段B": read(source / "stage-B.json").get("state"),
        }
        bundle = source / stage["bundle"]
        for name in ["summary.json", "stage-A.json", "stage-B.json"]:
            shutil.copyfile(source / name, dest / name)
            files[name] = digest(dest / name)
        # A failed mandatory compile proves G1 failed. A successful partial compile cannot prove it passed.
        for i, check in enumerate(stage["commands"]):
            log = source / check["log"]
            assert digest(log) == check["logSha256"]
            args = check["argv"]
            if check["exit"] and (
                args[:2] in (["go", "build"], ["go", "vet"]) or "--strict" in args
            ):
                prooflog = dest / ("G1-命令-" + str(i) + ".log")
                shutil.copyfile(log, prooflog)
                metrics["G1"] = save(
                    dest / "G1.json",
                    {
                        "target": target,
                        "arm": arm,
                        "commit": commit,
                        "tree": tree,
                        "metric": "G1",
                        "value": 0,
                        "exitCode": check["exit"],
                        "command": args,
                        "log": prooflog.name,
                        "logSha256": digest(prooflog),
                    },
                )
                break
    else:
        run, contract = read(source / "result.json"), read(source / "contract.json")
        assert (
            run["arm"] == arm
            and run["target"] == target
            and contract["contract"]["model"] == model
        )
        ledger = [
            json.loads(line)
            for line in (source / "model-usage.jsonl").read_text().splitlines()
            if line
        ]
        assert ledger and all(r["model"] == model for r in ledger)
        duration = (
            run["finishedAt"]
            - run["budgetUsage"].get("workStartedAt", run["setupStartedAt"])
        ) / 1000
        tokens = run["budgetUsage"]["reportedTokens"]
        observed = {
            "状态": run["status"],
            "停止原因": run.get("error"),
            "合同摘要": run["contractDigest"],
        }
        gitdir = (base / item["exchange"]).resolve()
        transfer = (
            (gitdir.parent / "transfers.jsonl")
            .read_text(encoding="utf-8")
            .strip()
            .splitlines()
        )
        receipt = json.loads(transfer[-1])
        assert receipt["slot"] == run["slot"]
        commit, tree = receipt["hostCommit"], receipt["hostTree"]
        assert receipt["guestCommit"] == commit and receipt["guestTree"] == tree
        assert git(gitdir, "rev-parse", "refs/heads/product") == commit
        for name in [
            "result.json",
            "contract.json",
            "model-usage.jsonl",
            "gates.jsonl",
            "product-events.json",
        ]:
            if not (source / name).is_file():
                continue
            if name == "result.json":
                # Archive the result without a local path or a raw subprocess traceback.
                safe = {
                    k: run.get(k)
                    for k in [
                        "arm",
                        "target",
                        "slot",
                        "status",
                        "budgetUsage",
                        "setupStartedAt",
                        "finishedAt",
                        "contractDigest",
                    ]
                }
                safe["停止原因"] = (run.get("error") or "").splitlines()[0][:180]
                save(dest / name, safe)
                observed["停止原因"] = safe["停止原因"]
            elif name == "product-events.json":
                safe = [
                    {k: event.get(k) for k in ("threadId", "id", "kind")}
                    for event in read(source / name)
                ]
                save(dest / name, safe)
            else:
                shutil.copyfile(source / name, dest / name)
            files[name] = digest(dest / name)
        bundle = dest / (target + "-" + arm + ".bundle")
        git(gitdir, "bundle", "create", str(bundle), "refs/heads/product")
    if bundle.parent != dest:
        shutil.copyfile(bundle, dest / bundle.name)
    files[bundle.name] = digest(dest / bundle.name)
    with tempfile.TemporaryDirectory(prefix="forge-eval-") as scratch:
        repo = Path(scratch) / "candidate.git"
        subprocess.run(
            ["git", "clone", "--quiet", "--bare", str(dest / bundle.name), str(repo)],
            check=True,
        )
        assert git(repo, "rev-parse", commit + "^{tree}") == tree
        count = (
            int(git(repo, "ls-tree", "-r", "--name-only", commit).count("\n")) + 1
            if git(repo, "ls-tree", commit)
            else 0
        )
        if count:
            args = [
                "node",
                str(Path(__file__).with_name("forgebench-static.mjs")),
                "--repo",
                str(repo),
                "--commit",
                commit,
                "--gold",
                str((base / item["gold"]).resolve()),
                "--baseline",
                item["baseline"],
                "--arm",
                arm,
                "--target",
                target,
                "--output",
                str(dest),
            ]
            result = subprocess.run(args)
            assert result.returncode in (0, 1) and (dest / "G4.json").is_file()
            metrics["G4"] = {"file": "G4.json", "sha256": digest(dest / "G4.json")}
    observed.update({"总秒数": round(duration, 3), "报告令牌": tokens, "文件数": count})
    save(dest / "运行观测.json", observed)
    files["运行观测.json"] = digest(dest / "运行观测.json")
    save(
        dest / "receipt.json",
        {
            "target": target,
            "arm": arm,
            "model": model,
            "commit": commit,
            "tree": tree,
            "metrics": metrics,
            "observed": {"file": "运行观测.json", "sha256": files["运行观测.json"]},
            "sources": files,
        },
    )
    return {
        "target": target,
        "arm": arm,
        "receipt": str((dest / "receipt.json").relative_to(output)),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=False)
    entries = read(args.config)["jobs"]
    keys = [(entry["target"], entry["arm"]) for entry in entries]
    assert len(set(keys)) == len(entries)
    jobs = [collect(i, args.config.resolve().parent, out) for i in entries]
    save(
        out / "campaign.json",
        {"model": "opencode-go/deepseek-v4.1-flash", "jobs": jobs},
    )
