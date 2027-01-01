"""DAV04 disposable HTTPS endpoint and independent disk observer."""
import base64
import contextlib
import http.client
import http.server
import json
import os
import re
from pathlib import Path
import socket
import ssl
import sys
import threading
import time
from urllib.parse import quote, unquote
from uuid import UUID

from apache import HOST, main, sha
from binding import prepare
from competition import serial_service, qualify


def emit(value):
    print(json.dumps(value), file=sys.__stdout__, flush=True)


def inventory(root):
    return {p.relative_to(root).as_posix(): dict(bytes=p.stat().st_size, sha256=sha(p.read_bytes()),
            id=p.stat().st_ino, mtime=str(p.stat().st_mtime_ns))
            for p in root.rglob("*") if p.is_file()}


def serve(home, port, users):
    ctx = ssl.create_default_context(cafile=home/"ca")
    def auth(side):
        return "Basic "+base64.b64encode((side+":"+users[side]).encode()).decode()

    def call(method, url, headers, data=None):
        conn = http.client.HTTPSConnection(HOST, port, context=ctx, timeout=8)
        try:
            conn.request(method, url, data, headers)
            r = conn.getresponse()
            return r.status, dict(r.getheaders()), r.read()
        finally:
            conn.close()

    def interrupt(url, headers):
        with socket.create_connection((HOST, port), timeout=6) as sock:
            with ctx.wrap_socket(sock, server_hostname=HOST) as tls:
                raw = (f"PUT {url} HTTP/1.1\r\nHost: {HOST}:{port}\r\n"
                       f"Authorization: {headers['Authorization']}\r\nIf-Match: {headers['If-Match']}\r\n"
                       "Content-Length: 65536\r\nExpect: 100-continue\r\n\r\n")
                tls.sendall(raw.encode())
                assert b"100 Continue" in tls.recv(1024)
                tls.sendall(b"x"*16384)

    outside = inventory(home/"root/R2")
    sentinel = (home/"outside").stat()
    version = qualify(home, port, users, ctx)
    race = home/"root/R/race.md"
    original = race.read_bytes()
    headers = {"Authorization": auth("A"), "If-Match": version}
    interrupt("/R/race.md", headers)
    status, _, body = call("GET", "/R/race.md", headers)
    assert status == 200 and original == body == race.read_bytes()
    assert "PUT 400" in (home/"access").read_text()
    assert call("DELETE", "/R/race.md", headers)[0] == 204
    assert call("PUT", "/R/note.md", {"Authorization":auth("C"), "If-None-Match":"*"}, b"deny")[0] == 412
    print("interrupted replacement retained old bytes and version; exclusive creation rejected")
    reports = []
    errors = []
    active = secondary = None
    fault = {}
    events = []
    release = threading.Event()
    paused = threading.Event()

    class Edge(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def handle_case(self):
            nonlocal fault
            assert self.headers["Authorization"] in (auth("A"), auth("B"))
            method = self.command
            prefix = f"/R/{active}/"
            if secondary and (self.path == f"/R/{secondary}" or self.path.startswith(f"/R/{secondary}/")):
                prefix = f"/R/{secondary}/"
                assert method in ("OPTIONS", "PROPFIND")
            assert self.path.startswith(prefix) or (self.path == prefix[:-1] and method == "PROPFIND")
            path = unquote(self.path[len(prefix):]).rstrip("/")
            assert ".." not in path.split("/")
            length = int(self.headers.get("Content-Length", 0))
            if fault == dict(kind="hold", method=method, path=path):
                fault = {}
                partial = self.rfile.read(length//2)
                events.append([method, "held", 0, len(partial), 0, "hold"])
                paused.set()
                assert release.wait(30)
                self.close_connection = True
                return
            data = self.rfile.read(length)
            headers = {name: self.headers[name] for name in ("Authorization", "If-Match", "If-None-Match",
                       "Content-Type", "Depth", "Accept-Encoding") if name in self.headers}
            condition = "none"
            if "If-Match" in headers:
                assert headers["If-Match"].startswith('"')
                condition = "match"
            if "If-None-Match" in headers:
                assert headers["If-None-Match"] == "*"
                condition = "exclusive"
            if method in ("PUT","DELETE","MKCOL"):
                assert condition != "none"
            if method == "DELETE":
                assert condition == "match" and path and not self.path.endswith("/")
            action = fault.get("kind") if (fault.get("method"), fault.get("path")) == (method,path) else None
            if action and action.startswith("listing-") and self.headers.get("Depth") != "1":
                action = None
            if (fault.get("kind") == "ignore-probe" and path.startswith(".omv-dav-")
                    and method == "PUT" and data == b"stale" and condition == "match"):
                action = "ignore"
            if action:
                fault = {}
            if action == "slow":
                time.sleep(2.5)
            if action in ("drop-before", "offline", "timeout"):
                events.append([method, condition, 0, len(data), 0, action])
                if action == "timeout":
                    time.sleep(5.6)
                self.close_connection = True
                return
            if action and action.startswith("status-"):
                status, response, body = int(action[7:]), {}, b""
            elif action == "reject":
                status, response, body = 403, {}, b""
            elif action == "interrupt":
                interrupt(self.path, headers)
                status, response, body = 502, {}, b""
            else:
                if action == "half":
                    data = data[:len(data)//2]
                if action == "transform":
                    data = bytes([data[0]^1])+data[1:]
                if action == "ignore":
                    del headers["If-Match"]
                status, response, body = call(method, self.path, headers, data)
                if action and action.startswith("listing-"):
                    # Modify only a genuine depth-one multistatus, leaving the
                    # resource tree and all independent point reads untouched.
                    rows = re.findall(rb"<(?:\w+:)?response(?:\s[^>]*)?>.*?</(?:\w+:)?response>", body, re.S)
                    print("inject", action, status, len(rows))
                    assert status == 207 and len(rows) > 1
                    member = rows[-1]
                    if action == "listing-reverse":
                        body = body.replace(b"".join(rows), b"".join(reversed(rows)))
                        if body.find(member) > body.find(rows[0]):
                            body = body.replace(rows[0], b"FIRST_MEMBER").replace(member, rows[0]).replace(b"FIRST_MEMBER", member)
                        assert body.find(member) < body.find(rows[0])
                    elif action == "listing-repeat":
                        body = body.replace(member, member+member.replace(b"200 OK", b"403 Forbidden"))
                    elif action == "listing-empty":
                        for row in rows[1:]:
                            body = body.replace(row, b"")
                    elif action == "listing-denied":
                        assert b"200 OK" in member
                        body = body.replace(member, member.replace(b"200 OK", b"403 Forbidden"))
                    elif action == "listing-truncated":
                        body = body[:-20]
                    elif action == "listing-omit":
                        body = body.replace(member, b"")
                    elif action == "listing-root":
                        body = body.replace(rows[0], rows[0].replace(active.encode(), b"R2"))
                    elif action == "listing-paged":
                        response["Link"] = "</R2/>; rel=next"
                    else:
                        raise AssertionError("unknown listing fault")
                if action == "unverified":
                    fault = dict(kind="reject", method="GET", path=path)
                if action == "weak":
                    fault = dict(kind="weak-props",method="PROPFIND",path=path)
                if action == "weak-props":
                    body = re.sub(rb'(<[^<]*:?getetag>)(?:W/)?"',rb'\1W/"',body)
                    fault = dict(kind="weak-props",method="PROPFIND",path=path)
            events.append([method,condition,status,len(data),len(body),action])
            if action == "drop-after":
                self.close_connection = True
                return
            self.send_response(status)
            for name,value in response.items():
                if name.lower() in ("etag","content-type","content-encoding","link"):
                    self.send_header(name,value)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def guarded(self):
            try:
                self.handle_case()
            except Exception as exc:
                errors.append(type(exc).__name__)
                self.send_error(500)
        do_OPTIONS = do_PROPFIND = do_GET = do_PUT = do_DELETE = do_MKCOL = guarded

    with http.server.HTTPServer((HOST,0), Edge) as edge:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(home/"cert", home/"key")
        edge.socket = tls.wrap_socket(edge.socket, server_side=True)
        threading.Thread(target=edge.serve_forever,daemon=True).start()
        try:
            emit(dict(port=port, edge=edge.server_port, ca=(home/"ca").read_text()))
            for line in sys.stdin:
                op = json.loads(line)
                if "case" in op:
                    active = str(UUID(op["case"]))
                    secondary = None
                    root = home/"root/R"/active
                    root.mkdir()
                    fault = {}
                    events = []
                    offset = len((home/"access").read_text().splitlines())
                    expected = json.loads(Path("tests/sync/expected.json").read_text())["files"]
                    for path,value in op["files"].items():
                        data = base64.b64decode(value)
                        assert expected[path]["sha256"] == sha(data)
                        target = root/path
                        target.parent.mkdir(exist_ok=True)
                        target.write_bytes(data)
                        os.utime(target,(1700000000,)*2)
                if "secondary" in op:
                    secondary = str(UUID(op["secondary"]))
                    (home/"root/R"/secondary).mkdir()
                if "fault" in op:
                    fault = op["fault"]
                    if fault["kind"] == "hold":
                        paused.clear()
                        release.clear()
                    else:
                        release.set()
                if op.get("wait"):
                    assert paused.wait(30)
                if "c" in op:
                    path = op["path"]
                    assert all(p not in ("", ".", "..") for p in path.split("/"))
                    url = f"/R/{active}/"+quote(path)
                    headers = {"Authorization":auth("C")}
                    method = op["c"]
                    if method == "MKCOL":
                        url += "/"
                    elif method in ("replace","DELETE"):
                        status, meta, _ = call("GET", url, headers)
                        assert status == 200
                        version = meta["ETag"]
                        if version.startswith("W/"):
                            time.sleep(2)
                            version = call("GET", url, headers)[1]["ETag"]
                        assert version.startswith('"')
                        headers["If-Match"] = version
                    else:
                        headers["If-None-Match"] = "*"
                    if method == "replace":
                        method = "PUT"
                    payload = base64.b64decode(op["body"]) if method == "PUT" else None
                    status, _, _ = call(method, url, headers, payload)
                    assert status in (201,204), (method,status)
                rows = (home/"access").read_text().splitlines()[offset:]
                emit(dict(files=inventory(root),http=rows,events=events,errors=errors))
                if op.get("end"):
                    reports.append(len(rows))
        finally:
            release.set()
            edge.shutdown()
    assert not errors and inventory(home/"root/R2") == outside
    assert (home/"outside").read_bytes() == b"unchanged" and (home/"outside").stat().st_ino == sentinel.st_ino
    print("independent case request counts",reports,"R2 and external sentinel unchanged")


if __name__ == "__main__":
    serial_service()
    with contextlib.redirect_stdout(sys.stderr):
        main(serve, prepare)
