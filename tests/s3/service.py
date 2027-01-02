"""Loopback-only S3 fault lab. No request/credential logs. Optional independent s3s-fs."""
import hashlib
import http.client
import http.server
import json
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from urllib.parse import parse_qs, quote, unquote, urlsplit
from xml.sax.saxutils import escape
import xml.etree.ElementTree as ET

pages = []
objects = {"outside/control": b"unchanged"}
uploads = {}
writes = 0
mode = ""
service = None
key_id, secret = str(uuid.uuid4()), str(uuid.uuid4())

def tag(data):
    if mode=="fixed-tag": return '"reused"'
    return '"' + hashlib.sha256(data).hexdigest()[:32] + '"'

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def reply(self,code,body=b"",**headers):
        if isinstance(body,str):
            body=body.encode()
        self.send_response(code)
        for k,v in headers.items():
            self.send_header(k,v)
        self.send_header("Content-Length",str(len(body)))
        self.end_headers()
        if self.command!="HEAD":
            self.wfile.write(body)

    def page(self,q):
        prefix=q["prefix"][0]
        token=q.get("continuation-token",[""])[0]
        keys=sorted(k for k in objects if k.startswith(prefix))
        if mode=="omit": keys=[k for k in keys if not k.endswith("a.md")]
        start=0 if not token else int(token.split("+")[0])
        if token and mode=="drop": return
        if token and mode=="duplicate": start-=1
        rows=keys[start:start+1000]
        more=start+len(rows)<len(keys)
        s=f"<ListBucketResult><Name>test-notes</Name><Prefix>{quote(prefix)}</Prefix><EncodingType>url</EncodingType><KeyCount>{len(rows)}</KeyCount><IsTruncated>{str(more).lower()}</IsTruncated>"
        if token:s+=f"<ContinuationToken>{token}</ContinuationToken>"
        if more and mode!="partial":s+=f"<NextContinuationToken>{start+len(rows)}+/=</NextContinuationToken>"
        for k in rows:
            data=objects[k]
            name="outside/b" if mode=="scope" else k
            s+=f"<Contents><Key>{quote(name)}</Key><ETag>{tag(data)}</ETag><Size>{len(data)}</Size></Contents>"
        self.reply(200,s+"</ListBucketResult>")

    def do_GET(self):
        global writes,mode
        verb=self.command
        url=urlsplit(self.path)
        q=parse_qs(url.query,keep_blank_values=True)
        body=self.rfile.read(int(self.headers.get("content-length",0)))
        if "AWS4-HMAC-SHA256 " not in self.headers.get("authorization","") or self.headers.get("x-amz-content-sha256")!=hashlib.sha256(body).hexdigest():
            return self.reply(403)
        if service:
            if verb not in ("GET","HEAD"):
                writes+=1
            if q.get("list-type")==["2"]:
                pages.append(bool(q.get("continuation-token")))
                if mode=="cut-page" and q.get("continuation-token"):
                    self.close_connection=True
                    self.connection.shutdown(socket.SHUT_RDWR)
                    return
            c=http.client.HTTPConnection("127.0.0.1",port,timeout=5)
            try:
                c.request(verb,self.path,body,dict(self.headers))
                r=c.getresponse()
                data=r.read()
                self.send_response(r.status)
                for k,v in r.getheaders():
                    if k.lower() not in ("transfer-encoding","connection","date","server"):self.send_header(k,v)
                self.end_headers()
                if verb!="HEAD": self.wfile.write(data)
            finally:c.close()
            return
        if mode=="redirect":return self.reply(301,Location="https://invalid.invalid/")
        if mode=="denied":return self.reply(403)
        if mode=="throttle":return self.reply(503)
        if mode=="wrongregion":return self.reply(400,**{"x-amz-bucket-region":"eu-west-1"})
        if q.get("list-type")==["2"]:return self.page(q)
        k=unquote(url.path).removeprefix("/test-notes/")
        if not k.startswith("notes/"):return self.reply(403)
        data=objects.get(k)
        match=self.headers.get("if-match")
        if mode=="race" and verb in ("PUT","DELETE"):
            objects[k]=data=b"C"
            mode=""
        if mode=="no-conditions" and (match or self.headers.get("if-none-match")):
            return self.reply(400)
        if mode=="reject-condition" and verb in ("PUT","DELETE") and (match or self.headers.get("if-none-match")):
            return self.reply(501)
        if mode!="ignore":
            if match and (data is None or match!=tag(data)):return self.reply(412)
            if data is not None and self.headers.get("if-none-match")=="*":return self.reply(412)
        identity=f"<Bucket>test-notes</Bucket><Key>{escape(k)}</Key>"
        if "uploads" in q:
            uid=uuid.uuid4().hex+"+/="
            uploads[k,uid]={}
            return self.reply(200,f"<InitiateMultipartUploadResult>{identity}<UploadId>{uid}</UploadId></InitiateMultipartUploadResult>")
        if "uploadId" in q:
            uid=q["uploadId"][0]
            if (k,uid) not in uploads:return self.reply(404)
            parts=uploads[k,uid]
            if verb=="GET":
                s=f"<ListPartsResult>{identity}<UploadId>{uid}</UploadId><IsTruncated>false</IsTruncated>"
                for n,v in parts.items():
                    s+=f"<Part><PartNumber>{n}</PartNumber><ETag>{tag(v)}</ETag><Size>{len(v)}</Size></Part>"
                return self.reply(200,s+"</ListPartsResult>")
            if verb=="DELETE":
                del uploads[k,uid]
                return self.reply(204)
            if verb=="PUT":
                parts[int(q["partNumber"][0])]=body
                if mode=="losepart":return
                return self.reply(200,ETag=tag(body))
            if mode=="embedded":return self.reply(200,"<Error><Code>Failed</Code></Error>")
            if [p.text for p in ET.fromstring(body).iter("ETag")]!=[tag(v) for v in parts.values()]:return self.reply(400)
            body=b"".join(uploads.pop((k,uid)).values())
        if verb in ("GET","HEAD"):
            if data is None:return self.reply(404)
            return self.reply(200,data,ETag=tag(data))
        writes+=1
        if verb=="DELETE":objects.pop(k,None)
        else:objects[k]=body
        if mode=="lost":return
        if verb=="POST":return self.reply(200,f"<CompleteMultipartUploadResult><ETag>{tag(body)}</ETag></CompleteMultipartUploadResult>")
        if verb=="DELETE":return self.reply(204)
        self.reply(200,ETag=tag(body))

    do_HEAD=do_GET
    do_DELETE=do_GET
    do_POST=do_GET
    do_PUT=do_GET

