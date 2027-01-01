"""DAV03. Disposable Apache + isolated TLS fault responder. No system trust changes."""
import base64
import contextlib
import http.server
import json
import os
import ssl
import sys
import threading
from collections import Counter
from pathlib import Path
from urllib.parse import unquote
from xml.sax.saxutils import escape
from apache import main, HOST, sha
from binding import prepare

LIMIT = 128 * 1024 * 1024


def fixtures(home, passwords):
    prepare(home, passwords)
    if "--ui" in sys.argv:
        expected = json.loads(Path("tests/sync/expected.json").read_text())["files"]
        seed = json.loads(sys.stdin.readline())
        assert seed.keys() == expected.keys()
        for name, spec in expected.items():
            raw = base64.b64decode(seed[name])
            assert sha(raw) == spec["sha256"] and len(raw) == spec["bytes"]
            target = home / "root/R" / name
            target.parent.mkdir(exist_ok=True)
            target.write_bytes(raw)
            os.utime(target, (1700000000, 1700000000))
        (home / "root/R/项目 甲/空.md").touch()
        (home / "root/R/归档/空.md").touch()
    deep = home / "root/R/项目 甲/深层/子目录"
    deep.mkdir(parents=True)
    (deep / "周报 +#100%.markdown").write_bytes(b"\xef\xbb\xbf# test\r\n")
    (home / "root/R/.git").mkdir()
    (home / "root/R/.git/private.md").write_bytes(b"excluded")
    (home / "root/R/extra.txt").write_bytes(b"unapproved")


def row(href, length=None, tag='"a"'):
    kind = "<collection/>" if length is None else ""
    n = "" if length is None else f"<getcontentlength>{length}</getcontentlength>"
    version = "" if not tag else f"<getetag>{tag}</getetag>"
    return (f"<response><href>{escape(href)}</href><propstat><prop><resourcetype>{kind}</resourcetype>"
            f"{n}{version}</prop><status>HTTP/1.1 200 OK</status></propstat></response>")


