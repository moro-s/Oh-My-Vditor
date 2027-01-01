"""DAV01.3/4. Disposable Ubuntu 24.04 Apache, no root or host config changes."""
import base64
import hashlib
import http.client
import http.server
import json
import os
from pathlib import Path
import secrets
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from xml.etree import ElementTree as XML

# Packages retrieved using Ubuntu's signed noble / noble-security indexes.
PACKAGES = {
    "apache2-bin_2.4.58-1ubuntu8.21_amd64.deb": "419405965774e48552e24123593666fd784cd7a463efa3a7b4155fe58b314994",
    "libapr1t64_1.7.2-3.1ubuntu0.1_amd64.deb": "3c719ecc010f5ad3aadb19dc192fc24eb4e0f2293ace527e9a8532810df14a92",
    "libaprutil1t64_1.6.3-1.1ubuntu7.1_amd64.deb": "f39c3cd8a87076d3bd586c192a25ed98c9c5b5ce80d37f92ce66021722995aba",
}
HOST = "127.0.0.1"
MODULES = "mpm_event authn_core authn_file authz_core authz_user auth_basic dav dav_fs ssl"
CONFIG = """
ServerRoot "{home}"
PidFile "{home}/pid"
DefaultRuntimeDir "{home}"
Listen 127.0.0.1:{port}
ServerName localhost
{modules}
ErrorLog "{home}/error"
CustomLog "{home}/access" "%m %>s"
SSLEngine On
SSLProtocol -all +TLSv1.2 +TLSv1.3
SSLCertificateFile "{home}/cert"
SSLCertificateKeyFile "{home}/key"
DavLockDB "{home}/locks"
DocumentRoot "{home}/root"
FileETag INode MTime Size
<Directory />
    Require all denied
</Directory>
<Directory "{home}/root">
    Options None
    AllowOverride None
    Dav On
    AuthType Basic
    AuthName "Synthetic"
    AuthUserFile "{home}/users"
    Require all denied
</Directory>
<Directory "{home}/root/R">
    Require user A B C
</Directory>
<Directory "{home}/root/R2">
    <Limit GET HEAD OPTIONS PROPFIND>
        Require user D
    </Limit>
    <LimitExcept GET HEAD OPTIONS PROPFIND>
        Require all denied
    </LimitExcept>
</Directory>
"""


def sha(data):
    return hashlib.sha256(data).hexdigest()


def launch(home, packages, prepare=None):
    for name, digest in PACKAGES.items():
        package = packages / name
        if sha(package.read_bytes()) != digest:
            raise ValueError("package digest mismatch")
        subprocess.run(["dpkg-deb", "-x", package, home], check=True)
    (home / "root/R").mkdir(parents=True)
    (home / "root/R2").mkdir()
    (home / "outside").write_bytes(b"unchanged")
    (home / "outside").chmod(0o400)
    (home / "root/R2/read.txt").write_bytes(b"read")
    passwords = {name: secrets.token_hex(24) for name in "ABCD"}
    if prepare:
        prepare(home, passwords)
    with (home / "users").open("x") as users:
        for user, password in passwords.items():
            hashed = subprocess.check_output(["openssl", "passwd", "-apr1", "-stdin"],
                                             input=password.encode()).decode()
            users.write(user + ":" + hashed)
    if not prepare:
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-keyout", home / "key", "-out", home / "cert"],
                       check=True, stderr=subprocess.DEVNULL)
    with socket.socket() as slot:
        slot.bind((HOST, 0))
        port = slot.getsockname()[1]
    modules = "\n".join(f'LoadModule {m}_module "{home}/usr/lib/apache2/modules/mod_{m}.so"'
                        for m in MODULES.split())
    config = CONFIG.format(home=home, port=port, modules=modules)
    (home / "httpd.conf").write_text(config)
    exe = home / "usr/sbin/apache2"
    env = dict(LD_LIBRARY_PATH=str(home / "usr/lib/x86_64-linux-gnu"), PATH="/usr/bin:/bin")
    version = subprocess.check_output([exe, "-v"], env=env).decode().splitlines()[0]
    print(version, "config", sha(config.replace(str(home), "HOME").replace(str(port), "PORT").encode()))
    print("certificate", sha((home / "cert").read_bytes()), "OpenSSL", ssl.OPENSSL_VERSION)
    server = subprocess.Popen([exe, "-X", "-f", home / "httpd.conf"], env=env, cwd=home)
    return server, port, passwords


