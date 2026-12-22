"""Backup, verification and file restore (BACKUP-001 to BACKUP-010, section 77).

A backup is one zip under backups/ holding the database export the backend
wrote, the selected storage folders and manifest.json with the SHA-256 of
every entry. Verification re-hashes every entry against the manifest.
"""
import hashlib
import json
import os
import shutil
import zipfile


def _sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def task_backup(ctx, params):
    root = ctx.storage_root
    files = []
    for rel_dir in params.get("include", []):
        base = ctx.abs(rel_dir)
        if not os.path.exists(base):
            continue
        for dirpath, _, names in os.walk(base):
            for n in names:
                files.append(os.path.join(dirpath, n))
    if params.get("db_dump_rel"):
        dump = ctx.abs(params["db_dump_rel"])
        for n in os.listdir(dump):
            files.append(os.path.join(dump, n))
    out = ctx.out_path("backups", params["name"] + ".zip")
    manifest = {"name": params["name"], "created_at": params.get("created_at"), "include": params.get("include", []), "files": {}}
    total = len(files)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, allowZip64=True) as z:
        for i, f in enumerate(files):
            if params.get("db_dump_rel") and f.startswith(ctx.abs(params["db_dump_rel"])):
                arc = "database/" + os.path.basename(f)
            else:
                arc = "storage/" + os.path.relpath(f, root).replace(os.sep, "/")
            manifest["files"][arc] = {"sha256": _sha(f), "size": os.path.getsize(f)}
            z.write(f, arc)
            ctx.progress(0.05 + 0.9 * (i + 1) / max(1, total), "archived %d/%d" % (i + 1, total))
        z.writestr("manifest.json", json.dumps(manifest, indent=1))
    if params.get("db_dump_rel"):
        shutil.rmtree(ctx.abs(params["db_dump_rel"]), ignore_errors=True)
    return {"rel_path": ctx.rel(out), "sha256": _sha(out), "size_bytes": os.path.getsize(out), "file_count": total}


def task_verify(ctx, params):
    path = ctx.abs(params["rel_path"])
    problems = []
    if params.get("sha256") and _sha(path) != params["sha256"]:
        problems.append("Archive hash differs from the recorded hash")
    with zipfile.ZipFile(path) as z:
        manifest = json.loads(z.read("manifest.json").decode("utf-8"))
        names = set(z.namelist()) - {"manifest.json"}
        for i, (arc, info) in enumerate(manifest["files"].items()):
            if arc not in names:
                problems.append("Missing entry: %s" % arc)
                continue
            h = hashlib.sha256()
            with z.open(arc) as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    h.update(chunk)
            if h.hexdigest() != info["sha256"]:
                problems.append("Hash mismatch: %s" % arc)
            ctx.progress((i + 1) / float(max(1, len(manifest["files"]))), "verified %d" % (i + 1))
        extra = names - set(manifest["files"])
        if extra:
            problems.append("%d entries not in manifest" % len(extra))
    return {"ok": not problems, "problems": problems[:100], "entries": len(manifest["files"])}


def task_extract(ctx, params):
    """Extract a backup into a staging folder (recovery test) or restore storage files that are missing."""
    path = ctx.abs(params["rel_path"])
    target = params.get("target", "staging")
    staging = ctx.out_path("temporary", "restore-%s" % params.get("backup_id", "x"))
    os.makedirs(staging)
    restored = 0
    skipped = 0
    with zipfile.ZipFile(path) as z:
        z.extractall(staging)
    if target == "storage":
        src_root = os.path.join(staging, "storage")
        for dirpath, _, names in os.walk(src_root):
            for n in names:
                src = os.path.join(dirpath, n)
                rel = os.path.relpath(src, src_root)
                dst = ctx.abs(rel)
                if os.path.exists(dst):
                    skipped += 1  # never overwrite existing artifacts
                    continue
                if not os.path.isdir(os.path.dirname(dst)):
                    os.makedirs(os.path.dirname(dst))
                shutil.copy2(src, dst)
                restored += 1
    return {"staging_rel_path": ctx.rel(staging), "database_rel_path": ctx.rel(os.path.join(staging, "database")),
            "restored_files": restored, "skipped_existing": skipped}
