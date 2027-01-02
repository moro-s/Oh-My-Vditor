"""GT04 controller. No supplied path, remote, account or command."""
import base64
import hashlib
import json
import subprocess
import sys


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
            assert 0 < size <= 1024 * 1024
            body = req.rfile.read(size)
            service = req.path.split("/")[-1]
            assert req.path == "/R.git/" + service
            assert req.headers["Content-Type"] == f"application/x-{service}-request"
            if service == "git-upload-pack":
                assert body.startswith(b"0032want ") or body.startswith(b"004awant ")
                if body not in self.packs:
                    self.packs[body] = self.rpc(self.remote, ["upload-pack", "--stateless-rpc", "."], body)
                reply = self.packs[body]
            else:
                assert service == "git-receive-pack"
                n = int(body[:4], 16)
                old, new, ref = body[4:n].split(b"\0")[0].decode().split()
                assert ref == self.branch and body[n:n+8] == b"0000PACK"
                assert old == (self.head(self.remote) or "0" * len(new)) and int(new, 16)
                reply = self.rpc(self.remote, ["receive-pack", "--stateless-rpc", "."], body)
                assert self.head(self.remote) == new and b"unpack ok\n" in reply
                self.pushes.append([old, new])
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
        for item in self.run("ls-tree", "-rz", head, cwd=path).split(b"\0")[:-1]:
            meta, name = item.split(b"\t")
            mode, kind, oid = meta.decode().split()
            assert mode == "100644" and kind == "blob"
            raw = self.run("cat-file", "blob", oid, cwd=path)
            files[name.decode()] = digest(raw)
            if path != self.remote:
                assert raw == (path / name.decode()).read_bytes()
        return dict(head=head, files=files, tree=self.text(path, "rev-parse", "HEAD^{tree}"),
                    history=self.text(path, "rev-list", "--parents", head).splitlines(),
                    message=self.text(path, "log", "-1", "--format=%an <%ae>|%cn <%ce>|%s", head))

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
            if cmd == "finish":
                assert not self.bad and (self.root / "outside.md").read_bytes() == b"excluded"
                send(dict(pushes=self.pushes))
                return
            if cmd in ("A", "B", "R"):
                send(self.inspect({"A": a, "B": b, "R": self.remote}[cmd]))
                continue
            if cmd == "race":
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
            send(dict(head=self.head(self.remote), pushes=self.pushes))
