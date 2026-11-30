"""在独立客体中检验冻结的 Go/TS 候选。只执行预定编译器与静态检查。"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import shutil
import uuid


def read(file):
    return json.loads(file.read_text(encoding="utf-8-sig"))


def save(file, data):
    with file.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(data, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    return {"file": file.name, "sha256": hashlib.sha256(file.read_bytes()).hexdigest()}


def verify(guest_home, source, dest, job):
    receipt = read(source)
    arm, target, commit, tree = (
        receipt[k] for k in ("arm", "target", "commit", "tree")
    )
    assert arm == job["arm"] and target == job["target"]
    assert re.fullmatch("[a-f0-9]{40}", commit) and re.fullmatch("[a-f0-9]{40}", tree)
    (bundle,) = [
        source.parent / name for name in receipt["sources"] if name.endswith(".bundle")
    ]
    assert (
        hashlib.sha256(bundle.read_bytes()).hexdigest()
        == receipt["sources"][bundle.name]
    )
    slot = "verify-" + uuid.uuid4().hex[:15]
    dest.mkdir()
    distro = read(guest_home / "instance.json")["distro"]
    assert distro.startswith("ForgeBenchProbe-")
    environment = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in (
            "SYSTEMROOT",
            "WINDIR",
            "PATH",
            "TEMP",
            "TMP",
            "USERPROFILE",
            "LOCALAPPDATA",
            "SYSTEMDRIVE",
            "COMSPEC",
            "PATHEXT",
        )
    }
    environment["WSLENV"] = ""

    def guest(args, **extra):
        return subprocess.run(
            [
                "wsl.exe",
                "-d",
                distro,
                "--user",
                "root",
                "--cd",
                "/",
                "--exec",
                "/usr/local/libexec/enter-worker",
                "/usr/bin/timeout",
                "150",
                *args,
            ],
            env=environment,
            capture_output=True,
            timeout=180,
            **extra,
        )

    def controller(script, *args):
        subprocess.run(
            [sys.executable, str(guest_home / script), *args],
            env=environment,
            check=True,
            timeout=240,
            stdout=subprocess.DEVNULL,
        )

    controller(
        "reserve-product.py",
        "--session",
        slot,
        "--arm",
        "contract-test",
        "--target",
        target,
    )
    try:
        exchange = guest_home / "product-exchange" / slot
        exchange.mkdir()
        bare = exchange / "candidate.git"
        subprocess.run(
            ["git", "clone", "--bare", "--quiet", str(bundle), str(bare)], check=True
        )
        subprocess.run(
            ["git", "-C", str(bare), "update-ref", "refs/heads/product", commit],
            check=True,
        )
        controller(
            "guest-handoff.py",
            "import",
            "--slot",
            slot,
            "--expected-commit",
            commit,
            "--expected-tree",
            tree,
        )
        # Compile a copy. All writes (including dependency links and compiler caches) stay in the guest.
        work = (
            guest(["mktemp", "-d", "/tmp/forge-verify-XXXXXXXX"], check=True)
            .stdout.decode()
            .strip()
        )
        assert re.fullmatch("/tmp/forge-verify-[A-Za-z0-9]+", work)
        guest(
            [
                "/bin/bash",
                "-euo",
                "pipefail",
                "-c",
                'git -C "$1" archive HEAD | tar -xf - -C "$2"',
                "_",
                "/work/" + slot,
                work,
            ],
            check=True,
        )
        files = subprocess.check_output(
            ["git", "-C", str(bare), "ls-tree", "-r", "--name-only", commit], text=True
        ).splitlines()
        checks = []

        def check(module, args):
            label = "命令-" + str(len(list(dest.glob("命令-*.log"))) + 1) + ".log"
            result = guest(
                [
                    "/bin/sh",
                    "-ec",
                    'cd "$1"; shift; exec "$@"',
                    "_",
                    work + "/" + module,
                    "/usr/bin/env",
                    "CGO_ENABLED=0",
                    "GOPROXY=off",
                    "GOSUMDB=off",
                    "GOMAXPROCS=2",
                    *args,
                ]
            )
            # WSL may print a localized NAT banner on stderr. Keep the original byte stream and digest.
            data = result.stdout + result.stderr
            (dest / label).write_bytes(data)
            checks.append(
                {
                    "目录": module,
                    "命令": args,
                    "退出码": result.returncode,
                    "日志": label,
                    "SHA256": hashlib.sha256(data).hexdigest(),
                }
            )

        modules = sorted(
            {Path(p).parent.as_posix() for p in files if Path(p).name == "go.mod"}
        )
        configs = sorted(
            {
                Path(p).parent.as_posix()
                for p in files
                if Path(p).name == "tsconfig.json"
            }
        )
        missing = []
        preparations = []
        if target in ("graphlens", "shortmark"):
            if not configs:
                missing.append("tsconfig.json")
            for module in configs:
                guest(
                    [
                        "/bin/sh",
                        "-ec",
                        'if ! test -e "$1/node_modules" && ! test -L "$1/node_modules"; then ln -s /node_modules "$1/node_modules"; fi',
                        "_",
                        work + "/" + module,
                    ],
                    check=True,
                )
                check(
                    module,
                    [
                        "/node_modules/.bin/tsc",
                        "--noEmit",
                        "--strict",
                        "--noUncheckedIndexedAccess",
                    ],
                )
            # Go projects may embed the frontend build. Prepare it using the registered package entrypoint.
            for package in [p for p in files if Path(p).name == "package.json"]:
                manifest = json.loads(
                    subprocess.check_output(
                        ["git", "-C", str(bare), "show", commit + ":" + package]
                    )
                )
                if not manifest.get("scripts", {}).get("build"):
                    continue
                module = Path(package).parent.as_posix()
                check(module, ["pnpm", "run", "build"])
                preparations.append(checks.pop())
        if target in ("vaultstream", "shortmark"):
            if not modules:
                missing.append("go.mod")
            for module in modules:
                check(module, ["go", "build", "./..."])
                check(module, ["go", "vet", "./..."])
        ok = bool(checks) and not missing and all(x["退出码"] == 0 for x in checks)
        log = save(
            dest / "G1.log",
            {
                "平台": "离线 WSL2 Linux amd64",
                "模块缺失": missing,
                "检查": checks,
                "构建准备": preparations,
                "候选树": tree,
                "候选": commit,
            },
        )
        metric = save(
            dest / "G1.json",
            {
                "target": target,
                "arm": arm,
                "commit": commit,
                "tree": tree,
                "metric": "G1",
                "value": int(ok),
                "exitCode": int(not ok),
                "command": ["python", "scripts/forgebench-arm/controller/verify-build.py", *sys.argv[1:]],
                "log": log["file"],
                "logSha256": log["sha256"],
            },
        )
        browser_requested = target == "graphlens" and job.get("browser")
        built = bool(preparations) and all(step["退出码"] == 0 for step in preparations)
        if browser_requested and not built:
            save(
                dest / "公开浏览器实测.json",
                {
                    "状态": "未启动",
                    "原因": "候选没有通过前端生产构建",
                    "构建准备": preparations,
                },
            )
        if browser_requested and ok and built:
            copy_assets = """
