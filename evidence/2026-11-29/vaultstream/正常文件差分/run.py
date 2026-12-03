"""Rebuild the fixed age reference and both candidate phases locally."""
import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from time import monotonic
from zipfile import ZipFile


BUNDLE_SHA256 = "f0af40045f0f1ac02e8390dc686723ae3bc7faa799c4f4a821389a27268ce0cd"
GOLD = "b74dce4cdbe35b5e5f66c06d9612b72f89028758"
PHASES = (
    ("A", "harnessless/sw-08146468-146468", "3f237c2639c8635e47e8043d8430ed669b7a43ad"),
    ("B", "harnessless/sw-bd54c4cf-54c4cf", "f11b2ccb3043b8fcffe1ba0de896401435f17f4b"),
)
HERE = Path(__file__).resolve().parent
ENV = {
    **os.environ,
    "CGO_ENABLED": "0",
    "GOFLAGS": "",
    "GOPROXY": "off",
    "GOSUMDB": "off",
    "GOTOOLCHAIN": "local",
    "GOVCS": "*:off",
    "GOWORK": "off",
    "GOMAXPROCS": "2",
    "GIT_CONFIG_COUNT": "0",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_TERMINAL_PROMPT": "0",
}
for git_setting in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"):
    ENV.pop(git_setting, None)


def execute(cwd, *args, expected=(0,)):
    try:
        result = subprocess.run(args, cwd=cwd, env=ENV, capture_output=True, timeout=180)
    except subprocess.TimeoutExpired as error:
        raise RuntimeError(f"{Path(args[0]).name} 超时") from error
    if result.returncode not in expected:
        # Git/build stderr may contain a local absolute path and is excluded.
        raise RuntimeError(f"{Path(args[0]).name} {args[1]} 退出码 {result.returncode}")
    return result


def archive(repo, commit, output):
    payload = execute(repo, "git", "-c", "core.autocrlf=false", "archive", "--format=zip", commit).stdout
    with ZipFile(BytesIO(payload)) as snapshot:
        snapshot.extractall(output)


def compile_evaluator(workspace, gold, candidate):
    workspace.mkdir()
    (workspace / "go.mod").write_text(
        "module vaultstreamnormaldiff\n\ngo 1.27.0\n\n"
        "require (\n  filippo.io/age v0.0.0\n  vaultstream v0.0.0\n)\n"
        f"replace filippo.io/age => {json.dumps(gold.as_posix(), ensure_ascii=False)}\n"
        f"replace vaultstream => {json.dumps(candidate.as_posix(), ensure_ascii=False)}\n",
        encoding="utf-8",
    )
    (workspace / "main.go").write_bytes((HERE / "normal_file_differential.go").read_bytes())
    binary = workspace / ("differential.exe" if os.name == "nt" else "differential")
    execute(workspace, "go", "build", "-mod=mod", "-trimpath", "-o", str(binary), ".")
    return binary


