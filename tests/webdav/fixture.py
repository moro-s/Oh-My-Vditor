"""Fixed F readback and boundary checks for the isolated probe client only."""
import base64
import http.client
import io
import json
import ssl
import sys
import time
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit
from xml.etree import ElementTree as XML

from apache import HOST, main, sha

LIMITS = dict(connect_ms=5000, read_ms=5000, total_ms=30000, response=1048576,
              entries=10000, depth=32, parallel=1, retries=0)
DIGEST = "fc58113d71f6a01def4676b2bf1684ea172194384abb9c3f8a6d770e59f875d3"


def check(key, value):
    if not 0 <= value <= LIMITS[key]:
        raise ValueError(key)


def bounded(stream):
    data = stream.read(LIMITS["response"] + 1)
    check("response", len(data))
    return data


def budget_tests():
    for key, limit in LIMITS.items():
        for extra in (0, 1):
            try:
                if key == "response":
                    assert len(bounded(io.BytesIO(bytes(limit + extra)))) == limit
                else:
                    check(key, limit + extra)
            except ValueError as error:
                assert extra == 1 and str(error) == key
            else:
                assert extra == 0
    print("boundary and +1 OK", LIMITS)


def fixture(home, port, passwords):
    raw = json.loads(sys.stdin.buffer.read(4096))
    files = {k: base64.b64decode(raw[k], validate=True) for k in sorted(raw)}
    manifest = {k: dict(bytes=len(b), sha256=sha(b)) for k, b in files.items()}
    digest = sha(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode())
    assert digest == DIGEST
    assert manifest == json.loads((Path(__file__).parent.parent / "sync/expected.json")
                                  .read_text(encoding="utf-8"))["files"]
    root = home / "root/R"
    assert not list(root.iterdir())
    for name, data in files.items():
        target = root / name
        target.parent.mkdir(exist_ok=True)
        target.write_bytes(data)
    print("fixed set", digest, "files", len(files), "bytes", sum(map(len, files.values())))

    # An untrusted chain must fail before sending any HTTP request.
    conn = http.client.HTTPSConnection(HOST, port, timeout=5)
    try:
        conn.connect()
    except ssl.SSLCertVerificationError:
        print("unknown issuer refused")
    else:
        raise AssertionError("unexpected trust")
    finally:
        conn.close()
    trust = ssl.create_default_context(cafile=home / "cert")
    samples = []

    def request(user, method, path):
        check("parallel", 1)
        check("retries", 0)
        start = time.monotonic()
        conn = http.client.HTTPSConnection(HOST, port, context=trust,
                                          timeout=LIMITS["connect_ms"] / 1000)
        try:
            conn.connect()
            check("connect_ms", (time.monotonic()-start)*1000)
            conn.sock.settimeout(LIMITS["read_ms"] / 1000)
            token = base64.b64encode((user + ":" + passwords[user]).encode()).decode()
            headers = {"Authorization": "Basic " + token}
            if method == "PROPFIND":
                headers["Depth"] = "1"
            conn.request(method, quote("/R/" + path), headers=headers)
            response = conn.getresponse()
            assert response.status == (207 if method == "PROPFIND" else 200)
            reading = time.monotonic()
            data = bounded(response)
            check("read_ms", (time.monotonic()-reading)*1000)
            if response.length is not None:
                assert response.length == 0
            elapsed = (time.monotonic()-start)*1000
            check("total_ms", elapsed)
            samples.append((method, len(data), round(elapsed, 3)))
            return data
        finally:
            conn.close()

    directories = [""] + sorted({k.rsplit("/", 1)[0]+"/" for k in files if "/" in k})
    for directory in directories:
        check("depth", directory.count("/"))
        listing = XML.fromstring(request("A", "PROPFIND", directory))
        paths = []
        for row in listing.findall("{DAV:}response"):
            href = urlsplit(row.findtext("{DAV:}href"))
            paths.append(unquote(href.path, errors="strict"))
            check("entries", len(paths))
        wanted = [directory] + [k for k in files if k.startswith(directory)
                                 and "/" not in k[len(directory):]]
        if not directory:
            wanted.extend(directories[1:])
        assert sorted(paths) == sorted("/R/"+k for k in wanted)
    hashing = 0
    for name, data in files.items():
        remote = request("B", "GET", name)
        start = time.perf_counter_ns()
        assert remote == data == (root / name).read_bytes()
        assert sha(remote) == manifest[name]["sha256"]
        hashing += time.perf_counter_ns() - start
    print("list/read samples (method, bytes, ms)", samples, "disk+hash ns", hashing)
    probe = root / "bandwidth.bin"
    probe.write_bytes(bytes(LIMITS["response"]))
    assert request("B", "GET", probe.name) == bytes(LIMITS["response"])
    print("1 MiB HTTPS incl. handshake ms", samples[-1][2])
    probe.unlink()
    assert (home / "outside").read_bytes() == b"unchanged"
    assert (home / "root/R2/read.txt").read_bytes() == b"read"
    print("actual service", (home / "access").read_text().splitlines())
    print("fixed fixture OK")


if __name__ == "__main__":
    budget_tests()
    main(fixture)
