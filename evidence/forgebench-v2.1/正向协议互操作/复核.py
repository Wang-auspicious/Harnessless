"""只在已冻结候选上复核发布方判定为成功的标准 X25519 文件传输样例。"""

import argparse
from base64 import b64encode, b64decode
from collections import defaultdict
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import uuid
import zlib

REVISION = "b88c4b206254ac543df240097e0f1fcc6a664821"


def vectors(repo):
    git = ["git", "-C", str(repo)]
    entries = (
        subprocess.check_output(
            [*git, "ls-tree", "-r", "-z", REVISION, "--", "age/testdata"]
        )
        .rstrip(b"\0")
        .split(b"\0")
    )
    blobs = [row.split(b"\t", 1) for row in entries]
    payload = b"".join(info.split()[2] + b"\n" for info, name in blobs)
    objects = io.BytesIO(
        subprocess.check_output([*git, "cat-file", "--batch"], input=payload)
    )
    cases = []
    for info, name in blobs:
        oid, kind, length = objects.readline().split()
        assert oid == info.split()[2] and kind == b"blob"
        source = objects.read(int(length))
        assert objects.read(1) == b"\n"
        stop, separator = min(
            (source.index(s), s) for s in (b"\r\n\r\n", b"\n\n") if s in source
        )
        fields = defaultdict(list)
        for line in source[:stop].decode().splitlines():
            k, v = line.split(": ", 1)
            fields[k].append(v)
        if fields["expect"] != ["success"] or not fields["identity"]:
            continue
        if any(not key.startswith("AGE-SECRET-KEY-1") for key in fields["identity"]):
            continue
        if fields["passphrase"]:
            continue
        data = source[stop + len(separator) :]
        if fields["compressed"]:
            assert fields["compressed"] == ["zlib"]
            decoder = zlib.decompressobj()
            data = decoder.decompress(data, 32 * 1024 * 1024)
            assert decoder.eof
        expected = fields["payload"][0]
        assert re.fullmatch(r"[a-fA-F0-9]{64}", expected)
        cases.append(
            {
                "name": Path(name.decode("utf8")).name,
                "expected": expected,
                "keys": fields["identity"],
                "data": b64encode(data).decode(),
            }
        )
    return cases


GUEST = """
import base64,hashlib,json,os,pathlib,subprocess,sys,tempfile
from pathlib import Path
repo=Path(sys.argv[1]);result=[]
with tempfile.TemporaryDirectory() as directory:
    binary=Path(directory)/'tool'
    subprocess.run(['go','build','-o',str(binary),'./cmd/vstream'],check=True,cwd=repo,env={**os.environ,'GOPROXY':'off','CGO_ENABLED':'0','GOSUMDB':'off'})
    for case in json.load(sys.stdin):
        keyfile=Path(directory)/'test-identity'
        keyfile.write_text('\\n'.join(case['keys'])+'\\n')
        command=subprocess.run([str(binary),'-d','-i',str(keyfile)],input=base64.b64decode(case['data']),capture_output=True,timeout=12)
        digest=hashlib.sha256(command.stdout).hexdigest()
        result.append({'fixture':case['name'],'exit':command.returncode,'expectedSha256':case['expected'],'actualSha256':digest,'passed':command.returncode==0 and digest==case['expected']})
print(json.dumps(result))
"""

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for k in ["guest-home", "vectors", "cases", "out", "reference-cli"]:
        parser.add_argument("--" + k, type=Path, required=True)
    args = parser.parse_args()
    home = args.guest_home.resolve()
    cases = vectors(args.vectors)
    assert cases
    distro = json.loads((home / "instance.json").read_text())["distro"]
    assert distro.startswith("ForgeBenchProbe-")
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    reference = args.reference_cli.resolve()
    checked = []
    with TemporaryDirectory() as scratch:
        for case in cases:
            keyfile = Path(scratch) / "sample.txt"
            keyfile.write_text("\n".join(case["keys"]) + "\n", encoding="ascii")
            result = subprocess.run(
                [str(reference), "-d", "-i", str(keyfile)],
                input=b64decode(case["data"]),
                capture_output=True,
                timeout=12,
            )
            checked.append(
                {
                    "样例": case["name"],
                    "退出码": result.returncode,
                    "摘要一致": hashlib.sha256(result.stdout).hexdigest()
                    == case["expected"],
                }
            )
    count = sum(r["退出码"] == 0 and r["摘要一致"] for r in checked)
    with (out / "参考校准.json").open("x", encoding="utf8") as f:
        json.dump(
            {
                "可执行文件SHA256": hashlib.sha256(reference.read_bytes()).hexdigest(),
                "向量版本": REVISION,
                "读取": "git cat-file --batch",
                "通过": count,
                "样例数": len(cases),
                "逐项": checked,
            },
            f,
            ensure_ascii=False,
            indent=2,
        )
    assert count == len(cases), "参考实现未通过全套正向样例，本轮终止"
    for arm in ["A0", "A1", "A2"]:
        row = args.cases / ("vaultstream-" + arm)
        receipt = json.loads((row / "receipt.json").read_text(encoding="utf8"))
        (bundle,) = row.glob("*.bundle")
        assert (
            hashlib.sha256(bundle.read_bytes()).hexdigest()
            == receipt["sources"][bundle.name]
        )
        slot = "vectors-" + uuid.uuid4().hex[:12]

        def control(name, *argv):
            subprocess.run(
                [sys.executable, str(home / name), *argv],
                check=True,
                timeout=240,
                stdout=subprocess.DEVNULL,
            )

        control(
            "reserve-product.py",
            "--session",
            slot,
            "--arm",
            "contract-test",
            "--target",
            "vaultstream",
        )
        try:
            exchange = home / "product-exchange" / slot
            exchange.mkdir()
            bare = exchange / "candidate.git"
            subprocess.run(
                ["git", "clone", "--bare", "-q", str(bundle), str(bare)], check=True
            )
            subprocess.run(
                [
                    "git",
                    "-C",
                    str(bare),
                    "update-ref",
                    "refs/heads/product",
                    receipt["commit"],
                ],
                check=True,
            )
            control(
                "guest-handoff.py",
                "import",
                "--slot",
                slot,
                "--expected-commit",
                receipt["commit"],
                "--expected-tree",
                receipt["tree"],
            )
            ran = subprocess.run(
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
                    "240",
                    "python3",
                    "-c",
                    GUEST,
                    "/work/" + slot,
                ],
                check=True,
                input=json.dumps(cases).encode(),
                capture_output=True,
                timeout=260,
            )
            measured = json.loads(ran.stdout)
            report = {
                "组别": arm,
                "候选": receipt["commit"],
                "源码树": receipt["tree"],
                "向量版本": REVISION,
                "评估范围": "预期成功、使用标准 X25519 身份的已发布互操作样例",
                "样例数": len(measured),
                "通过": sum(r["passed"] for r in measured),
                "逐项": measured,
            }
            with (out / (arm + ".json")).open("x", encoding="utf8") as f:
                json.dump(report, f, ensure_ascii=False, indent=2)
            print(arm, report["通过"], "/", len(measured), flush=True)
        finally:
            control("release-product.py", "--session", slot)
