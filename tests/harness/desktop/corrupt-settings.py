"""Damages files of a TEST settings folder (Phase 5.6 recovery check). Refuses any folder that is not
named like a test run (the path must contain 'p56' or 'test-media'). Usage: corrupt-settings.py <settings dir>"""
import json, os, sys, glob
d = os.path.abspath(sys.argv[1])
if not ('p56' in d or 'test-media' in d.replace(chr(92), '/')):
    sys.exit('refusing: not a test settings folder')
app = json.load(open(os.path.join(d, 'app.json'), encoding='utf-8'))
prof = json.load(open(os.path.join(d, 'profiles', app['lastProfileId'] + '.json'), encoding='utf-8'))
done = []
def dmg(path, text):
    open(path, 'w', encoding='utf-8', newline='').write(text); done.append(os.path.relpath(path, d))
coll = os.path.join(d, 'scene-collections', f"{prof['sceneCollectionId']}.json")
dmg(coll, open(coll, encoding='utf-8').read()[:40])                    # truncated JSON (has .bak)
ws = glob.glob(os.path.join(d, 'workspaces', '*.json'))[0]
dmg(ws, 'not json at all')                                             # garbage (has .bak)
rec = [p for p in glob.glob(os.path.join(d, 'presets', 'recording', '*.json'))][0]
if os.path.exists(rec + '.bak'): os.remove(rec + '.bak')
dmg(rec, '{"id": ')                                                    # damaged, no backup
dmg(os.path.join(d, 'app.json'), '\x00\x00broken')                     # app settings (has .bak)
print('damaged:', ', '.join(done))
