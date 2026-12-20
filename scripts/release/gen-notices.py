"""THIRD_PARTY_NOTICES generator (Phase 7, D-81).

Reads licenses/third-party.json, walks the shipped runtime folder and the UI's npm dependencies, and writes
  <out>/THIRD_PARTY_NOTICES.txt and <out>/licenses/<component>/<license files>.
Fails (exit 2) when a shipped binary/data file matches no component: an unknown file must be classified by a person.
Usage: py -I gen-notices.py --runtime <dir> --out <package dir> --roots deps=<dir> qt=<dir> cef=<dir> obs=<dir> webview2=<dir> [--ui <ui dir>]
Nothing here is legal advice; 'unverified' entries say so in the output.
"""
import argparse, fnmatch, json, os, shutil, sys

ap = argparse.ArgumentParser()
ap.add_argument("--runtime", required=True)
ap.add_argument("--out", required=True)
ap.add_argument("--map", default=os.path.join(os.path.dirname(__file__), "..", "..", "licenses", "third-party.json"))
ap.add_argument("--roots", nargs="*", default=[])
ap.add_argument("--ui", default="")
ap.add_argument("--version", default="")
args = ap.parse_args()
roots = dict(r.split("=", 1) for r in args.roots)
data = json.load(open(args.map, encoding="utf-8"))

files = []
for dp, _, fn in os.walk(args.runtime):
    for f in fn:
        rel = os.path.relpath(os.path.join(dp, f), args.runtime).replace("\\", "/")
        if rel.endswith(".pdb"):
            continue
        files.append(rel)


def match(rel, pats):
    for p in pats:
        if fnmatch.fnmatchcase(rel, p):
            return True
        if p.endswith("/**") and rel.startswith(p[:-2]):
            return True
    return False


assigned, unknown = {}, []
for rel in sorted(files):
    hit = [c["id"] for c in data["components"] if match(rel, c["patterns"])]
    if not hit:
        unknown.append(rel)
    else:
        assigned.setdefault(hit[0], []).append(rel)
if unknown:
    print("UNCLASSIFIED shipped files (add them to licenses/third-party.json):", file=sys.stderr)
    for u in unknown[:40]:
        print("  " + u, file=sys.stderr)
    print(f"  ({len(unknown)} total)", file=sys.stderr)
    sys.exit(2)

lic_out = os.path.join(args.out, "licenses")
os.makedirs(lic_out, exist_ok=True)
lines = [
    "THIRD-PARTY NOTICES / 제3자 라이선스 고지",
    "=" * 60,
    "",
    "This program contains or links the components below. Each component keeps its own license; the texts that came",
    "with the components are in the 'licenses' folder next to this file.",
    "이 프로그램은 아래 구성 요소를 포함하거나 연결합니다. 각 구성 요소는 자신의 라이선스를 따르며, 함께 제공된 원문은 이 파일 옆의",
    "'licenses' 폴더에 있습니다.",
    "",
    "STATUS / 상태: 'file-verified' = license text shipped with the component was read; 'unverified' = the usual license of the",
    "product, NOT checked against this exact build. Nothing here is legal advice. The license of this program itself and the",
    "source-disclosure obligations of the GPL components are NOT decided yet (open items L-1, L-2, O-4 in the project docs).",
    "",
]
if args.version:
    lines += [f"Program version: {args.version}", ""]
for c in data["components"]:
    n = len(assigned.get(c["id"], []))
    if n == 0 and c["patterns"]:
        continue
    lines += [f"## {c['name']}", f"  version: {c.get('version') or 'n/a'}", f"  license: {c['spdx']}", f"  status: {c['status']}"]
    if c.get("url"):
        lines.append(f"  source/info: {c['url']}")
    if n:
        lines.append(f"  files: {n}")
    if c.get("note"):
        lines.append(f"  note: {c['note']}")
    copied = []
    for lf in c.get("licenseFiles", []):
        root, rel = lf.split(":", 1)
        src = os.path.join(roots.get(root, ""), rel.replace("/", os.sep))
        if roots.get(root) and os.path.isfile(src):
            d = os.path.join(lic_out, c["id"])
            os.makedirs(d, exist_ok=True)
            name = os.path.basename(rel)
            if name.upper() == "CREDITS.HTML":
                name = "chromium-credits.html"
            shutil.copyfile(src, os.path.join(d, name))
            copied.append(f"licenses/{c['id']}/{name}")
        else:
            lines.append(f"  (license text not found at build time: {lf})")
    if copied:
        lines.append("  license texts: " + ", ".join(copied))
    lines.append("")

if args.ui:
    pkg = json.load(open(os.path.join(args.ui, "package.json"), encoding="utf-8"))
    lines += ["## UI libraries bundled into the user interface (npm production dependencies)", ""]
    for name in sorted(pkg.get("dependencies", {})):
        pj = os.path.join(args.ui, "node_modules", name, "package.json")
        if os.path.isfile(pj):
            m = json.load(open(pj, encoding="utf-8"))
            lines.append(f"  {name} {m.get('version', '?')}: {m.get('license', 'unknown')}  (status: file-verified from the package's own package.json)")
            for cand in ("LICENSE", "LICENSE.md", "LICENSE.txt", "license"):
                lp = os.path.join(args.ui, "node_modules", name, cand)
                if os.path.isfile(lp):
                    d = os.path.join(lic_out, "npm", name)
                    os.makedirs(d, exist_ok=True)
                    shutil.copyfile(lp, os.path.join(d, os.path.basename(lp)))
                    break
        else:
            lines.append(f"  {name}: not installed here (status: unverified)")
    lines.append("")
open(os.path.join(args.out, "THIRD_PARTY_NOTICES.txt"), "w", encoding="utf-8", newline="\n").write("\n".join(lines))
print(f"notices: {len(files)} files classified into {len(assigned)} components, license folder {lic_out}")
