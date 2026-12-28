"""Real HTTP restart check on dedicated C4 DB and port; no credentials in output."""
import hashlib
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
from sqlalchemy.engine import make_url

ROOT=Path(__file__).resolve().parents[1]
BASE="http://127.0.0.1:8001"
url=make_url(os.environ["DATABASE_URL"])
assert (url.host,url.port,url.database)==("127.0.0.1",55432,"buyer_cabinet_c4_dev1")
with socket.socket() as sock:
    sock.bind(("127.0.0.1",8001))

def start():
    process=subprocess.Popen([sys.executable,"-m","uvicorn","app.main:app","--host","127.0.0.1","--port","8001","--no-access-log"],cwd=ROOT,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        deadline=time.monotonic()+15
        with httpx.Client(base_url=BASE,trust_env=False,timeout=1) as c:
            while time.monotonic()<deadline:
                if process.poll() is not None:
                    raise RuntimeError("Server exited")
                try:
                    if c.get("/api/v2/health").status_code==200:
                        return process
                except httpx.HTTPError:
                    pass
                time.sleep(.15)
        raise RuntimeError("Server not ready")
    except BaseException:
        stop(process)
        raise

def stop(process):
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill();process.wait(timeout=5)

def success(r):
    assert r.status_code in (200,201),r.status_code
    assert r.headers["cache-control"]=="no-store"
    return r.json()

first=start()
try:
    with httpx.Client(base_url=BASE,trust_env=False,timeout=15) as c:
        assert c.get("/api/v1/health").json()=={"status":"ok","database":"ok"}
        s=success(c.post("/api/v2/sessions",json={"initialStage":"matching"}))
        path="/api/v2/sessions/"+s["sessionId"]
        r={"Authorization":"Bearer "+s["readerToken"]}
        w={"Authorization":"Bearer "+s["employeeToken"]}
        original=c.get(path+"/invoice",headers=r)
        assert original.status_code==200 and len(original.content)==79481
        edited=success(c.patch(path+"/items/1",headers=w,json={"expectedRevision":0,"quantity":9}))
        assert edited["invoice"]["status"]=="unavailable"
        issued=success(c.post(path+"/advance",headers=w,json={"expectedRevision":1}))
        doc1=c.get(path+"/invoice",headers=r)
        assert doc1.status_code==200
        success(c.post(path+"/invoice/cancel",headers=w,json={"expectedRevision":2,"confirmed":True}))
        assert c.get(path+"/invoice",headers=r).status_code==409
        success(c.patch(path+"/items/1",headers=w,json={"expectedRevision":3,"quantity":10}))
        saved=success(c.post(path+"/advance",headers=w,json={"expectedRevision":4}))
        doc2=c.get(path+"/invoice",headers=r)
        assert doc2.status_code==200 and doc2.content!=doc1.content
        assert saved["documents"][0]["cancelledAt"] is not None
        assert saved["invoice"]["totalKopecks"]==13586200
finally:
    stop(first)

second=start()
try:
    with httpx.Client(base_url=BASE,trust_env=False,timeout=15) as c:
        assert success(c.get(path,headers=r))==saved
        assert c.get(path+"/invoice",headers=r).content==doc2.content
        paid=success(c.post(path+"/advance",headers=w,json={"expectedRevision":5,"confirmed":True}))
        assert paid["view"]["paidKopecks"]==13586200
        success(c.post(path+"/advance",headers=w,json={"expectedRevision":6}))
        terminal=success(c.post(path+"/advance",headers=w,json={"expectedRevision":7,"confirmed":True}))
        assert terminal["stage"]=="shipped" and terminal["view"]["pending"]==1
        assert c.get(path+"/invoice",headers=r).content==doc2.content
        assert c.post(path+"/advance",headers=w,json={"expectedRevision":8,"confirmed":True}).status_code==409
finally:
    stop(second)

evidence={"actualHttpPort":8001,"independentServerProcesses":2,"revision":terminal["revision"],"stage":terminal["stage"],"totalKopecks":terminal["view"]["paidKopecks"],"pending":terminal["view"]["pending"],"documentCount":len(terminal["documents"]),"firstSha":hashlib.sha256(doc1.content).hexdigest(),"secondSha":hashlib.sha256(doc2.content).hexdigest(),"originalSha":hashlib.sha256(original.content).hexdigest(),"restartExactSnapshot":True,"restartExactPdf":True}
p=ROOT/".local"/"c4-pdf-evidence"
p.mkdir(parents=True,exist_ok=True)
(p/"revoked.pdf").write_bytes(doc1.content)
(p/"reissued.pdf").write_bytes(doc2.content)
(p/"http-restart.json").write_text(json.dumps(evidence,indent=2),encoding="utf-8")
print(json.dumps(evidence))