from pathlib import Path
import shutil,sys
root=Path(sys.argv[1])
entries=[p for p in root.rglob('index.html') if not p.is_symlink() and not {'node_modules','.git'}.intersection(p.parts) and {'dist','out','build'}.intersection(p.relative_to(root).parts)]
if not entries:raise SystemExit('无可运行的构建页面')
output=Path(sys.argv[2])/'.cache'/'public-evaluation'/'dist'
output.parent.mkdir(parents=True,exist_ok=True)
shutil.copytree(min(entries,key=lambda p:len(p.parts)).parent,output,symlinks=True)
"""
            guest(["python3", "-c", copy_assets, work, "/work/" + slot], check=True)
            with TemporaryDirectory(prefix="forge-browser-oracle-") as browser_out:
                code = subprocess.run(
                    [
                        sys.executable,
                        str(guest_home / "graph-public-smoke.py"),
                        "A",
                        slot,
                        browser_out,
                    ],
                    timeout=180,
                ).returncode
                proof = {"退出码": code, "附件": {}}
                for name in ("public-smoke.json", "public-smoke.png"):
                    file = Path(browser_out) / name
                    if file.is_file():
                        shutil.copyfile(file, dest / name)
                        proof["附件"][name] = hashlib.sha256(
                            file.read_bytes()
                        ).hexdigest()
                save(dest / "公开浏览器实测.json", proof)
        if target == "shortmark" and ok and job.get("service"):
            check(
                ".",
                [
                    "python3",
                    "-c",
                    Path(__file__)
                    .with_name("service-smoke.py")
                    .read_text(encoding="utf-8"),
                    json.dumps(job["service"]),
                ],
            )
            result = checks.pop()
            result["命令"] = ["service-smoke.py", job["service"]]
            save(dest / "公开短链实测.json", result)
            preparations.append(result)
        if target == "vaultstream":
            check(".", ["python3", "/public/05_PUBLIC_SMOKE_CHECK.py"])
            public_result = checks.pop()
            save(dest / "公开兼容性抽检.json", public_result)
            preparations.append(public_result)
        files = {x["日志"]: x["SHA256"] for x in checks + preparations}
        save(
            dest / "receipt.json",
            {
                "target": target,
                "arm": arm,
                "commit": commit,
                "tree": tree,
                "model": receipt["model"],
                "metrics": {"G1": metric},
                "sources": files,
            },
        )
    finally:
        controller("release-product.py", "--session", slot)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("guest-home", "campaign", "output"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args()
    base = args.campaign.resolve().parent
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=False)
    campaign = read(args.campaign)
    for job in campaign["jobs"]:
        source = (base / job["receipt"]).resolve()
        dest = out / (job["target"] + "-" + job["arm"])
        verify(args.guest_home.resolve(), source, dest, job)
        job["receipt"] = os.path.relpath(source, out).replace(os.sep, "/")
        job["extraReceipts"] = [(dest / "receipt.json").relative_to(out).as_posix()]
        print(job["target"], job["arm"], read(dest / "G1.json")["value"], flush=True)
    save(out / "campaign.json", campaign)
