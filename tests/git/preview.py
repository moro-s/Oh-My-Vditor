"""Disposable GT03 fixtures. Only called by binding.py's owned HTTPS server."""
import base64
import hashlib
import json
import subprocess
import sys


def exercise(root, origin, cert, secret, run, git, env, events, service):
    seed = json.loads(sys.stdin.readline())
    files = {k: base64.b64decode(v) for k, v in seed.items()}
    assert sorted(files) == sorted(["项目 甲/会议.md", "索引.markdown", "归档/待办.md",
                                    "_attachments/图.png", "_resources/说明.txt"])
    a, b, r, u = [root / name for name in ("A", "B", "R.git", "Unborn")]
    for local, remote, fmt in [("A", "R.git", "sha1"), ("B", "R2.git", "sha256")]:
        src = root / ("seed" + local)
        run("init", "-b", "notes", "--object-format=" + fmt, src)
        for name, raw in files.items():
            (src / name).parent.mkdir(parents=True, exist_ok=True)
            (src / name).write_bytes(raw)
        run("add", ".", cwd=src)
        run("commit", "-m", "F", cwd=src)
        run("branch", "unrelated-branch", cwd=src)
        run("clone", "--no-local", "--bare", src, remote)
        run("clone", "--no-local", root / remote, local)
        run("remote", "set-url", "origin", origin + "/" + remote, cwd=root / local)
        (root / local / ".git/FETCH_HEAD").write_bytes(b"preserve\n")
    run("clone", "--no-local", r, "Peer")
    run("remote", "set-url", "origin", origin + "/R.git", cwd=root / "Peer")
    run("init", "--bare", "-b", "notes", "Empty.git")
    run("init", "-b", "notes", "Unborn")
    run("remote", "add", "origin", origin + "/Empty.git", cwd=u)
    for name, raw in files.items():
        (u / name).parent.mkdir(parents=True, exist_ok=True)
        (u / name).write_bytes(raw)
    (root / "outside").write_bytes(b"sentinel")

    def sha(raw):
        return hashlib.sha256(raw).hexdigest()

    def snapshot():
        return {str(p.relative_to(root)): sha(p.read_bytes()) for p in root.rglob("*")
                if p.is_file() and p.suffix != ".pem"}

    def send(obj):
        print(json.dumps(obj), flush=True)

    def oid(*args, cwd=r):
        return run(*args, cwd=cwd).decode().strip()

    head = oid("rev-parse", "refs/heads/notes")
    tree = oid("rev-parse", head + "^{tree}")
    expected = {}
    for row in run("ls-tree", "-rz", head, cwd=r).split(b"\0")[:-1]:
        meta, path = row.split(b"\t")
        mode, kind, blob = meta.decode().split()
        assert mode == "100644" and kind == "blob"
        raw = run("cat-file", "blob", blob, cwd=r)
        expected[path.decode()] = sha(raw)
    assert expected == {k: sha(v) for k, v in files.items()}
    def prepare_pack(name):
        tip = run("rev-parse", "refs/heads/notes", cwd=root / name).strip()
        want = b"want " + tip + b"\n"
        request = f"{len(want)+4:04x}".encode() + want + b"00000009done\n"
        reply = subprocess.run([git, "upload-pack", "--stateless-rpc", name], cwd=root,
                               env=env, input=request, capture_output=True, timeout=30, check=True)
        assert reply.stdout.startswith(b"0008NAK\nPACK")
        service["packs"][name] = (request, reply.stdout)

    service["packs"] = {}
    for name in ("R.git", "R2.git"):
        prepare_pack(name)
    send(dict(root=str(root), secret=secret, ca=cert.read_text(), head=head, tree=tree, expected=expected))
    original_index = (a / ".git/index").read_bytes()
    before = snapshot()
    count = 0
    for command in sys.stdin:
        cmd = command.strip()
        if cmd == "finish":
            assert "unexpected" not in events and (root / "outside").read_bytes() == b"sentinel"
            send(dict(checks=count, requests=len(events), packs=events.count("pack")))
            break
        if cmd == "freeze":
            before = snapshot()
        elif cmd == "check":
            assert before == snapshot(), "unexpected change in fixture"
            count += 1
        elif cmd in ("normal", "truncated", "vanished", "deny"):
            service["mode"] = cmd
        elif cmd in ("same-tree", "unrelated", "extra"):
            base = oid("rev-parse", "refs/heads/notes^{tree}")
            if cmd == "extra":
                # Preserve all F entries and add a tracked executable outside note scope.
                src = root / "seedA"
                (src / "script.bin").write_bytes(b"unchanged")
                run("add", "--chmod=+x", "script.bin", cwd=src)
                run("commit", "-m", "extra", cwd=src)
                run("fetch", str(src), "notes", cwd=r)
                base = oid("rev-parse", "FETCH_HEAD^{tree}")
            parents = [] if cmd == "unrelated" else ["-p", oid("rev-parse", "refs/heads/notes")]
            new = oid("commit-tree", base, *parents, "-m", cmd)
            run("update-ref", "refs/heads/notes", new, cwd=r)
            prepare_pack("R.git")
        elif cmd == "missing-history":
            # B's tip tree is intact. Only the historical tree lacks a blob.
            broken = subprocess.run([git, "mktree", "--missing"], cwd=b, env=env,
                                    input=b"100644 blob " + b"b" * 64 + b"\told.md\n",
                                    check=True, capture_output=True, timeout=8).stdout.strip().decode()
            parent = oid("commit-tree", broken, "-p", "HEAD", "-m", "incomplete", cwd=b)
            tip = oid("commit-tree", "HEAD^{tree}", "-p", parent, "-m", "intact", cwd=b)
            run("update-ref", "refs/heads/notes", tip, cwd=b)
        elif cmd in ("staged", "partial", "other", "unmerged", "unpushed"):
            (a / ".git/index").write_bytes(original_index)
            path = "索引.markdown"
            (a / path).write_bytes(files[path])
            if cmd == "unmerged":
                blob = oid("rev-parse", "HEAD:" + path, cwd=a)
                run("update-index", "--force-remove", path, cwd=a)
                rows = "".join(f"100644 {blob} {stage}\t{path}\n" for stage in (1, 2, 3))
                subprocess.run([git, "update-index", "--index-info"], cwd=a, env=env,
                               input=rows.encode(), check=True, capture_output=True, timeout=8)
            elif cmd == "unpushed":
                run("commit", "--allow-empty", "-m", "local-only", cwd=a)
            else:
                if cmd == "other":
                    path = "other.bin"
                (a / path).write_bytes(b"staged\n")
                run("add", path, cwd=a)
                if cmd == "partial":
                    (a / path).write_bytes(b"not staged\n")
        else:
            raise ValueError("unsupported fixture action")
        send(True)
