"""GT02. Own temporary clones, Git Smart HTTP and a read-only DAV probe."""
import base64
import hashlib
import http.server
import json
import os
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import threading
import uuid
import winreg

assert __debug__ and sys.argv[1:] in ([], ["preview"], ["transfer"])
preview = sys.argv[1:] == ["preview"]
transfer = sys.argv[1:] == ["transfer"]
with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\GitForWindows") as k:
    install = Path(winreg.QueryValueEx(k, "InstallPath")[0])
git = install / ("ucrt64" if (install / "ucrt64").exists() else "mingw64") / "bin/git.exe"
secret = str(uuid.uuid4())
allowed = {"Basic " + base64.b64encode((user + ":" + secret).encode()).decode()
           for user in ("demo", "other")}
events = []
mode = "normal"
release = threading.Event()


def run(*args, cwd=None):
    p = subprocess.run([git, *args], cwd=cwd or root, env=env,
                       capture_output=True, timeout=15, check=True)
    return p.stdout


def snapshot():
    result = {}
    for name in ["R.git", "R2.git", "Empty.git", "A", "B", "Unborn"]:
        path = root / name
        result[name] = [run("for-each-ref", "--format=%(refname) %(objectname) %(tree)",
                            cwd=path).decode().strip(),
                        {str(f.relative_to(path)): hashlib.sha256(f.read_bytes()).hexdigest()
                         for f in path.rglob("*") if f.is_file()}]
    return result


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_PROPFIND(self):
        events.append("dav")
        if self.path not in ("/notes", "/notes/") or self.headers.get("Authorization") not in allowed:
            return self.send_error(403)
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        body = (b'<multistatus xmlns="DAV:"><response><href>/notes/</href><propstat>'
                         b'<prop><resourcetype><collection/></resourcetype></prop>'
                         b'<status>HTTP/1.1 200 OK</status></propstat></response></multistatus>')

        self.send_response(207)
        self.send_header("Content-Type", "application/xml")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path, _, query = self.path.partition("?")
        if path not in ("/R.git/info/refs", "/R2.git/info/refs", "/Empty.git/info/refs") or query != "service=git-upload-pack":
            events.append("unexpected")
            return self.send_error(404)
        events.append(path.split("/")[1])
        if transfer and lab.intercept == "enumerate":
            lab.intercept = None
            lab.receiving.set()
            assert lab.release.wait(25)
        if transfer and lab.access == "offline":
            self.close_connection = True
            return
        if transfer and lab.access == "revoked":
            return self.send_error(403)
        if mode == "expired" or self.headers.get("Authorization") not in allowed:
            return self.send_error(401)
        if mode == "deny":
            return self.send_error(403)
        if mode == "redirect":
            self.send_response(302)
            self.send_header("Location", f"https://127.0.0.1:{self.server.server_port}/trap")
            self.end_headers()
            return
        if mode == "hold":
            release.wait(6)
        if preview and mode == "vanished" and path == "/R.git/info/refs":
            path = "/Empty.git/info/refs"
        cgi = dict(env, GIT_PROJECT_ROOT=str(root), GIT_HTTP_EXPORT_ALL="1",
                   REQUEST_METHOD="GET", PATH_INFO=path, QUERY_STRING=query,
                   REMOTE_USER="demo", REMOTE_ADDR="127.0.0.1")
        p = subprocess.run([git, "http-backend"], cwd=root, env=cgi,
                           input=b"", capture_output=True, timeout=8, check=True)
        headers, body = p.stdout.split(b"\r\n\r\n", 1)
        if transfer:
            lab.requests.append(dict(service="info/refs", sent=0, received=len(body), objects=0))
        self.send_response(200)
        for h in headers.decode().splitlines():
            self.send_header(*h.split(": ", 1))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if transfer:
            return lab.post(self, self.headers.get("Authorization") in allowed)
        if not preview or self.path not in ("/R.git/git-upload-pack", "/R2.git/git-upload-pack"):
            events.append("unexpected")
            return self.send_error(405)
        if self.headers.get("Authorization") not in allowed:
            return self.send_error(401)
        length = int(self.headers["Content-Length"])
        assert 0 < length < 256
        data = self.rfile.read(length)
        name = self.path.split("/")[1]
        expected, body = packs[name]
        assert data == expected
        events.append("pack")
        if mode == "truncated":
            body = body[:-12]
        self.send_response(200)
        self.send_header("Content-Type", "application/x-git-upload-pack-result")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


