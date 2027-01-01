"""Single-use loopback smart HTTP fixture. No personal endpoints or trust changes."""
import base64
import contextlib
import http.server
import os
import secrets
import ssl
import subprocess
import threading
from urllib.parse import urlsplit


@contextlib.contextmanager
def serve(root, install, env):
    key, cert = root / "key.pem", root / "server.pem"
    subprocess.run([install / "usr/bin/openssl.exe", "req", "-newkey", "rsa:2048",
                    "-nodes", "-x509", "-days", "1", "-subj", "/CN=localhost",
                    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert],
                   cwd=root, env=env, check=True, capture_output=True, timeout=30)
    server = None
    secret = secrets.token_hex(20)
    auth = "Basic " + base64.b64encode(("demo:" + secret).encode()).decode()

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            u = urlsplit(self.path)
            op = u.path.removeprefix("/R.git/")
            if not u.path.startswith("/R.git/") or (op, u.query, self.command) not in {
                ("info/refs", "service=git-upload-pack", "GET"),
                ("info/refs", "service=git-receive-pack", "GET"),
                ("git-upload-pack", "", "POST"), ("git-receive-pack", "", "POST")
            }:
                server.bad += 1
                return self.send_error(404)
            if self.headers.get("Authorization") != auth:
                self.send_response(401)
                self.send_header("WWW-Authenticate", 'Basic realm="test"')
                self.end_headers()
                server.denied += 1
                return
            if server.mode == "hold":
                server.started.set()
                server.release.wait(10)
                return
            write = "receive-pack" in self.path
            if write and server.mode == "readonly":
                server.forbidden += 1
                return self.send_error(403)
            length = int(self.headers.get("Content-Length", 0))
            if length > 4 * 1024 * 1024 or self.headers.get("Transfer-Encoding"):
                return self.send_error(413)
            if op == "git-receive-pack" and server.mode == "interrupt":
                server.partial = [len(self.rfile.read(length // 2)), length]
                return
            data = self.rfile.read(length)
            if op == "git-receive-pack":
                server.commands.append(data[4:].split(b"\0")[0].decode().strip())
                if server.interleave:
                    fn, server.interleave = server.interleave, None
                    fn()
            cgi = dict(env, GIT_PROJECT_ROOT=str(root), GIT_HTTP_EXPORT_ALL="1",
                       REQUEST_METHOD=self.command, PATH_INFO=u.path, QUERY_STRING=u.query,
                       CONTENT_TYPE=self.headers.get("Content-Type", ""),
                       CONTENT_LENGTH=str(length), REMOTE_USER="demo", REMOTE_ADDR="127.0.0.1")
            r = subprocess.run([install / "mingw64/bin/git.exe", "http-backend"], cwd=root,
                               env=cgi, input=data, capture_output=True, timeout=25)
            if r.returncode:
                return self.send_error(500)
            headers, body = r.stdout.split(b"\r\n\r\n", 1)
            if op == "git-receive-pack" and server.mode == "lost":
                server.lost = True
                return
            self.send_response(200)
            for h in headers.decode().splitlines():
                self.send_header(*h.split(": ", 1))
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_POST = do_GET

    try:
        server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        server.socket = ctx.wrap_socket(server.socket, server_side=True)
        server.url = f"https://127.0.0.1:{server.server_port}/R.git"
        server.mode, server.commands, server.interleave = "write", [], None
        server.denied = server.forbidden = server.bad = 0
        server.lost, server.partial = False, []
        server.started, server.release = threading.Event(), threading.Event()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server, cert, secret, auth
        finally:
            server.shutdown()
            server.server_close()
            thread.join()
    finally:
        key.unlink(missing_ok=True)
        cert.unlink(missing_ok=True)