def test(home, port, passwords):
    trust = ssl.create_default_context(cafile=home / "cert")
    records = []
    def auth(user):
        token = (user + ":" + passwords[user]).encode()
        return "Basic " + base64.b64encode(token).decode()

    def request(user, method, path, statuses, body=None, headers=None, target=port):
        conn = http.client.HTTPSConnection(HOST, target, context=trust, timeout=5)
        try:
            start = time.monotonic()
            conn.request(method, path, body=body, headers={"Authorization": auth(user), **(headers or {})})
            response = conn.getresponse()
            data = response.read(65537)
            assert len(data) <= 65536
            records.append([user, method, response.status, len(body or b""), len(data),
                            round((time.monotonic()-start)*1000, 1), "service" if target == port else "proxy"])
            assert response.status in statuses, records[-1]
            return response.getheader("ETag"), data
        finally:
            conn.close()

    def identity(file):
        stat = file.stat()
        return stat.st_ino, stat.st_mtime_ns, sha(file.read_bytes())

    sentinel = identity(home / "outside")
    ro = identity(home / "root/R2/read.txt")
    path = "/R/probe.txt"
    disk = home / "root/R/probe.txt"
    def read(user, expected):
        tag, data = request(user, "GET", path, [200])
        assert disk.read_bytes() == data == expected
        if not tag or not tag.startswith('"'):
            print("missing or weak", tag)
            time.sleep(2)
            tag, data=request(user, "GET", path, [200])
            assert data == expected
        assert tag and tag.startswith('"') and tag.endswith('"')
        return tag

    for user in "ABC":
        _, doc = request(user, "PROPFIND", "/R/", [207], headers={"Depth":"1"})
        assert XML.fromstring(doc).findtext("{DAV:}response/{DAV:}href").endswith("/R/")
    request("B", "GET", "/R2/read.txt", [401,403])
    request("D", "PROPFIND", "/R/", [401,403], headers={"Depth":"0"})
    assert request("D", "GET", "/R2/read.txt", [200])[1] == b"read"
    request("D", "PUT", "/R2/probe.txt", [401,403], b"denied", {"If-None-Match":"*"})
    assert not (home/"root/R2/probe.txt").exists()
    request("A", "PUT", path, [201], b"initial", {"If-None-Match":"*"})
    first = read("A", b"initial")
    assert read("B", b"initial") == first
    request("B", "PUT", path, [412], b"race", {"If-None-Match":"*"})
    assert read("C", b"initial") == first
    request("C", "PUT", path, [200,204], b"updated by C", {"If-Match":first})
    second = read("B", b"updated by C")
    assert second != first
    for method in ["GET","PUT","DELETE"]:
        request("A", method, path, [412], b"stale" if method=="PUT" else None, {"If-Match":first})
        assert read("C", b"updated by C") == second
    assert request("B","GET",path,[200],headers={"If-Match":second})[1] == b"updated by C"

    # Inject only at a fixed route. Never relay credentials or accept a destination.
    class Proxy(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            if self.path != path or self.headers.get("Authorization") != auth("B"):
                self.send_error(403)
                return
            self.send_error(503)

    with http.server.HTTPServer((HOST,0),Proxy) as proxy:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(home/"cert",home/"key")
        proxy.socket = tls.wrap_socket(proxy.socket,server_side=True)
        proxy.timeout = 5
        handler = threading.Thread(target=proxy.handle_request)
        handler.start()
        request("B","GET",path,[503],target=proxy.server_port)
        handler.join()
    assert read("B", b"updated by C") == second

    # Send fewer bytes than declared and terminate the connection. Never retry.
    with socket.create_connection((HOST,port),timeout=5) as raw:
        with trust.wrap_socket(raw,server_hostname=HOST) as sock:
            req = (f"PUT {path} HTTP/1.1\r\nHost: {HOST}:{port}\r\nAuthorization: {auth('C')}\r\n"
                   f"If-Match: {second}\r\nContent-Length: 65536\r\nExpect: 100-continue\r\n\r\n")
            sock.sendall(req.encode())
            assert b"100 Continue" in sock.recv(1024)
            sock.sendall(b"x"*16384)
    for _ in range(100):
        if (home/"access").read_text().splitlines()[-1].startswith("PUT "):
            break
        time.sleep(.05)
    else:
        raise AssertionError("interrupted request did not finish")
    assert read("A", b"updated by C") == second, "interrupted upload changed prior value"
    request("C", "DELETE", path, [204,200], headers={"If-Match":second})
    request("B", "GET", path, [404])
    assert not disk.exists() and not list(disk.parent.iterdir())
    assert identity(home/"outside") == sentinel and identity(home/"root/R2/read.txt") == ro
    access=(home/"access").read_text().splitlines()
    assert "GET 503" not in access
    print("requests",json.dumps(records))
    print("actual service",json.dumps(access))
    print("DAV01.3 DAV01.4 OK")


def main(scenario=test, prepare=None):
    if not __debug__ or os.getuid() == 0:
        raise RuntimeError("Use a non-root account and enable assertions")
    os.umask(0o077)
    packages=Path(sys.argv[1]).resolve(strict=True)
    with tempfile.TemporaryDirectory(prefix="omv-dav-",dir="/tmp") as tmp:
        home=Path(tmp)
        proc,port,passwords=launch(home,packages,prepare)
        try:
            for _ in range(100):
                if proc.poll() is not None:
                    raise RuntimeError("Apache start failed")
                if (home/"pid").exists():
                    break
                time.sleep(.05)
            else:
                raise TimeoutError("Apache did not become ready")
            scenario(home,port,passwords)
        except Exception:
            if (home/"access").exists():
                print("actual service", (home/"access").read_text())
            raise
        finally:
            proc.terminate()
            try:
                proc.wait(5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
    assert not home.exists()
    print("stopped and removed temporary root")


if __name__=="__main__":
    main()
