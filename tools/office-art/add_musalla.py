# One-off map transform (2026-12-10, prayer times in the office): grows office.tmj by nine columns on the
# right and puts a musalla there, entered from the lounge. Kept for the record; running it twice refuses.
#
#   python tools/office-art/add_musalla.py
#
# Layout (tile coords after the change, map 43 wide):
#   x = 33        the old outer wall, now the wall between the lounge and the musalla; a door at (33, 15)
#   x = 34 .. 41  the musalla, rows y = 3 .. 25 (zone `musalla`)
#   x = 42        the new outer wall; the mihrab is drawn in it at y = 13 .. 15
# The rows face right (east; the qibla from Cairo is south-east): the imam at (41, 14), two men's rows at
# x = 39 and 37, the women's row at x = 35, each filled from the middle (y = 14) outwards, y = 8 .. 20.
# The minbar stands right of the mihrab as the people face it: its top step (40, 17) is where the imam gives
# the khutbah, its body (41, 17..18) blocks. Quran shelf on the north wall, shoe rack by the door, the wudu
# basin along the south wall with three taps, a bench beside it.
import json, os, sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
MAP = os.path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'maps', 'office.tmj')
ADD = 9

m = json.load(open(MAP, encoding='utf8'))
W, H = m['width'], m['height']
if W != 34:
    sys.exit(f'office.tmj is {W} wide, not 34: already grown?')
NW = W + ADD
L = {l['name']: l for l in m['layers']}

def get(name, x, y):
    return L[name]['data'][y * W + x]

new = {}
for name, l in L.items():
    if l.get('type') != 'tilelayer':
        continue
    rows = []
    for y in range(H):
        row = l['data'][y * W:(y + 1) * W] + [0] * ADD
        rows.append(row)
    new[name] = rows

def setv(name, x, y, v):
    new[name][y][x] = v

COLL = get('collision', 33, 5)  # the collision tile id the map uses
for y in range(H):
    # the new outer wall copies the old one
    for name in ('walls', 'floor', 'collision'):
        setv(name, 42, y, get(name, 33, y))
    for x in range(34, 42):
        if y <= 2 or y == H - 1:   # the north wall's face rows and the south wall
            for name in ('walls', 'floor', 'collision'):
                setv(name, x, y, get(name, 30, y))
        else:
            setv('floor', x, y, get('floor', 30, 20 if y < H - 2 else 25))

# the door from the lounge
setv('walls', 33, 15, 0)
setv('collision', 33, 15, 0)
setv('furniture-above', 32, 15, 0)   # a wall ornament on the old outer wall (not drawn in the backdrop)

# blocking props inside the musalla
blocks = [(41, 17), (41, 18)]                         # the minbar's body
blocks += [(x, 3) for x in range(36, 40)]             # Quran shelf on the north wall
blocks += [(34, 12), (34, 13)]                         # shoe rack by the door
blocks += [(x, 25) for x in range(35, 42)]            # wudu basin along the south wall
blocks += [(34, 22), (34, 23)]                         # the bench
for (x, y) in blocks:
    setv('collision', x, y, COLL)

for name, rows in new.items():
    L[name]['data'] = [v for row in rows for v in row]
    L[name]['width'] = NW
m['width'] = NW

def point(name, x, y):
    return {'height': 0, 'id': 0, 'name': name, 'point': True, 'rotation': 0, 'type': '', 'visible': True,
            'width': 0, 'x': x * 16, 'y': y * 16}

def middle_out(lo, hi, mid):
    out = [mid]
    for d in range(1, hi - lo + 1):
        for y in (mid - d, mid + d):
            if lo <= y <= hi and y not in out:
                out.append(y)
    return out

objs = L['spawn-points']['objects']
next_id = max([o.get('id', 0) for l in m['layers'] if l.get('type') == 'objectgroup' for o in l['objects']] + [m.get('nextobjectid', 1)]) + 1
added = [point('musalla-imam', 41, 14), point('musalla-minbar', 40, 17), point('musalla-door', 34, 15)]
added += [point(f'wudu-{i + 1}', x, 24) for i, x in enumerate((36, 38, 40))]
n = 0
for rx in (39, 37):
    for y in middle_out(8, 20, 14):
        n += 1
        added.append(point(f'musalla-men-{n}', rx, y))
for i, y in enumerate(middle_out(8, 20, 14)):
    added.append(point(f'musalla-women-{i + 1}', 35, y))
for o in added:
    o['id'] = next_id; next_id += 1
objs.extend(added)
zones = next(l for l in m['layers'] if l['name'] == 'zones')
zones['objects'].append({'height': 23 * 16, 'id': next_id, 'name': 'musalla', 'rotation': 0, 'type': '', 'visible': True,
                         'width': 8 * 16, 'x': 34 * 16, 'y': 3 * 16})
next_id += 1
m['nextobjectid'] = next_id

json.dump(m, open(MAP, 'w', encoding='utf8'), separators=(',', ':'))
print('office.tmj is now', NW, 'x', H, '; added', len(added), 'spawn points and the musalla zone')
