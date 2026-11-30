"""在一次性客体临时目录启动候选服务，执行公开功能检查，然后关闭同一进程。"""

import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time

config = json.loads(sys.argv[1])
with tempfile.TemporaryDirectory(prefix="service-smoke-") as scratch:
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    token = secrets.token_hex(16)
    values = {
        "server": str(Path(scratch) / "shortmark"),
        "database": str(Path(scratch) / "test.sqlite"),
        "port": port,
        "token": token,
    }

    def argv(key):
        args = config[key]
        if (
            not isinstance(args, list)
            or not args
            or not all(isinstance(s, str) for s in args)
        ):
            raise ValueError("服务入口必须为非空参数数组")
        return [s.format_map(values) for s in args]

    subprocess.run(argv("build"), check=True, timeout=80)
    child = subprocess.Popen(
        argv("start"), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )
    try:
        for _ in range(200):
            if child.poll() is not None:
                raise RuntimeError("候选服务在监听前退出")
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.1)
        else:
            raise TimeoutError("候选服务未开始监听")
        subprocess.run(
            [
                sys.executable,
                "/public/05_PUBLIC_SMOKE_CHECK.py",
                "http://127.0.0.1:" + str(port),
            ],
            check=True,
            timeout=40,
            env={**os.environ, "SHORTMARK_TEST_TOKEN": token},
        )
    finally:
        child.terminate()
        try:
            child.wait(timeout=4)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
