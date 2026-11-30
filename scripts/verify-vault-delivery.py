"""核对冻结候选在 Windows 独立进程中通过管道给两名收件人交付文件。"""

import argparse
import hashlib
import json
import subprocess
import tempfile
from pathlib import Path


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def invoke(command, content=b""):
    return subprocess.run(command, input=content, capture_output=True, timeout=120)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    for n in ["bin", "repo", "output"]:
        ap.add_argument("--" + n, type=Path, required=True)
    a = ap.parse_args()
    binary = (a.bin / "vstream.exe").resolve()
    keygen = (a.bin / "keygen.exe").resolve()
    head = subprocess.check_output(
        ["git", "-C", str(a.repo), "rev-parse", "HEAD"], text=True
    ).strip()
    assert not subprocess.check_output(
        ["git", "-C", str(a.repo), "status", "--porcelain"]
    )
    result = {
        "候选": head,
        "运行系统": "Windows",
        "加密程序SHA256": sha(binary.read_bytes()),
        "生成身份程序SHA256": sha(keygen.read_bytes()),
        "用例": [],
    }
    with tempfile.TemporaryDirectory(prefix="文件交付-") as tmp:
        keys = []
        for role in ["甲", "乙", "第三人"]:
            identity = Path(tmp) / role
            created = invoke([keygen, "-o", identity])
            created.check_returncode()
            key = invoke([keygen, "-y", identity])
            key.check_returncode()
            keys.append((identity, key.stdout.decode("ascii").strip()))
        for name, raw in [
            ("空文件", b""),
            ("中文及空字节", "抄送两位收件人。".encode() + b"\x00\xff"),
            (
                "跨块二进制",
                hashlib.shake_256(b"forge-independent-stream-test").digest(4194311),
            ),
        ]:
            for armor in [False, True]:
                encrypted = invoke(
                    [
                        binary,
                        *(["-a"] if armor else []),
                        "-r",
                        keys[0][1],
                        "-r",
                        keys[1][1],
                    ],
                    raw,
                )
                case = {
                    "输入": name,
                    "字节数": len(raw),
                    "明文SHA256": sha(raw),
                    "文本封装": armor,
                    "加密退出码": encrypted.returncode,
                    "密文字节数": len(encrypted.stdout),
                    "密文SHA256": sha(encrypted.stdout),
                    "解密": [],
                }
                for (identity, _), role in zip(keys, ["甲", "乙", "第三人"]):
                    decrypted = invoke([binary, "-d", "-i", identity], encrypted.stdout)
                    case["解密"].append(
                        {
                            "身份": role,
                            "退出码": decrypted.returncode,
                            "输出字节数": len(decrypted.stdout),
                            "输出SHA256": sha(decrypted.stdout),
                            "与源文件相同": decrypted.stdout == raw,
                            "错误输出": decrypted.stderr.decode(
                                "utf8", errors="replace"
                            )[:300],
                        }
                    )
                outcomes = case["解密"]
                case["通过"] = (
                    encrypted.returncode == 0
                    and all(
                        x["退出码"] == 0 and x["与源文件相同"] for x in outcomes[:2]
                    )
                    and outcomes[2]["退出码"] != 0
                    and outcomes[2]["输出字节数"] == 0
                )
                result["用例"].append(case)
    result["通过"] = all(x["通过"] for x in result["用例"])
    a.output.write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf8"
    )
    raise SystemExit(0 if result["通过"] else 1)
