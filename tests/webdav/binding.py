"""DAV02.2/4. Only a local Windows Rust test may supply ephemeral test values via stdin."""
import contextlib
import http.server
import json
import ssl
import subprocess
import sys
import threading

from apache import main, HOST, sha


def openssl(home, args):
    subprocess.run(["openssl", *args.split()], cwd=home, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def prepare(home, passwords):
    values = json.loads(sys.stdin.readline())
    assert set(values) == set(passwords)
    assert all(len(v) == 36 and v.isascii() and v.replace("-", "").isalnum() for v in values.values())
    passwords.update(values)
    (home / "root/R/项目 甲").mkdir()
    (home / "root/R/note.md").write_bytes(b"untouched")
    openssl(home, "req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=TestCA -keyout ca.key -out ca")
    openssl(home, "req -new -newkey rsa:2048 -nodes -subj /CN=localhost -keyout key -out csr")
    for cert, ip, days in [("cert", HOST, 1), ("expired", HOST, -1), ("wrong", "127.0.0.2", 1)]:
        (home / "extensions").write_text(f"basicConstraints=critical,CA:FALSE\nsubjectAltName=IP:{ip}\n")
        openssl(home, f"x509 -req -in csr -CA ca -CAkey ca.key -CAcreateserial -days {days} "
                      f"-extfile extensions -out {cert}")


def serve(home, port, _passwords):
    def snapshot():
        return sorted((p.relative_to(home).as_posix(), p.stat().st_ino, p.stat().st_mtime_ns,
                       None if p.is_dir() else sha(p.read_bytes()))
                      for p in [home / "outside", *(home / "root").rglob("*")])
    before = snapshot()
    seen = []

    class Edge(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_PROPFIND(self):
            seen.append(self.path)
            if self.path not in ["/cross", "/downgrade", "/denied"]:
                self.send_error(400)
                return
            if self.path == "/denied":
                self.send_error(403)
                return
            self.send_response(302)
            scheme = "https" if self.path == "/cross" else "http"
            self.send_header("Location", f"{scheme}://{HOST}:{trap.server_port}/next")
            self.end_headers()

    class Trap(http.server.HTTPServer):
        hits = 0

        def get_request(self):
            sock, addr = super().get_request()
            self.hits += 1
            sock.close()
            raise OSError("unexpected follow")

    with contextlib.ExitStack() as cleanup:
        trap = cleanup.enter_context(Trap((HOST, 0), Edge))
        servers = [trap]
        result = {"port": port, "ca": (home / "ca").read_text()}
        for cert in ("cert", "expired", "wrong"):
            server = cleanup.enter_context(http.server.HTTPServer((HOST, 0), Edge))
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(home / cert, home / "key")
            server.socket = ctx.wrap_socket(server.socket, server_side=True)
            result[cert] = server.server_port
            servers.append(server)
        for server in servers:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            cleanup.callback(server.shutdown)
        print(json.dumps(result), file=sys.__stdout__, flush=True)
        sys.stdin.readline()
    access = (home / "access").read_text().splitlines()
    print(json.dumps(dict(apache=access, injected=seen, second_target=trap.hits,
                          unchanged=before == snapshot())), file=sys.__stdout__, flush=True)
    assert before == snapshot() and not trap.hits
    assert all(row.startswith("PROPFIND ") for row in access)


if __name__ == "__main__":
    with contextlib.redirect_stdout(sys.stderr):
        main(serve, prepare)
