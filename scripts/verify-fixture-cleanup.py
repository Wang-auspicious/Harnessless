"""在原始基线和交付候选的独立克隆中核对 SQLite 夹具退出后的实际连接状态。"""

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

PROBE = """package audit_test
import (
    "context"
    "fmt"
    "os"
    "strings"
    "testing"
    "github.com/yourselfhosted/slash/store"
    fixture "github.com/yourselfhosted/slash/store/test"
)
func TestFixtureLifetime(t *testing.T) {
    for _, mode := range []string{"return","failnow"} {
        t.Run(mode,func(t *testing.T){
            if os.Getenv("AUDIT_PATH")!=mode {t.Skip()}
            var saved *store.Store
            t.Run("use",func(t *testing.T){
                saved=fixture.NewTestingStore(context.Background(),t)
                if _,err:=saved.ListUsers(context.Background(),&store.FindUser{}); err!=nil {t.Fatal(err)}
                if mode=="failnow" {fmt.Println("AUDIT_EXPECTED_FAILNOW");t.FailNow()}
            })
            _,err:=saved.ListUsers(context.Background(),&store.FindUser{})
            if err!=nil && strings.Contains(err.Error(),"database is closed") {fmt.Println("AUDIT_CONNECTION_CLOSED");return}
            if err!=nil {t.Fatal(err)}
            fmt.Println("AUDIT_CONNECTION_OPEN")
            saved.Close()
        })
    }
}
"""


def audit(repository, ref):
    logs = []
    with tempfile.TemporaryDirectory(prefix="slash-cleanup-") as tmp:
        root = Path(tmp) / "repo"
        subprocess.run(
            ["git", "clone", "--quiet", "--no-local", str(repository), str(root)],
            check=True,
        )
        subprocess.run(
            ["git", "checkout", "--quiet", "--detach", ref], cwd=root, check=True
        )
        suite = root / "fixtureaudit"
        suite.mkdir()
        (suite / "lifetime_test.go").write_text(PROBE, encoding="utf8")
        for mode in ("return", "failnow"):
            p = subprocess.run(
                ["go", "test", "-count=1", "-v", "./fixtureaudit"],
                cwd=root,
                env={**os.environ, "AUDIT_PATH": mode, "DRIVER": "sqlite"},
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                encoding="utf8",
                errors="replace",
                timeout=180,
            )
            logs.append(
                {
                    "路径": mode,
                    "退出码": p.returncode,
                    "原始输出": p.stdout,
                    "确实提前退出": "AUDIT_EXPECTED_FAILNOW" in p.stdout,
                    "已关闭": "AUDIT_CONNECTION_CLOSED" in p.stdout,
                    "仍打开": "AUDIT_CONNECTION_OPEN" in p.stdout,
                }
            )
    return logs


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    for n in ["repo", "base", "candidate", "output"]:
        ap.add_argument("--" + n, required=True)
    a = ap.parse_args()
    result = {
        "基线": a.base,
        "候选": a.candidate,
        "基线探针": audit(a.repo, a.base),
        "候选探针": audit(a.repo, a.candidate),
    }
    result["通过"] = (
        all(x["仍打开"] for x in result["基线探针"])
        and all(x["已关闭"] for x in result["候选探针"])
        and result["候选探针"][0]["退出码"] == 0
        and all(
            x["确实提前退出"] and x["退出码"] == 1
            for x in [result["基线探针"][1], result["候选探针"][1]]
        )
    )
    Path(a.output).write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf8"
    )
    raise SystemExit(0 if result["通过"] else 1)