with tempfile.TemporaryDirectory(prefix="omv-s3-") as d:
    root=Path(d)
    cert=root/"cert.pem"
    key=root/"key.pem"
    openssl=shutil.which("openssl") or str(Path(shutil.which("git")).parents[1]/"usr/bin/openssl.exe")
    subprocess.run([openssl,"req","-x509","-nodes","-newkey","rsa:2048","-keyout",key,"-out",cert,
                    "-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1,DNS:localhost",
                    "-addext","basicConstraints=critical,CA:FALSE"],check=True,stderr=subprocess.DEVNULL)
    server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Handler)
    sslctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    sslctx.load_cert_chain(cert,key)
    server.socket=sslctx.wrap_socket(server.socket,server_side=True)
    try:
        if len(sys.argv)>1:
            folder=root/"data"
            (folder/"test-notes").mkdir(parents=True)
            with socket.socket() as free:
                free.bind(("127.0.0.1",0))
                port=free.getsockname()[1]
            service=subprocess.Popen([sys.argv[1],"--host","127.0.0.1","--port",str(port),"--access-key",key_id,
                                      "--secret-key",secret,folder],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            for _ in range(100):
                with socket.socket() as probe:
                    if not probe.connect_ex(("127.0.0.1",port)):break
                time.sleep(.05)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        print(json.dumps(dict(port=server.server_port,ca=cert.read_text(),login=key_id+"\n"+secret)),flush=True)
        for line in sys.stdin:
            req=json.loads(line)
            mode=req.get("mode","")
            if req.get("disk") and service:
                bucket=folder/"test-notes"
                if req["disk"]=="initial":
                    (bucket/"outside").mkdir()
                    (bucket/"outside/control").write_bytes(b"sentinel")
                    (bucket/"notes").mkdir()
                    (bucket/"notes"/"中文 +#.md").write_bytes(b"first")
                    (bucket/"notes"/"remove.md").write_bytes(b"gone")
                if req["disk"]=="change":
                    (bucket/"notes"/"中文 +#.md").write_bytes(b"later")
                    (bucket/"notes"/"remove.md").unlink()
                if req["disk"]=="ambiguous":
                    (bucket/"notes"/"e\u0301.md").write_bytes(b"left")
                    (bucket/"notes"/"é.md").write_bytes(b"right")
                if req["disk"]=="seed":
                    (bucket/"outside").mkdir()
                    (bucket/"outside/control").write_bytes(b"sentinel")
                    (bucket/"notes").mkdir()
                    for n in range(1002):
                        (bucket/"notes"/f"{n:04}.md").write_bytes(f"page-{n:04}".encode())
                    (bucket/"notes"/"资料 +#&.md").write_bytes(b"end")
                files={p.relative_to(bucket).as_posix():hashlib.sha256(p.read_bytes()).hexdigest()
                       for p in bucket.rglob("*") if p.is_file()}
                print(json.dumps(dict(files=files,writes=writes,pages=pages)),flush=True)
                continue
            if req.get("reset"):
                objects={"outside/control":b"unchanged"}
                uploads.clear()
                writes=0
            for name,text in req.get("put",{}).items():
                if text is None:objects.pop("notes/"+name,None)
                else:objects["notes/"+name]=text.encode()
            if req.get("many"):
                for i in range(1001):objects[f"notes/{i:04}.txt"]=b"x"
            assert objects["outside/control"]==b"unchanged"
            print(json.dumps(dict(writes=writes,uploads=len(uploads),files={k:hashlib.sha256(v).hexdigest() for k,v in objects.items()})),flush=True)
    finally:
        if service:
            service.terminate()
            service.wait(timeout=5)
        server.shutdown()
        server.server_close()
