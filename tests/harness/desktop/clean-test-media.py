#!/usr/bin/env python3
"""Deletes test video and audio under one folder, keeping failure evidence.

Usage: py -I clean-test-media.py <root> [--keep <subfolder> ...] [--delete]
Without --delete it only lists what it would do. A folder that holds a file named KEEP (the regression runner
writes one for a failed run) and every --keep folder is kept with everything below it. Only media files are
removed; logs, reports, pictures, scripts and settings stay. With --delete the record is written to
<root>/cleanup-<time>.json before anything is removed.
"""
import argparse
import json
import os
import sys
import time

MEDIA = {".mp4", ".mkv", ".mov", ".flv", ".ts", ".m3u8", ".wav", ".mp3", ".aac", ".webm", ".avi", ".h264"}


def plan(root, keep):
    root = os.path.realpath(root)
    kept = {os.path.realpath(k if os.path.isabs(k) else os.path.join(root, k)) for k in keep}
    for k in kept:
        if not os.path.isdir(k) or os.path.commonpath([root, k]) != root:
            raise SystemExit(f"--keep is not a folder under the root: {k}")
    delete, preserved = [], []
    for folder, subfolders, files in os.walk(root):
        if os.path.realpath(folder) in kept or "KEEP" in files:
            preserved.append(folder)
            subfolders[:] = []
            continue
        subfolders[:] = [s for s in subfolders
                         if os.path.realpath(os.path.join(folder, s)).startswith(root + os.sep)]  # no links out
        for name in files:
            path = os.path.join(folder, name)
            if os.path.splitext(name)[1].lower() in MEDIA and not os.path.islink(path):
                delete.append((path, os.path.getsize(path)))
    return root, delete, preserved


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--keep", action="append", default=[])
    ap.add_argument("--delete", action="store_true")
    a = ap.parse_args()
    if len(os.path.realpath(a.root).rstrip("\\/").split(os.sep)) < 3:
        sys.exit("refused: the root is too close to the drive")
    root, delete, preserved = plan(a.root, a.keep)
    total = sum(size for _, size in delete)
    print(f"root {root}\nmedia files {len(delete)}, {total / 2**30:.2f} GiB")
    for folder in preserved:
        print(f"kept  {folder}")
    if not a.delete:
        print("nothing deleted (add --delete)")
        return
    record = os.path.join(root, f"cleanup-{time.strftime('%Y%m%d-%H%M%S')}.json")
    with open(record, "w", encoding="utf-8") as f:
        json.dump({"root": root, "kept": preserved, "files": delete, "bytes": total}, f, ensure_ascii=False, indent=1)
    failed = []
    for path, _ in delete:
        try:
            os.remove(path)
        except OSError as e:
            failed.append(f"{path}: {e}")
    print(f"deleted {len(delete) - len(failed)}, failed {len(failed)}; record {record}")
    for line in failed[:10]:
        print("  " + line)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