with tempfile.TemporaryDirectory(prefix="omv-gt02-") as home:
    root = Path(home).resolve()
    assert not any((p / ".git").exists() for p in [root, *root.parents])
    env = dict(SystemRoot=os.environ["SystemRoot"], PATH=os.pathsep.join(
        str(d) for d in (git.parent, install / "usr/bin")),
        HOME=home, USERPROFILE=home, TEMP=home, TMP=home, LC_ALL="C",
        GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_ATTR_NOSYSTEM="1",
        GIT_TERMINAL_PROMPT="0", GIT_ALLOW_PROTOCOL="file", GIT_NO_REPLACE_OBJECTS="1",
        GIT_AUTHOR_NAME="Fixture", GIT_COMMITTER_NAME="Fixture",
        GIT_AUTHOR_EMAIL="fixture@example.invalid", GIT_COMMITTER_EMAIL="fixture@example.invalid")
    key, cert = root / "key.pem", root / "server.pem"
    subprocess.run([install / "usr/bin/openssl.exe", "req", "-newkey", "rsa:2048",
                    "-nodes", "-x509", "-days", "1", "-subj", "/CN=localhost",
                    "-addext", "basicConstraints=critical,CA:FALSE",
                    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert],
                   cwd=root, env=env, check=True, capture_output=True, timeout=30)
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        origin = f"https://127.0.0.1:{server.server_port}"
        if transfer:
            from transfer import Lab
            lab = Lab(root, origin, run, git, env)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                lab.exercise(cert, secret)
            finally:
                server.shutdown()
            sys.exit(0)
        if preview:
            from preview import exercise
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                exercise(root, origin, cert, secret, run, git, env, events, globals())
            finally:
                server.shutdown()
            sys.exit(0)
        for local, remote, fmt in [("A", "R.git", "sha1"), ("B", "R2.git", "sha256")]:
            seed = root / ("seed" + local)
            run("init", "-b", "notes", "--object-format=" + fmt, seed)
            (seed / "fixture.md").write_bytes(b"hello " + local.encode() + b"\r\n")
            run("add", "fixture.md", cwd=seed)
            run("commit", "-m", "initial", cwd=seed)
            run("tag", "notes", cwd=seed)
            run("tag", "tag-only", cwd=seed)
            run("clone", "--no-local", "--bare", seed, remote)
            run("clone", "--no-local", root / remote, local)
            run("remote", "set-url", "origin", origin + "/" + remote, cwd=root / local)
        run("init", "--bare", "-b", "notes", "Empty.git")
        run("init", "-b", "notes", "Unborn")
        run("remote", "add", "origin", origin + "/R.git", cwd=root / "Unborn")
        run("worktree", "add", "-b", "extra", root / "extra", cwd=root / "seedA")
        before = snapshot()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        print(json.dumps(dict(root=home, origin=origin, ca=cert.read_text(), secret=secret,
                              refs=[before[r][0] for r in ("R.git", "R2.git")])), flush=True)
        for line in sys.stdin:
            command = line.strip()
            if command == "finish":
                release.set()
                server.shutdown()
                print(json.dumps({"same": before == snapshot(), "events": events}), flush=True)
                break
            if command != "status":
                mode = command
                if mode == "hold":
                    release.clear()
                else:
                    release.set()
            print(json.dumps(events), flush=True)