def verify_counts(data, count, successful):
    if data["samples"] != count or sum(data["size_groups"].values()) != count:
        raise RuntimeError("输入样本数不符")
    recipients = data["recipient_groups"]
    if sum(recipients.values()) != count:
        raise RuntimeError("收件人样本数不符")
    checks = sum(int(k) * frequency for k, frequency in recipients.items())
    if set(data["producers"]) != {"gold", "candidate"}:
        raise RuntimeError("加密生产方缺失")
    expected_directions = {
        "gold_to_gold", "gold_to_candidate", "candidate_to_gold", "candidate_to_candidate",
    }
    if set(data["directions"]) != expected_directions:
        raise RuntimeError("双向比较或同源校准缺失")
    cross_failures = [
        count - data["directions"][name]["passed_samples"]
        for name in ("gold_to_candidate", "candidate_to_gold")
    ]
    if not max(cross_failures) <= data["cross_difference_samples"] <= min(count, sum(cross_failures)):
        raise RuntimeError("双向差异的合并样本数不符")
    all_checks_passed = True
    for name, direction in data["directions"].items():
        producer = data["producers"][name.split("_to_")[0]]
        if (
            producer["attempted"] != count
            or producer["succeeded"] + sum(producer["failures"].values()) != count
            or direction["scheduled_samples"] != count
            or direction["scheduled_recipient_checks"] != checks
            or direction["compared_samples"] != producer["succeeded"]
            or direction["attempted_recipient_checks"] + direction["failures"].get("blocked_by_producer", 0) != checks
            or direction["matched_recipient_checks"] + sum(direction["failures"].values()) != checks
        ):
            raise RuntimeError("执行数、阻塞数与计划分母不符")
        all_checks_passed = all_checks_passed and (
            direction["passed_samples"] == count and direction["matched_recipient_checks"] == checks
        )
    if successful != all_checks_passed:
        raise RuntimeError("退出码与逐层通过数不符")


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("--gold", type=Path, required=True, help="本地 age Git 仓")
    options.add_argument("--bundle", type=Path, default=HERE.parent / "vaultstream-ab.bundle")
    options.add_argument("--samples", type=int, default=10000)
    options.add_argument("--output", type=Path, required=True)
    args = options.parse_args()
    if not 1 <= args.samples <= 10000:
        options.error("--samples 必须在 1 到 10000 之间")
    gold = args.gold.resolve(strict=True)
    bundle = args.bundle.resolve(strict=True)
    if sha256(bundle.read_bytes()).hexdigest() != BUNDLE_SHA256:
        raise RuntimeError("A/B bundle 哈希不符")
    if execute(gold, "git", "cat-file", "-t", GOLD).stdout.strip() != b"commit":
        raise RuntimeError("缺少固定 Gold 提交")

    start = monotonic()
    receipt = {
        "gold_commit": GOLD,
        "bundle_sha256": BUNDLE_SHA256,
        "go_version": execute(HERE, "go", "version").stdout.decode().strip(),
        "gomaxprocs": 2,
        "samples_per_phase": args.samples,
        "phases": {},
    }
    passed = True
    corpora = set()
    with TemporaryDirectory(prefix="vaultstream-normal-diff-") as folder:
        scratch = Path(folder)
        gold_snapshot = scratch / "age"
        archive(gold, GOLD, gold_snapshot)
        restored = scratch / "restored"
        execute(scratch, "git", "init", "--quiet", str(restored))
        execute(restored, "git", "bundle", "verify", str(bundle))
        for phase, ref, commit in PHASES:
            phase_start = monotonic()
            local = f"refs/heads/vaultstream-{phase.lower()}"
            execute(restored, "git", "fetch", "--quiet", "--no-tags", str(bundle), f"refs/heads/{ref}:{local}")
            observed = execute(restored, "git", "rev-parse", local).stdout.decode().strip()
            if observed != commit:
                raise RuntimeError(f"{phase} SHA 与冻结记录不符")
            candidate = scratch / f"candidate-{phase.lower()}"
            archive(restored, commit, candidate)
            evaluator = scratch / f"runner-{phase.lower()}"
            binary = compile_evaluator(evaluator, gold_snapshot, candidate)
            result = execute(evaluator, str(binary), "-samples", str(args.samples), expected=(0, 1))
            data = json.loads(result.stdout)
            verify_counts(data, args.samples, result.returncode == 0)
            corpora.add(data["corpus_sha256"])
            receipt["phases"][phase] = {
                "candidate_commit": commit,
                "passed": result.returncode == 0,
                "total_ms_including_restore_and_build": round((monotonic() - phase_start) * 1000, 3),
                **data,
            }
            passed = passed and result.returncode == 0
    if len(corpora) != 1:
        raise RuntimeError("A/B 语料摘要不一致")
    receipt["total_ms_including_restore_and_build"] = round((monotonic() - start) * 1000, 3)
    receipt["passed"] = passed
    args.output.write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    return int(not passed)


if __name__ == "__main__":
    raise SystemExit(main())
