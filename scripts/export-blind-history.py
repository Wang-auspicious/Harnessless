"""从原始产品数据库、对应冻结候选与独立编译回执生成可在交付现场查看的盲建档案。"""
import argparse
import datetime
import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile

spec = importlib.util.spec_from_file_location("delivery",Path(__file__).with_name("export-delivery-history.py"))
delivery=importlib.util.module_from_spec(spec)
spec.loader.exec_module(delivery)

def read(p):return json.loads(p.read_text(encoding="utf-8-sig"))
def git(repo,*args):return subprocess.check_output(["git","-C",str(repo),"-c","core.quotepath=false",*args],encoding="utf8")
def stamp(ms):return datetime.datetime.fromtimestamp(ms/1000, datetime.timezone.utc).isoformat()
def build(run, evidence, target):
    arm=target+"-A2"
    frozen=evidence/"冻结候选和指标"/arm
    result=read(frozen/"result.json")
    original=read(run/"result.json")
    assert all(original[k]==result[k] for k in ("arm","target","slot","status","budgetUsage","finishedAt","setupStartedAt","contractDigest"))
    commit=read(frozen/"receipt.json")["commit"]
    # These are greenfield projects. Compare the frozen sources to an explicitly empty tree.
    gate_dir=evidence/"九组独立编译"/arm
    gate=read(gate_dir/"G1.json")
    assert gate["commit"]==commit
    log=(gate_dir/gate["log"]).read_bytes()
    assert hashlib.sha256(log).hexdigest()==gate["logSha256"]
    database=run/"data"/"forgeops.sqlite"
    with sqlite3.connect(database.resolve().as_uri()+"?mode=ro",uri=True) as db:
        rows=db.execute("SELECT DISTINCT source_post_id FROM chief_threads").fetchall()
    assert len(rows)==1
    source=rows[0][0]
    report={"源帖":source,"开始":stamp(result["setupStartedAt"]),"结束":stamp(result["finishedAt"]),"完成":True,"当前测试范围通过":False,"项目":[]}
    h=delivery.assemble(database,run/"result.json",report)
    p,=h["projects"]
    assert p["name"]==target
    h["title"]=target+" · 完整项目盲建 A2"
    p["evidence"]={"候选":commit,"错误":"正式产品交付没有闭环。以下命令和日志只对应 G1 独立编译。","独立验收":{"命令":" ".join(gate["command"]),"退出码":gate["exitCode"],"日志SHA256":gate["logSha256"]}}
    p["log"]=log.decode("utf8");p["base"]="空源码树（整项目初建）"
    p["extraProof"]=[{"title":"冻结时的产品运行记录","text":json.dumps(read(frozen/"运行观测.json"),ensure_ascii=False,indent=2)}]
    if target=="vaultstream":p["extraProof"].append({"title":"19 个公开 X25519 正向互操作向量","text":json.dumps(read(evidence/"正向协议互操作"/"A2.json"),ensure_ascii=False,indent=2)})
    with tempfile.TemporaryDirectory(prefix="blind-history-") as td:
        git(td,"init","--quiet");git(td,"fetch","--quiet",str((frozen/(arm+".bundle")).resolve()),"refs/heads/product")
        assert git(td,"rev-parse","FETCH_HEAD").strip()==commit
        base=subprocess.check_output(["git","-C",td,"mktree"],input=b"").decode().strip()
        p["diff"]=git(td,"diff","--no-ext-diff","--no-textconv",base,commit,"--",".",":(exclude)external-interop/testdata/secret.key")
        if target=="vaultstream":p["diff"]+="\n测试身份文件 external-interop/testdata/secret.key 的内容省略，原件保存在冻结 bundle。\n"
        for name in git(td,"ls-tree","-r","--name-only",commit).splitlines():
            if name.lower().endswith(".md"):
                p["documents"].append({"id":commit+":"+name,"kind":"document","title":name,"at":h["end"],"author":"冻结候选文件","text":git(td,"show",commit+":"+name)})
    for line in (run/"guest-tools.jsonl").read_text(encoding="utf8").splitlines():
        row=json.loads(line)
        if row.get("event")=="start":p["events"].append({"id":"guest-"+row["id"],"kind":"工具调用","at":(stamp(row["at"]) if isinstance(row["at"],(int,float)) else row["at"]),"data":{"summary":row["tool"],"argumentDigest":row["argumentDigest"]}})
        if row.get("event")=="end":p["events"].append({"id":"guest-end-"+row["id"],"kind":"工具返回","at":(stamp(row["at"]) if isinstance(row["at"],(int,float)) else row["at"]),"data":{"summary":"完成" if row["ok"] else "失败","callId":row["id"]}})
    return h
if __name__=="__main__":
    ap=argparse.ArgumentParser(description=__doc__)
    for key in ["run","evidence","output","target"]:ap.add_argument("--"+key,required=True)
    a=ap.parse_args()
    record=build(Path(a.run),Path(a.evidence),a.target)
    path=Path(a.output)/"冻结后复核.json"
    if path.is_file():
        later=read(path);project=record["projects"][0]
        assert later["候选"]==project["evidence"]["候选"]
        project["meetings"].append(later["会议"]);project["documents"].extend(later["文档"]);project["boards"].extend(later["白板"])
        project["drawingExchange"]={"request":later["绘图委托"],"reply":later["绘图答复"]}
        project["documentExchange"]={"request":later["规格委托"],"reply":later["规格答复"],"model":later["模型"]}
        project["evidence"]["错误"]+=" 原始运行没有会议。标有冻结后复核的材料是在之后根据同一候选新录制的。"
    delivery.write_archive(record,Path(a.output))
