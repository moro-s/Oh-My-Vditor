"""GT04 controller. No supplied path, remote, account or command."""
import base64
import hashlib
import json
import subprocess
import sys
import threading


def send(value):
    print(json.dumps(value), flush=True)


def digest(data):
    return hashlib.sha256(data).hexdigest()


class Lab:
    def __init__(self, root, origin, run, git, env):
        self.root, self.url, self.run, self.git, self.env = root, origin + "/R.git", run, git, env
        self.remote = root / "R.git"
        self.branch = "refs/heads/notes"
        self.pushes = []
        self.bad = False
        self.access = "normal"
        self.requests = []
        self.intercept = None
        self.receiving = threading.Event()
        self.release = threading.Event()
        self.rejections = []
        self.packs = {}
        self.sentinels = {}

    def rpc(self, cwd, args, data=b""):
        return subprocess.run([self.git, *args], input=data, cwd=cwd, env=self.env,
                              capture_output=True, timeout=25, check=True).stdout

    def text(self, path, *args):
        return self.rpc(path,args).decode().strip()

    def post(self, req, authorized):
        try:
            assert authorized
            size = int(req.headers["Content-Length"])
            assert 0 < size <= 512 * 1024 * 1024
            body = req.rfile.read(size)
            service = req.path.split("/")[-1]
            assert req.path == "/R.git/" + service
            assert req.headers["Content-Type"] == f"application/x-{service}-request"
            record = dict(service=service, sent=len(body), received=0, objects=0)
            self.requests.append(record)
            if service == "git-upload-pack":
                assert body.startswith(b"0032want ") or body.startswith(b"004awant ")
                if self.intercept == "fetch":
                    self.intercept = None
                    self.receiving.set()
                    assert self.release.wait(25)
                    if (self.root / "abort-fetch").exists():
                        self.close_connection = True
                        return
                if body not in self.packs:
                    self.packs[body] = self.rpc(self.remote, ["upload-pack", "--stateless-rpc", "."], body)
                reply = self.packs[body]
                if self.intercept == "partial":
                    self.intercept = None
                    req.send_response(200)
                    req.send_header("Content-Type", "application/x-git-upload-pack-result")
                    req.send_header("Content-Length", str(len(reply)))
                    req.end_headers()
                    record["received"] = len(reply) // 2
                    req.wfile.write(reply[:record["received"]])
                    req.close_connection = True
                    return
                start = reply.index(b"PACK")
                record["objects"] = int.from_bytes(reply[start+8:start+12], "big")
            else:
                assert service == "git-receive-pack"
                n = int(body[:4], 16)
                old, new, ref = body[4:n].split(b"\0")[0].decode().split()
                assert ref == self.branch and body[n:n+8] == b"0000PACK"
                assert old == (self.head(self.remote) or "0" * len(new)) and int(new, 16)
                record["objects"] = int.from_bytes(body[n+12:n+16], "big")
                fault, self.intercept = self.intercept, None
                if fault == "unreceived":
                    self.close_connection = True
                    return
                transport = fault in ("lost", "wait", "abort")
                if transport:
                    delivery, fault = fault, None
                hook = self.remote / "hooks/pre-receive"
                if fault == "pause":
                    self.receiving.set()
                    assert self.release.wait(15)
                    fault = "asset"
                if fault == "protect":
                    hook.write_bytes(b"#!/bin/sh\nexit 1\n")
                elif fault:
                    self.third(fault)
                prior = self.head(self.remote)
                try:
                    reply = self.rpc(self.remote, ["receive-pack", "--stateless-rpc", "."], body)
                finally:
                    if fault == "protect":
                        hook.unlink()
                assert b"unpack ok\n" in reply
                if fault:
                    assert b"ng refs/heads/notes " in reply and self.head(self.remote) == prior
                    self.rejections.append([old, new, prior])
                else:
                    assert self.head(self.remote) == new
                    self.pushes.append([old, new])
                    if transport:
                        if delivery != "lost":
                            self.receiving.set()
                            assert self.release.wait(25)
                        if delivery != "wait":
                            self.close_connection = True
                            return
            record["received"] = len(reply)
            req.send_response(200)
            req.send_header("Content-Type", f"application/x-{service}-result")
            req.send_header("Content-Length", str(len(reply)))
            req.end_headers()
            req.wfile.write(reply)
        except Exception:
            self.bad = True
            raise

    def head(self, path):
        if path==self.remote:
            ref=path / self.branch
            return ref.read_text().strip() if ref.exists() else None
        return self.text(path, "for-each-ref", "--format=%(objectname)", self.branch) or None

    def init(self, path, bare=False):
        args = ["init", "-b", "notes", "--object-format=" + self.fmt]
        self.run(*args, *(["--bare"] if bare else []), path)
        if bare:
            for key in ("denyDeletes", "denyNonFastForwards", "fsckObjects"):
                self.run("config", "receive." + key, "true", cwd=path)
                assert self.text(path, "config", "receive." + key) == "true"
        else:
            self.run("remote", "add", "origin", self.url, cwd=path)
            self.run("config", "core.autocrlf", "true" if path.name == "A" else "input", cwd=path)
            (path / ".git/info/attributes").write_text("*.md text eol=lf\n*.markdown text eol=crlf\n*.txt text\n")
            (path / ".git/FETCH_HEAD").write_bytes(b"unchanged")
        empty = self.rpc(path, ["mktree"]).strip().decode()
        sentinel = self.text(path, "commit-tree", empty, "-m", "private sentinel")
        for ref in ("refs/heads/other", "refs/tags/keep"):
            self.run("update-ref", ref, sentinel, cwd=path)
        self.sentinels[path] = sentinel

    def inspect(self, path):
        head = self.head(path)
        for ref in ("refs/heads/other", "refs/tags/keep"):
            assert self.text(path, "rev-parse", ref) == self.sentinels[path]
        if path != self.remote:
            assert (path / ".git/FETCH_HEAD").read_bytes() == b"unchanged"
            assert self.text(path, "symbolic-ref", "HEAD") == self.branch
            self.run("diff-index", "--cached", "--quiet", "HEAD", "--", cwd=path)
        self.run("fsck", "--strict", "--no-dangling", cwd=path)
        files = {}
        items = self.rpc(path, ["ls-tree", "-rz", head]).split(b"\0")[:-1]
        ids = [item.partition(b"\t")[0].split()[2] for item in items]
        blobs = self.rpc(path, ["cat-file", "--batch"], b"".join(i+b"\n" for i in ids))
        pos = 0
        for item in items:
            meta, name = item.split(b"\t")
            mode, kind, oid = meta.decode().split()
            assert mode == "100644" and kind == "blob"
            end = blobs.index(b"\n", pos)
            found, obj, length = blobs[pos:end].decode().split()
            assert found == oid and obj == "blob"
            pos = end+1+int(length)
            raw = blobs[end+1:pos]
            assert blobs[pos:pos+1] == b"\n"
            pos += 1
            files[name.decode()] = digest(raw)
            if path != self.remote:
                assert raw == (path / name.decode()).read_bytes()
        assert pos == len(blobs)
        return dict(head=head, files=files, tree=self.text(path, "rev-parse", "HEAD^{tree}"),
                    history=self.text(path, "rev-list", "--parents", head).splitlines(),
                    message=self.text(path, "log", "-1", "--format=%an <%ae>|%cn <%ce>|%s", head))

    def third(self, mode):
        # Independent actor on the disposable bare repo, never a user worktree.
        assert mode in ("note", "asset", "advance", "rewrite", "unrelated", "local")
        repo = self.root / "A" if mode == "local" else self.remote
        head = self.head(repo)
        tree = self.text(repo, "rev-parse", head + "^{tree}")
        if mode in ("note", "asset"):
            name = "项目 甲/会议.md" if mode == "note" else "_resources/说明.txt"
            raw = self.rpc(repo, ["show", head + ":" + name]) + b" C"
            blob = self.rpc(repo, ["hash-object", "-w", "--stdin"], raw).strip()
            self.rpc(repo, ["read-tree", head])
            self.rpc(repo, ["update-index", "-z", "--index-info"],
                     b"100644 " + blob + b"\t" + name.encode() + b"\0")
            tree = self.text(repo, "write-tree")
        parents = ["-p", head]
        if mode == "rewrite":
            parents = ["-p", self.text(repo, "rev-parse", head + "^")]
        if mode == "unrelated":
            parents = []
        oid = self.text(repo, "commit-tree", tree, *parents, "-m", "independent " + mode)
        self.rpc(repo, ["update-ref", self.branch, oid, head])

    def exercise(self, cert, secret):
        cfg = json.loads(sys.stdin.readline())
        self.fmt = cfg["format"]
        assert self.fmt in ("sha1", "sha256")
        self.init(self.remote, True)
        a, b = self.root / "A", self.root / "B"
        for path in (a, b):
            self.init(path)
        for name, data in cfg["seed"].items():
            assert name in ("项目 甲/会议.md", "索引.markdown", "归档/待办.md", "_attachments/图.png", "_resources/说明.txt")
            (a / name).parent.mkdir(parents=True, exist_ok=True)
            (a / name).write_bytes(base64.b64decode(data))
        (self.root / "outside.md").write_bytes(b"excluded")
        send(dict(root=str(self.root), url=self.url, ca=cert.read_text(), secret=secret))
        for line in sys.stdin:
            cmd = line.strip()
            if cmd == "empty":
                if not (self.root / "Empty.git").exists():
                    self.init(self.root / "Empty.git", True)
                self.rpc(a, ["remote", "set-url", "origin", self.url.replace("R.git", "Empty.git")])
                send({})
                continue
            if cmd == "original":
                self.rpc(a, ["remote", "set-url", "origin", self.url])
                send({})
                continue
            if cmd == "metrics":
                send(self.requests)
                self.requests = []
                continue
            if cmd == "finish":
                assert not self.bad and (self.root / "outside.md").read_bytes() == b"excluded"
                send(dict(pushes=self.pushes,rejections=self.rejections))
                return
            if cmd in ("A", "B", "R"):
                send(self.inspect({"A": a, "B": b, "R": self.remote}[cmd]))
                continue
            if cmd == "arrived":
                send(dict(arrived=self.receiving.wait(40)))
                continue
            if cmd == "resume":
                self.release.set()
            elif cmd == "enumerate":
                self.receiving.clear()
                self.release.clear()
                self.intercept = cmd
            elif cmd in ("normal", "offline", "revoked"):
                self.access = cmd
            elif cmd == "note-asset":
                self.third("asset")
            elif cmd == "note-now":
                self.third("note")
            elif cmd == "other-line":
                self.saved = self.head(self.remote)
                self.third("unrelated")
            elif cmd == "original-line":
                self.rpc(self.remote, ["update-ref", self.branch, self.saved, self.head(self.remote)])
            elif cmd in ("protect", "note", "asset", "pause", "lost", "wait", "abort", "unreceived", "fetch", "partial"):
                self.receiving.clear()
                self.release.clear()
                self.intercept = cmd
            elif cmd in ("advance", "rewrite", "unrelated", "local"):
                self.third(cmd)
            elif cmd == "race":
                assert self.head(self.remote) is None
                oid = self.text(self.remote, "commit-tree", "other^{tree}", "-m", "independent C")
                self.run("update-ref", self.branch, oid, "0" * len(oid), cwd=self.remote)
            elif cmd == "stage":
                self.run("add", "unrelated.bin", cwd=a)
            elif cmd == "switch":
                self.run("symbolic-ref", "HEAD", "refs/heads/other", cwd=a)
            elif cmd == "restore":
                (a / ".git/index").write_bytes(original)
                self.run("symbolic-ref", "HEAD", self.branch, cwd=a)
            elif cmd == "save":
                original = (a / ".git/index").read_bytes()
            elif cmd != "status":
                raise ValueError("unknown command")
            send(dict(head=self.head(self.remote), pushes=self.pushes, rejections=self.rejections))