def serve(home, port, passwords):
    def snapshot():
        return sorted((p.relative_to(home).as_posix(), p.stat().st_ino, p.stat().st_mtime_ns,
                       sha(p.read_bytes())) for p in [home/"outside", *(home/"root").rglob("*")]
                      if p.is_file() and ".omv-dav-" not in p.as_posix())
    before = snapshot()
    files = {"_resources/img."+ext: base64.b64decode(data)
             for ext, data in json.loads(Path("tests/m2/colors.json").read_text()).items()}
    hits = Counter()
    objects = {}
    created = set()
    errors = []
    auth = "Basic " + base64.b64encode(("A:"+passwords["A"]).encode()).decode()

    class Edge(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def respond(self, code, body=b"", tag=None, page=False):
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            if tag:
                self.send_header("ETag", tag)
            if page:
                self.send_header("Link", '</other>; rel="next"')
            self.send_header("Last-Modified", "Fri, 01 Jan 2027 00:00:00 GMT")
            self.end_headers()
            self.wfile.write(body)

        def execute(self):
            assert self.headers.get("Authorization") == auth
            case, path = unquote(self.path[1:]).split("/", 1)
            method = self.command
            depth = self.headers.get("Depth", "")
            data = self.rfile.read(int(self.headers.get("Content-Length", 0)))
            path = path.rstrip("/")
            hits[case+" "+method+" "+depth] += 1
            if method == "OPTIONS":
                assert not path
                return self.respond(200)
            base = f"/{case}/"
            if case.startswith("probe"):
                if path:
                    assert path.startswith(".omv-dav-") and ".." not in path
                key = (case, path)
                if method == "MKCOL":
                    assert self.headers.get("If-None-Match") == "*" and key not in created
                    created.add(key)
                    return self.respond(201)
                if method == "PROPFIND":
                    if path and key not in created and case != "probe-busy":
                        return self.respond(404)
                    body = row(base+path)
                    if depth == "1" and case in objects:
                        body += row(base+objects[case][0], len(objects[case][1]))
                    return self.respond(207, ('<multistatus xmlns="DAV:">'+body+'</multistatus>').encode())
                assert (case, path.split("/")[0]) in created and path.endswith(".txt")
                if method == "PUT" and self.headers.get("If-None-Match") == "*":
                    if case in objects:
                        assert path == objects[case][0]
                        if case != "probe-ignore":
                            return self.respond(412)
                    objects[case] = (path, data, '"first"')
                    return self.respond(201)
                if case not in objects:
                    return self.respond(404)
                name, value, tag = objects[case]
                assert path == name
                match = self.headers.get("If-Match")
                if match and match != tag:
                    if case == "probe-old-"+method:
                        return self.respond(200, value, tag)
                    return self.respond(412)
                if method == "GET":
                    if case == "probe-weak":
                        tag = 'W/"weak"'
                    if case == "probe-none":
                        tag = None
                    return self.respond(200, b"other" if case == "probe-wrong" else value, tag)
                assert match == tag
                if method == "PUT":
                    objects[case] = (path, data, '"second"')
                    return self.respond(204)
                assert method == "DELETE"
                del objects[case]
                return self.respond(204)

            assert method in ("PROPFIND", "GET")
            members = {f"{i}.md": b"abc" for i in range(5)}
            if case == "empty":
                members = {}
            if case in ("omitted", "denied", "gone"):
                del members["4.md"]
            if case in ("large", "oversize", "badpng", "signature", "nul", "types"):
                members = {"large": {"_attachments/test.txt": LIMIT},
                           "oversize": {"_attachments/test.txt": LIMIT+1},
                           "badpng": {"_resources/bad.png": b"text"},
                           "signature": {"_resources/bad.png": b"\x89PNG\r\n\x1a\n"},
                           "nul": {"_attachments/test.txt": b"A"*66000+b"\0"},
                           "types": files}[case]
            if case == "invalid":
                members = {"broken.md": b"\xff\xc0"}
            if case == "collision":
                members["0.MD"] = b"x"
            if case == "rootgone":
                return self.respond(404)
            tag = {"weak": 'W/"item"', "none": None}.get(case, '"other"')
            if case == "rotate":
                tag = f'"version-{hits["rotate OPTIONS "]}"'
            if method == "PROPFIND":
                assert depth in ("0", "1")
                if path.endswith(".md"):
                    if case == "omitted":
                        body = row(base+path, 3)
                    else:
                        return self.respond(403 if case == "denied" else 404)
                else:
                    body = row(base+path)
                    if depth == "1":
                        dirs = set()
                        for name, payload in members.items():
                            directory = name.rpartition("/")[0]
                            if directory and not path:
                                dirs.add(directory)
                            elif directory == path:
                                length = payload if isinstance(payload, int) else len(payload)
                                body = row(base+name, length, tag)+body
                        body += "".join(row(base+d+"/") for d in dirs)
                        if case == "deep":
                            body += row(base+path+("/" if path else "")+"d/")
                return self.respond(207, ('<multistatus xmlns="DAV:">'+body+'</multistatus>').encode(),
                                    page=case == "page" and depth == "1")
            assert self.headers.get("If-Match") == (None if case in ("weak", "none") else tag)
            assert self.headers["Accept-Encoding"] == "identity"
            if case == "unreadable":
                return self.respond(403)
            if case == "change":
                return self.respond(412)
            value = members[path]
            if case == "weak" and hits[case+" GET "] > 1:
                value = b"xyz"
            if isinstance(value, int):
                assert value == LIMIT
                self.send_response(200)
                self.send_header("ETag", tag)
                self.send_header("Content-Length", str(value))
                self.end_headers()
                for _ in range(128):
                    self.wfile.write(b"A"*1048576)
                return
            self.respond(200, value, '"different"' if case == "drift" else tag)

        def guarded(self):
            try:
                self.execute()
            except Exception as exc:
                errors.append(type(exc).__name__)
                self.respond(500)
        do_OPTIONS = do_PROPFIND = do_GET = do_MKCOL = do_PUT = do_DELETE = guarded

    with http.server.HTTPServer((HOST, 0), Edge) as server:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(home / "cert", home / "key")
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        print(json.dumps(dict(port=port, edge=server.server_port, ca=(home / "ca").read_text(),
                              hashes={p: sha(b) for p, b in files.items()})), file=sys.__stdout__, flush=True)
        sys.stdin.readline()
        server.shutdown()
    access = (home / "access").read_text().splitlines()
    leftover = [p for p in (home / "root/R").glob(".omv-dav-*")]
    print(json.dumps(dict(apache=access, hits=hits, unchanged=before == snapshot(), errors=errors,
                          dirs=len(leftover), empty=all(not list(p.iterdir()) for p in leftover),
                          remains=sorted(objects))), file=sys.__stdout__, flush=True)
    assert before == snapshot() and not errors


if __name__ == "__main__":
    with contextlib.redirect_stdout(sys.stderr):
        main(serve, fixtures)
