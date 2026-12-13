# Builds the office floor in Blender from office.tmj and renders it as one backdrop image.
#
# Run headless on a machine with a GPU, with BLENDER_USER_RESOURCES set to a scratch folder:
#   tools/office-art/render.sh            (or see that file for the exact command)
#
# The map is the truth: walls come from the walls layer, furniture from the furniture layers' tile
# ids, floors from the zones. One tile is one Blender unit. The camera is orthographic and tilted
# TILT degrees towards the north, and the ground is stretched by 1/cos(TILT) along Y, so every
# ground point lands exactly on its tile in the image: agents walk on the same grid as before, and
# things that stand up (walls, screens, shelves) rise up the image like 3/4 pixel art.
#
# Writes src/renderer/src/assets/office/backdrop.png (4 px per map px) and backdrop.json (where the
# desk screens are, for the lit-screen overlay).

import bpy, json, math, os, sys

ROOT = os.environ.get('OFFICE_ROOT') or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
MAP = os.path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'maps', 'office.tmj')
OUT_DIR = os.environ.get('OFFICE_OUT') or os.path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'office')  # OFFICE_OUT: a preview elsewhere
TEX_DIR = os.path.join(ROOT, 'tools', 'office-art', 'textures')
PX_PER_TILE = int(os.environ.get('OFFICE_PX', '64'))   # image px per 16 px map tile (64 = 4x)
SAMPLES = int(os.environ.get('OFFICE_SAMPLES', '96'))
TILT = math.radians(30)
K = 1 / math.cos(TILT)    # ground stretch along Y
S = math.sin(TILT)        # how far up the image one unit of height goes

m = json.load(open(MAP, encoding='utf8'))
W, H = m['width'], m['height']
layer = {l['name']: l for l in m['layers']}
def gid(name, x, y):
    if x < 0 or y < 0 or x >= W or y >= H: return 0
    return layer[name]['data'][y * W + x] & 0x1FFFFFFF
def fb(x, y): return gid('furniture-below', x, y)
def fa(x, y): return gid('furniture-above', x, y)
def any_g(x, y): return fb(x, y) or fa(x, y)
spawn = {o['name']: (o['x'] / 16, o['y'] / 16) for o in layer['spawn-points']['objects']}

# ── scene reset ─────────────────────────────────────────────────────────────
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
col = scene.collection

def to_world(x, y, z=0.0):
    return (x, -y * K, z)

# ── materials ───────────────────────────────────────────────────────────────
MATS = {}
def mat(name, color, rough=0.5, metal=0.0, emit=None, emit_strength=0.0, coat=0.0, alpha=1.0, transmission=0.0):
    if name in MATS: return MATS[name]
    mt = bpy.data.materials.new(name)
    mt.use_nodes = True
    b = mt.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if coat: b.inputs['Coat Weight'].default_value = coat
    if transmission: b.inputs['Transmission Weight'].default_value = transmission
    if alpha < 1: b.inputs['Alpha'].default_value = alpha
    if emit:
        b.inputs['Emission Color'].default_value = (*emit, 1)
        b.inputs['Emission Strength'].default_value = emit_strength
    MATS[name] = mt
    return mt

def srgb(h):
    h = h.lstrip('#')
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple((v / 12.92) if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)

def floor_mat(name, base, alt, scale, kind):
    """Procedural floors: 'planks' (wood), 'tiles' (carpet tiles / terrazzo)."""
    if name in MATS: return MATS[name]
    mt = bpy.data.materials.new(name); mt.use_nodes = True
    nt = mt.node_tree; n = nt.nodes; L = nt.links
    b = n['Principled BSDF']
    tc = n.new('ShaderNodeTexCoord')
    mp = n.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (1, 1 / K, 1)   # undo the ground stretch: planks keep their shape
    L.new(tc.outputs['Object'], mp.inputs['Vector'])
    br = n.new('ShaderNodeTexBrick')
    br.inputs['Color1'].default_value = (*base, 1)
    br.inputs['Color2'].default_value = (*alt, 1)
    br.inputs['Mortar'].default_value = (*[c * 0.82 for c in base], 1)
    if kind == 'planks':
        br.offset = 0.5; br.squash = 1
        br.inputs['Scale'].default_value = scale
        br.inputs['Mortar Size'].default_value = 0.004
        br.inputs['Brick Width'].default_value = 1.6
        br.inputs['Row Height'].default_value = 0.22
    else:
        br.offset = 0.0
        br.inputs['Scale'].default_value = scale
        br.inputs['Mortar Size'].default_value = 0.006
        br.inputs['Brick Width'].default_value = 0.5
        br.inputs['Row Height'].default_value = 0.5
    L.new(mp.outputs['Vector'], br.inputs['Vector'])
    noise = n.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 60 if kind != 'planks' else 8
    noise.inputs['Detail'].default_value = 8
    L.new(mp.outputs['Vector'], noise.inputs['Vector'])
    mix = n.new('ShaderNodeMix'); mix.data_type = 'RGBA'; mix.blend_type = 'MULTIPLY'
    mix.inputs['Factor'].default_value = 0.18 if kind == 'planks' else 0.12
    L.new(br.outputs['Color'], mix.inputs['A'])
    L.new(noise.outputs['Color'], mix.inputs['B'])
    L.new(mix.outputs['Result'], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.45 if kind == 'planks' else 0.85
    if kind == 'planks': b.inputs['Coat Weight'].default_value = 0.25
    MATS[name] = mt
    return mt

WHITE = mat('wall', srgb('f4f2ee'), 0.7)

def plaster_mat(name, color):
    """Warm plaster for the walls (2026-12-10): a faint mottle and bump, not flat white."""
    if name in MATS: return MATS[name]
    mt = bpy.data.materials.new(name); mt.use_nodes = True
    nt = mt.node_tree; n = nt.nodes; L = nt.links
    b = n['Principled BSDF']
    noise = n.new('ShaderNodeTexNoise'); noise.inputs['Scale'].default_value = 9; noise.inputs['Detail'].default_value = 10
    ramp = n.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (*[c * 0.93 for c in color], 1)
    ramp.color_ramp.elements[1].color = (*color, 1)
    L.new(noise.outputs['Fac'], ramp.inputs['Fac']); L.new(ramp.outputs['Color'], b.inputs['Base Color'])
    bump = n.new('ShaderNodeBump'); bump.inputs['Strength'].default_value = 0.08
    L.new(noise.outputs['Fac'], bump.inputs['Height']); L.new(bump.outputs['Normal'], b.inputs['Normal'])
    b.inputs['Roughness'].default_value = 0.85
    MATS[name] = mt
    return mt

PLASTER = plaster_mat('plaster', srgb('f1e8da'))
CAP = mat('wallcap', srgb('59616b'), 0.6)
OAK = mat('oak', srgb('c9a27a'), 0.4, coat=0.3)
WALNUT = mat('walnut', srgb('5e4130'), 0.35, coat=0.4)
DESKTOP = mat('desktop', srgb('ece8e1'), 0.35, coat=0.2)
BLACKMETAL = mat('blackmetal', srgb('22252a'), 0.35, metal=0.6)
STEEL = mat('steel', srgb('b8bcc2'), 0.25, metal=0.9)
SCREEN = mat('screen', srgb('121820'), 0.15, coat=0.6)
CHAIR = mat('chair', srgb('2b2f36'), 0.6)
CHAIR_ACC = mat('chair_acc', srgb('3d6f8f'), 0.7)
FABRIC = mat('fabric', srgb('4f6b73'), 0.9)
FABRIC2 = mat('fabric2', srgb('b5835a'), 0.85)
POT = mat('pot', srgb('e9e6e0'), 0.5)
POT2 = mat('pot2', srgb('39403f'), 0.5)
LEAF = mat('leaf', srgb('3f7a3a'), 0.6)
LEAF2 = mat('leaf2', srgb('5d9a48'), 0.6)
GLASS = mat('glass', srgb('8fc3e6'), 0.05, emit=srgb('a9d6f5'), emit_strength=1.6)
BOOKS = [mat(f'book{i}', srgb(c), 0.7) for i, c in enumerate(['b0413e', '2f5d8a', 'd9a441', '3d7a5a', '6b4c7a', 'e3ddd0'])]
RUG = mat('rug', srgb('c8b79a'), 0.95)
RUG2 = mat('rug2', srgb('5c6f7d'), 0.95)
VEND = mat('vend', srgb('2e3640'), 0.4, metal=0.3)
VENDGLOW = mat('vendglow', srgb('dff3ff'), 0.2, emit=srgb('d9efff'), emit_strength=2.2)
FRIDGE = mat('fridge', srgb('d5d8dc'), 0.25, metal=0.7)
RED = mat('red', srgb('c0392b'), 0.5)
MAT_DOOR = mat('doormat', srgb('3b3b3b'), 0.95)

FLOOR_WOOD = floor_mat('floor_wood', srgb('d8c3a5'), srgb('cdb593'), 0.9, 'planks')
FLOOR_WALNUT = floor_mat('floor_walnut', srgb('8a6248'), srgb('7a5540'), 0.9, 'planks')
CARPET = floor_mat('carpet', srgb('5d6873'), srgb('56616c'), 0.5, 'tiles')
CARPET_WARM = floor_mat('carpet_warm', srgb('8d8279'), srgb('857a71'), 0.5, 'tiles')
TERRAZZO = floor_mat('terrazzo', srgb('ebe7df'), srgb('e4dfd6'), 0.5, 'tiles')

# ── geometry helpers ────────────────────────────────────────────────────────
def box(name, x0, y0, x1, y1, z0, z1, material, bevel=0.03):
    """An axis-aligned box over tiles x0..x1, y0..y1 (map tile coords), from height z0 to z1."""
    me = bpy.data.meshes.new(name)
    X0, X1 = x0, x1
    Y0, Y1 = -y1 * K, -y0 * K
    v = [(X0, Y0, z0), (X1, Y0, z0), (X1, Y1, z0), (X0, Y1, z0),
         (X0, Y0, z1), (X1, Y0, z1), (X1, Y1, z1), (X0, Y1, z1)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    me.from_pydata(v, [], f); me.update()
    ob = bpy.data.objects.new(name, me); col.objects.link(ob)
    ob.data.materials.append(material)
    if bevel:
        md = ob.modifiers.new('bevel', 'BEVEL'); md.width = bevel; md.segments = 2
    return ob

def cyl(name, x, y, r, z0, z1, material, verts=24):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=z1 - z0, location=to_world(x, y, (z0 + z1) / 2))
    ob = bpy.context.active_object; ob.name = name
    ob.scale = (1, K, 1)
    ob.data.materials.append(material)
    return ob

def ball(name, x, y, z, r, material, squash=(1, 1, 1)):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=r, location=to_world(x, y, z))
    ob = bpy.context.active_object; ob.name = name
    ob.scale = (squash[0], squash[1] * K, squash[2])
    bpy.ops.object.shade_smooth()
    ob.data.materials.append(material)
    return ob

# ── floors ──────────────────────────────────────────────────────────────────
def floor_rect(x0, y0, x1, y1, material, z=0.0):
    box('floor', x0, y0, x1, y1, z - 0.05, z, material, bevel=0)

floor_rect(0, 0, W, H, FLOOR_WOOD)
floor_rect(1, 3, 7, 8, FLOOR_WALNUT, 0.002)                     # CEO office
zb = layer['zones']['objects']
for o in zb:
    if o['name'] == 'boardroom':
        floor_rect(o['x'] / 16 + 1, o['y'] / 16, (o['x'] + o['width']) / 16, (o['y'] + o['height']) / 16, CARPET_WARM, 0.002)
floor_rect(25, 11, 33, 26, TERRAZZO, 0.002)                     # café and lounge
floor_rect(19, 3, 25, 8, CARPET, 0.002)                          # war room
floor_rect(26, 3, 33, 8, CARPET, 0.002)                          # top-right office
for y0 in (11, 16, 21):                                          # the three... six desk bands sit on carpet
    floor_rect(1, y0 + 0.4, 24, y0 + 3.9, CARPET, 0.002)
floor_rect(15.2, 25.2, 17.8, 26.0, MAT_DOOR, 0.004)              # doormat at the entrance

# ── walls ───────────────────────────────────────────────────────────────────
# A wall tile's footprint is every walls-layer tile except the top two of its vertical run: those
# two rows are the wall's face in the old 3/4 art, and the 3D wall rises over them by itself.
WALL_H = 2 / S            # rises two tiles up the image
isw = [[bool(gid('walls', x, y)) for x in range(W)] for y in range(H)]
for x in range(W):
    y = 0
    while y < H:
        if not isw[y][x]: y += 1; continue
        y0 = y
        while y < H and isw[y][x]: y += 1
        run = y - y0
        if run >= 3:
            for yy in range(y0 + 2, y):
                box('wall', x, yy, x + 1, yy + 1, 0, WALL_H, PLASTER, bevel=0)
                box('cap', x, yy, x + 1, yy + 1, WALL_H, WALL_H + 0.06, CAP, bevel=0)
        else:
            h = 0.5 / S if run == 1 else 1 / S
            for yy in range(y0, y):
                box('wall', x, yy, x + 1, yy + 1, 0, h, PLASTER, bevel=0)
                box('cap', x, yy, x + 1, yy + 1, h, h + 0.06, CAP, bevel=0)

# windows and the clock on the outer north wall (its south face is ground y = 3)
for x in range(W - 1):
    if fa(x, 2) == 343 and fa(x + 1, 2) == 344:
        g = box('window', x + 0.15, 2.96, x + 1.85, 3.0, 1.0, WALL_H - 0.5, GLASS, bevel=0)
        box('wframe', x + 0.08, 2.95, x + 1.92, 2.99, 0.92, 1.0, CAP, bevel=0)
        box('wframe', x + 0.08, 2.95, x + 1.92, 2.99, WALL_H - 0.5, WALL_H - 0.42, CAP, bevel=0)
        box('wframe', x + 0.97, 2.94, x + 1.03, 2.98, 1.0, WALL_H - 0.5, CAP, bevel=0)
for x in range(W):
    if fa(x, 2) == 370:
        cyl('clock', x + 0.5, 2.97, 0.34, 0, 0.05, WHITE).rotation_euler = (math.radians(90), 0, 0)
        c = bpy.context.active_object; c.location = to_world(x + 0.5, 2.94, WALL_H - 1.0); c.scale = (1, 1, 1)
        box('clockrim', x + 0.12, 2.9, x + 0.88, 2.93, WALL_H - 1.38, WALL_H - 1.36, CAP, bevel=0)

# ── furniture ───────────────────────────────────────────────────────────────
DESK_H = 1.5
screens = []

def office_chair(x, y, facing_north=True, accent=CHAIR):
    cx, cy = x + 0.5, y + 0.55
    cyl('chairbase', cx, cy, 0.34, 0.05, 0.12, BLACKMETAL, 5)
    cyl('chairpost', cx, cy, 0.05, 0.12, 0.85, BLACKMETAL, 12)
    box('seat', cx - 0.36, cy - 0.32, cx + 0.36, cy + 0.32, 0.85, 1.05, accent, bevel=0.08)
    by = cy + 0.3 if facing_north else cy - 0.38
    box('back', cx - 0.34, by, cx + 0.34, by + 0.1, 1.0, 2.0, accent, bevel=0.06)

def workstation(x, y, top=DESKTOP, legs=BLACKMETAL, monitor=True, mx=None, mw=0.95, mtop=1.55):
    """Desk gids 2,3,4 at (x..x+2, y): the desk, its legs, a monitor and keyboard (centred, or at `mx`; `mw` the
    monitor's half width, `mtop` its top above the desk)."""
    y0, y1 = y + 0.3, y + 1.25
    box('desktop', x + 0.08, y0, x + 2.92, y1, DESK_H - 0.08, DESK_H, top, bevel=0.02)
    for lx in (x + 0.15, x + 2.75):
        box('leg', lx, y0 + 0.05, lx + 0.1, y1 - 0.05, 0, DESK_H - 0.08, legs, bevel=0)
    box('modesty', x + 0.2, y0 + 0.05, x + 2.8, y0 + 0.1, 0.5, DESK_H - 0.08, legs, bevel=0)
    if monitor:
        mx, my = (x + 1.5 if mx is None else mx), y0 + 0.2
        box('mstand', mx - 0.1, my, mx + 0.1, my + 0.08, DESK_H, DESK_H + 0.55, BLACKMETAL, bevel=0)
        box('mfoot', mx - 0.25, my - 0.05, mx + 0.25, my + 0.2, DESK_H, DESK_H + 0.03, BLACKMETAL, bevel=0)
        z0, z1 = DESK_H + 0.35, DESK_H + mtop
        box('monitor', mx - mw, my + 0.08, mx + mw, my + 0.16, z0, z1, BLACKMETAL, bevel=0.02)
        box('screen', mx - (mw - 0.07), my + 0.16, mx + (mw - 0.07), my + 0.17, z0 + 0.07, z1 - 0.07, SCREEN, bevel=0)
        # the screen's rect in map px, for the lit overlay: ground y my+0.17, heights z0+0.07..z1-0.07
        sy_top = (my + 0.17 - (z1 - 0.07) * S) * 16
        sy_bot = (my + 0.17 - (z0 + 0.07) * S) * 16
        screens.append({'desk': [x, y], 'x': round((mx - (mw - 0.07)) * 16, 2), 'y': round(sy_top, 2),
                        'w': round(2 * (mw - 0.07) * 16, 2), 'h': round(sy_bot - sy_top, 2)})
        box('keyboard', mx - 0.45, y1 - 0.45, mx + 0.45, y1 - 0.2, DESK_H, DESK_H + 0.04, mat('kb', srgb('d9dbde'), 0.5), bevel=0)
        box('mouse', mx + 0.65, y1 - 0.42, mx + 0.78, y1 - 0.25, DESK_H, DESK_H + 0.05, mat('kb', srgb('d9dbde')), bevel=0.01)

def plant(x, y, big=True, pot=POT):
    cx, cy = x + 0.5, y + 0.6
    r = 0.32 if big else 0.22
    cyl('pot', cx, cy, r, 0, 0.7 if big else 0.45, pot, 20)
    top = 0.7 if big else 0.45
    import random
    rnd = random.Random(int(x * 100 + y))
    n = 7 if big else 4
    for i in range(n):
        a = rnd.random() * math.tau
        d = rnd.random() * (0.25 if big else 0.15)
        ball('leaf', cx + math.cos(a) * d, cy + math.sin(a) * d * 0.6, top + 0.35 + rnd.random() * (0.9 if big else 0.4),
             0.28 if big else 0.2, LEAF if i % 2 else LEAF2, (1, 0.8, 1.2))

def bookcase(x0, y0, x1, y1, h):
    box('case', x0, y0, x1, y1, 0, h, OAK, bevel=0.02)
    shelves = 4
    for s in range(shelves):
        z = 0.25 + s * (h - 0.4) / shelves
        bx = x0 + 0.1
        i = s
        while bx < x1 - 0.2:
            bw = 0.08 + ((i * 37) % 7) * 0.015
            bh = (h - 0.4) / shelves * (0.6 + ((i * 13) % 5) * 0.07)
            box('book', bx, y1 - 0.02, bx + bw, y1, z, z + bh, BOOKS[i % len(BOOKS)], bevel=0)
            bx += bw + 0.01; i += 1

seen = set()
# The secretary's seat (2026-12-11): its desk is in the CEO's room but is a plain desk with a monitor.
sec_seat = spawn.get('desk-secretary')
for y in range(H):
    for x in range(W):
        g = fb(x, y); a = fa(x, y)
        # desks (2 3 4): a workstation; the CEO's desk is walnut and carries a laptop instead
        if g == 2 and fb(x + 1, y) == 3 and fb(x + 2, y) == 4:
            # the secretary's desk: its seat is on the row below, under one of the desk's tiles
            secretary = sec_seat is not None and int(sec_seat[1]) == y + 1 and x <= int(sec_seat[0]) <= x + 2
            ceo = x <= 6 and y <= 7 and not secretary
            has_monitor = gid('furniture-above', x + 1, y - 1) == 365 or gid('furniture-above', x, y - 1) == 365
            if secretary:
                # the monitor in front of its chair (kept on the desk; smaller, so it stays under the calligraphy on
                # the wall behind), papers and a few books on the rest
                workstation(x, y, DESKTOP, BLACKMETAL, monitor=True, mx=min(sec_seat[0] + 0.5, x + 2.05), mw=0.8, mtop=1.1)
                px = x + 0.3 if sec_seat[0] > x + 1 else x + 2.0
                box('papers', px, y + 0.6, px + 0.6, y + 1.1, DESK_H, DESK_H + 0.1, WHITE, bevel=0.01)
                box('papers2', px + 0.05, y + 0.62, px + 0.55, y + 1.05, DESK_H + 0.1, DESK_H + 0.13, mat('paper2', srgb('f3e7c4'), 0.8), bevel=0)
                for i in range(3):
                    box('deskbook', px + 0.05 + i * 0.13, y + 0.42, px + 0.16 + i * 0.13, y + 0.6, DESK_H, DESK_H + 0.45 - i * 0.05, BOOKS[i], bevel=0)
            else:
                workstation(x, y, WALNUT if ceo else DESKTOP, BLACKMETAL, monitor=has_monitor)
            if ceo:
                box('laptop', x + 1.0, y + 0.55, x + 2.0, y + 1.05, DESK_H, DESK_H + 0.04, STEEL, bevel=0.01)
                box('lapscreen', x + 1.0, y + 0.5, x + 2.0, y + 0.55, DESK_H, DESK_H + 0.6, BLACKMETAL, bevel=0.01)
        # chairs
        if g == 289:
            desk_south = fb(x, y + 1) in (2, 3, 4)
            office_chair(x, y, facing_north=not desk_south, accent=CHAIR)
        if g == 257: office_chair(x, y, facing_north=False, accent=mat('confchair', srgb('7d8590'), 0.6))
        if g == 274: office_chair(x, y, facing_north=True, accent=mat('confchair', srgb('7d8590'), 0.6))
        # plants
        if g in (470, 471, 472): plant(x, y, True)
        if g == 468 or a in (452, 451): plant(x, y + (0.2 if a else 0), False, POT2)
        # bins
        if g == 297 and (x, y) not in seen:
            cyl('bin', x + 0.5, y + 0.55, 0.22, 0, 0.6, STEEL, 20)
        # the café: counter, coffee machine, fridge, shelf, vending machine, table
        if g == 38 and fb(x + 1, y) == 40:
            box('counter', x, y + 0.1, x + 3, y + 1.9, 0, 1.6, WHITE, bevel=0.02)
            box('countertop', x - 0.03, y + 0.05, x + 3.03, y + 1.95, 1.6, 1.7, OAK, bevel=0.02)
            box('coffee', x + 0.2, y + 0.3, x + 0.9, y + 0.9, 1.7, 2.6, BLACKMETAL, bevel=0.05)
            box('coffeefront', x + 0.25, y + 0.9, x + 0.85, y + 0.92, 2.2, 2.5, STEEL, bevel=0)
            cyl('cup', x + 1.4, y + 0.8, 0.1, 1.7, 1.9, WHITE, 12)
            box('sink', x + 2.0, y + 0.4, x + 2.8, y + 1.1, 1.66, 1.71, STEEL, bevel=0)
        if g == 285:
            box('fridge', x + 0.05, y + 0.2, x + 1.0, y + 1.9, 0, 4.0, FRIDGE, bevel=0.04)
            box('handle', x + 0.8, y + 1.9, x + 0.85, y + 1.95, 1.8, 3.2, BLACKMETAL, bevel=0)
        if g == 207 and fb(x + 1, y) == 208:
            bookcase(x + 0.05, y + 0.6, x + 1.95, y + 1.9, 3.6)
        if g == 1026 and (x, y) not in seen:
            box('vending', x - 0.9, y + 0.6, x + 2.0, y + 3.0, 0, 4.2, VEND, bevel=0.05)
            box('vendglass', x - 0.7, y + 3.0, x + 1.2, y + 3.02, 1.2, 3.9, VENDGLOW, bevel=0)
            for i in range(4):
                for j in range(5):
                    box('snack', x - 0.6 + j * 0.36, y + 3.03, x - 0.4 + j * 0.36, y + 3.05,
                        1.4 + i * 0.6, 1.7 + i * 0.6, BOOKS[(i + j) % 5], bevel=0)
            seen.add((x, y))
        # the side sofa on the café's east wall (2248 .. 2296)
        if g == 2248:
            box('sofa', x + 0.1, y, x + 1.0, y + 4.0, 0, 1.0, FABRIC, bevel=0.1)
            box('sofaback', x + 0.75, y, x + 1.0, y + 4.0, 1.0, 2.0, FABRIC, bevel=0.1)
            for i in range(2):
                box('cushion', x + 0.15, y + 0.15 + i * 1.9, x + 0.75, y + 1.9 + i * 1.9, 1.0, 1.2, FABRIC, bevel=0.1)
        # the lounge sofa (1321..1339) facing south, rug (1374), bookcases (1254, 1286)
        if g == 1321:
            box('sofa', x + 0.05, y + 0.4, x + 2.95, y + 1.8, 0, 1.0, FABRIC2, bevel=0.12)
            box('sofaback', x + 0.05, y + 0.3, x + 2.95, y + 0.7, 1.0, 2.1, FABRIC2, bevel=0.12)
            for i in range(3):
                box('cushion', x + 0.15 + i * 0.93, y + 0.7, x + 1.0 + i * 0.93, y + 1.75, 1.0, 1.25, FABRIC2, bevel=0.1)
        if g == 1374:
            box('rug', x - 0.4, y + 0.05, x + 2.4, y + 1.6, 0.0, 0.03, RUG, bevel=0)
            box('table', x + 0.4, y + 0.3, x + 1.6, y + 1.1, 0.6, 0.75, WALNUT, bevel=0.03)
            box('tableleg', x + 0.9, y + 0.6, x + 1.1, y + 0.8, 0, 0.6, BLACKMETAL, bevel=0)
        if g in (1254, 1286):
            bookcase(x + 0.05, y + 0.5, x + 1.95, y + 1.6, 3.8)
        # the boardroom table (161 is its top-left)
        if g == 161 and fb(x - 1, y) != 161 and (161, y - 1) not in seen and fb(x, y - 1) != 161:
            # find its extent
            x1 = x
            while fb(x1 + 1, y) in (161, 162, 177, 178, 193, 194, 229, 1061, 1062): x1 += 1
            box('conftable', x - 0.1, y + 0.1, x1 + 1.1, y + 1.9, DESK_H - 0.1, DESK_H, WALNUT, bevel=0.04)
            box('confleg', x + 0.3, y + 0.6, x1 + 0.7, y + 1.4, 0, DESK_H - 0.1, BLACKMETAL, bevel=0)
            seen.add((161, y))
        if g == 1650 or a == 1650:
            if (1650, y) not in seen:
                seen.add((1650, y))
                cyl('cafetable', x + 1.0, y + 0.5, 0.75, 1.3, 1.4, WHITE, 32)
                cyl('cafepost', x + 1.0, y + 0.5, 0.07, 0, 1.3, BLACKMETAL, 12)
        if g in (266,) or a == 266:
            box('cooler', x + 0.15, y + 1.3, x + 0.85, y + 2.0, 0, 2.2, WHITE, bevel=0.05)
            cyl('jug', x + 0.5, y + 1.65, 0.28, 2.2, 3.0, GLASS, 16)

# café stools at the café seats; the war-room seat
for n in ('cafe-seat-1', 'cafe-seat-2', 'cafe-seat-3', 'cafe-seat-4'):
    if n in spawn:
        sx, sy = spawn[n]
        cyl('stool', sx + 0.5, sy + 0.55, 0.28, 0.9, 1.05, mat('stool', srgb('d9a441'), 0.5), 20)
        cyl('stoolpost', sx + 0.5, sy + 0.55, 0.05, 0, 0.9, BLACKMETAL, 10)

# ── the musalla (2026-12-10, prayer times in the office) ────────────────────
# Built from the map: zone `musalla` and its spawn points (tools/office-art/add_musalla.py). The rows face
# east (right). The camera looks north, so the east wall's face is edge-on: the mihrab stands out of that wall
# (marble frame, columns, a tiled half-dome hood seen from above), and the musalla's north wall, which faces
# the camera, carries the tiled dado and the calligraphy frieze. Palette from design/prayer-refs.

def tex_mat(name, file, rough=0.6, emit=0.0):
    if name in MATS: return MATS[name]
    mt = bpy.data.materials.new(name); mt.use_nodes = True
    nt = mt.node_tree; b = nt.nodes['Principled BSDF']
    t = nt.nodes.new('ShaderNodeTexImage')
    t.image = bpy.data.images.load(os.path.join(TEX_DIR, file))
    nt.links.new(t.outputs['Color'], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = rough
    if emit:
        nt.links.new(t.outputs['Color'], b.inputs['Emission Color'])
        b.inputs['Emission Strength'].default_value = emit
    MATS[name] = mt
    return mt

def zellige_mat(name, colors, scale):
    """Geometric tile work: Voronoi cells coloured from the palette, with grout."""
    if name in MATS: return MATS[name]
    mt = bpy.data.materials.new(name); mt.use_nodes = True
    nt = mt.node_tree; n = nt.nodes; L = nt.links
    b = n['Principled BSDF']
    tc = n.new('ShaderNodeTexCoord')
    vo = n.new('ShaderNodeTexVoronoi'); vo.inputs['Scale'].default_value = scale
    L.new(tc.outputs['Object'], vo.inputs['Vector'])
    ramp = n.new('ShaderNodeValToRGB'); ramp.color_ramp.interpolation = 'CONSTANT'
    els = ramp.color_ramp.elements
    els[0].color = (*colors[0], 1)
    els[1].position = 1.0; els[1].color = (*colors[-1], 1)
    for i, c in enumerate(colors[1:-1], start=1):
        e = els.new(i / (len(colors) - 1)); e.color = (*c, 1)
    L.new(vo.outputs['Color'], ramp.inputs['Fac'])
    ed = n.new('ShaderNodeTexVoronoi'); ed.feature = 'DISTANCE_TO_EDGE'; ed.inputs['Scale'].default_value = scale
    L.new(tc.outputs['Object'], ed.inputs['Vector'])
    grout = n.new('ShaderNodeMath'); grout.operation = 'GREATER_THAN'; grout.inputs[1].default_value = 0.05
    L.new(ed.outputs['Distance'], grout.inputs[0])
    mix = n.new('ShaderNodeMix'); mix.data_type = 'RGBA'
    mix.inputs['A'].default_value = (*srgb('e9e1cf'), 1)
    L.new(grout.outputs['Value'], mix.inputs['Factor'])
    L.new(ramp.outputs['Color'], mix.inputs['B'])
    L.new(mix.outputs['Result'], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.25
    b.inputs['Coat Weight'].default_value = 0.4
    MATS[name] = mt
    return mt

def panel(name, x0, x1, y, z0, z1, material):
    """A flat picture on a south-facing wall face (it faces the camera), UV 0..1 left to right, bottom to top."""
    me = bpy.data.meshes.new(name)
    Y = -y * K
    me.from_pydata([(x0, Y, z0), (x1, Y, z0), (x1, Y, z1), (x0, Y, z1)], [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new()
    for i, (u, v) in enumerate([(0, 0), (1, 0), (1, 1), (0, 1)]):
        uv.data[i].uv = (u, v)
    me.update()
    ob = bpy.data.objects.new(name, me); col.objects.link(ob)
    ob.data.materials.append(material)
    return ob

def framed(name, x0, x1, y, z0, z1, picture, frame):
    """A framed picture hung on a south-facing wall face."""
    box(name + 'frame', x0 - 0.08, y, x1 + 0.08, y + 0.05, z0 - 0.08 / S, z1 + 0.08 / S, frame, bevel=0.01)
    panel(name, x0, x1, y + 0.055, z0, z1, picture)

CARPET_GREEN = floor_mat('carpet_green', srgb('2f6b3c'), srgb('2c6538'), 0.6, 'tiles')
BAND = mat('band', srgb('e6dab9'), 0.9)
GOLD = mat('gold', srgb('c9a24e'), 0.3, metal=0.9)
BRASS = mat('brass', srgb('b8893a'), 0.28, metal=1.0)
MARBLE = mat('marble', srgb('ece4d4'), 0.25, coat=0.5)
MARBLE_DARK = mat('marble_dark', srgb('4a4644'), 0.25, coat=0.5)
TERRACOTTA = mat('terracotta', srgb('b4664a'), 0.4)
CARVED = mat('carved', srgb('4b3022'), 0.45, coat=0.3)
LANTERN_GLASS = mat('lantern_glass', srgb('f7d9a0'), 0.1, emit=srgb('ffcf7a'), emit_strength=6.0)
ZELLIGE = zellige_mat('zellige', [srgb('1f4fa0'), srgb('2aa7a6'), srgb('f1ead8'), srgb('173a7a'), srgb('3cc0b8')], 7.0)
ZELLIGE_T = zellige_mat('zellige_t', [srgb('2aa7a6'), srgb('7fd3cf'), srgb('1d8c8a'), srgb('e9f3ef')], 9.0)
FRIEZE = tex_mat('frieze', 'frieze.png', 0.4)
BASMALA = tex_mat('basmala', 'basmala.png', 0.8)
IAMALU = tex_mat('iamalu', 'iamalu.png', 0.8)

mz = next((o for o in zb if o['name'] == 'musalla'), None)
if mz:
    mx0, my0 = mz['x'] / 16, mz['y'] / 16
    mx1, my1 = mx0 + mz['width'] / 16, my0 + mz['height'] / 16
    imam = spawn['musalla-imam']; minbar = spawn['musalla-minbar']
    men = [spawn[k] for k in spawn if k.startswith('musalla-men-')]
    row_xs = sorted({int(p[0]) for p in men} | {int(spawn[k][0]) for k in spawn if k.startswith('musalla-women-')})
    # carpet, with a cream band in front of each row (where the forehead meets it in sujud) and a border
    cy1 = my1 - 2.4                              # the carpet ends before the wudu corner's marble floor
    floor_rect(mx0, my0, mx1, cy1, CARPET_GREEN, 0.003)
    floor_rect(mx0, cy1, mx1, my1, MARBLE, 0.003)
    for rx in row_xs:
        box('band', rx + 0.72, my0 + 0.7, rx + 0.98, cy1 - 0.6, 0.003, 0.013, BAND, bevel=0)
        for e in (0.74, 0.94):
            box('bandgold', rx + e, my0 + 0.7, rx + e + 0.025, cy1 - 0.6, 0.013, 0.016, GOLD, bevel=0)
    for (x0, y0, x1, y1) in ((mx0 + 0.15, my0 + 0.45, mx1 - 0.15, my0 + 0.55), (mx0 + 0.15, cy1 - 0.3, mx1 - 0.15, cy1 - 0.2),
                             (mx0 + 0.15, my0 + 0.45, mx0 + 0.25, cy1 - 0.2), (mx1 - 0.25, my0 + 0.45, mx1 - 0.15, cy1 - 0.2)):
        box('border', x0, y0, x1, y1, 0.003, 0.014, BAND, bevel=0)

    # the north wall's face: tiled dado and the frieze «إن الصلاة كانت على المؤمنين كتابا موقوتا»
    fy = my0 + 0.01
    box('dado', mx0, my0 - 0.02, mx1, fy + 0.04, 0, 1.05, ZELLIGE, bevel=0)
    box('dadocap', mx0, my0 - 0.02, mx1, fy + 0.07, 1.05, 1.13, MARBLE, bevel=0)
    fw = (mx1 - mx0) - 0.7
    fh = fw / (2048 / 220 * S)
    fz0 = min(WALL_H - 0.25 - fh, 2.1)
    box('friezeframe', mx0 + 0.25, my0 - 0.02, mx1 - 0.25, fy + 0.05, fz0 - 0.12, fz0 + fh + 0.12, GOLD, bevel=0.01)
    panel('frieze', mx0 + 0.35, mx1 - 0.35, fy + 0.06, fz0, fz0 + fh, FRIEZE)

    # the Quran shelf on the north wall (its collision tiles: y = my0, x 36..39)
    qx0, qx1 = mx0 + 2.05, mx0 + 5.95
    box('quranshelf', qx0, my0, qx1, my0 + 0.72, 0, 1.45, WALNUT, bevel=0.02)
    QURAN = [mat('q_green', srgb('1f5a3a'), 0.6), mat('q_maroon', srgb('6e1f24'), 0.6), mat('q_navy', srgb('1d2d55'), 0.6)]
    for shelf, z in enumerate((0.15, 0.78)):
        bx, i = qx0 + 0.1, shelf
        while bx < qx1 - 0.22:
            bw = 0.13 + (i % 3) * 0.02
            box('quran', bx, my0 + 0.7, bx + bw, my0 + 0.73, z, z + 0.52, QURAN[i % 3], bevel=0)
            box('qgold', bx, my0 + 0.73, bx + bw, my0 + 0.735, z + 0.36, z + 0.42, GOLD, bevel=0)
            bx += bw + 0.015; i += 1

    # the mihrab, standing out of the east wall at the imam's row
    ex = mx1                                   # the east wall's face
    cy = imam[1] + 0.5
    box('mihrabbase', ex - 0.42, cy - 1.35, ex, cy + 1.35, 0, 2.6, MARBLE, bevel=0.03)
    for i in range(7):                          # ablaq: dark and cream courses up the frame
        if i % 2:
            box('ablaq', ex - 0.43, cy - 1.36, ex - 0.4, cy + 1.36, 0.25 + i * 0.32, 0.25 + i * 0.32 + 0.3, MARBLE_DARK, bevel=0)
    box('niche', ex - 0.44, cy - 0.7, ex - 0.4, cy + 0.7, 0.05, 2.1, ZELLIGE, bevel=0)
    for dy in (-1.2, 1.2):
        cyl('mcol', ex - 0.5, cy + dy, 0.11, 0, 2.6, MARBLE, 16)
        cyl('mcolcap', ex - 0.5, cy + dy, 0.16, 2.55, 2.7, GOLD, 16)
    hood = ball('mihrabhood', ex, cy, 2.45, 1.5, ZELLIGE, (0.75, 1.0, 0.9))
    cyl('hoodrim', ex - 0.05, cy, 1.56, 2.38, 2.5, GOLD, 40).scale = (0.8, K, 1)
    disk = cyl('mihrabstep', ex - 0.6, cy, 0.95, 0.003, 0.035, TERRACOTTA, 40)
    disk.scale = (0.7, K, 1)

    # the minbar, right of the mihrab as the rows face it; the imam gives the khutbah at its door
    by0, by1 = minbar[1] + 0.12, minbar[1] + 1.12
    bx0 = minbar[0] + 0.95
    steps = 5
    run = (ex - 0.55 - bx0) / steps
    for i in range(steps):
        box('mstep', bx0 + i * run, by0, ex - 0.02, by1, 0, 0.42 * (i + 1), CARVED, bevel=0.01)
    for (ya, yb) in ((by1, by1 + 0.06), (by0 - 0.06, by0)):  # carved side panels following the steps
        for i in range(steps):
            box('mpanel', bx0 + i * run, ya, bx0 + (i + 1) * run, yb, 0, 0.42 * (i + 1) + 0.75, ZELLIGE if i % 2 else CARVED, bevel=0)
        box('mpanel', ex - 0.55, ya, ex - 0.02, yb, 0, 0.42 * steps + 0.75, CARVED, bevel=0)
    for yy in (by0 - 0.04, by1 - 0.04):         # the door at the foot of the stairs
        box('mdoorpost', bx0 - 0.08, yy, bx0 + 0.04, yy + 0.1, 0, 2.6, CARVED, bevel=0.01)
    box('mlintel', bx0 - 0.1, by0 - 0.06, bx0 + 0.06, by1 + 0.06, 2.5, 2.8, CARVED, bevel=0.02)
    ball('mdoorcrown', bx0 - 0.02, (by0 + by1) / 2, 2.95, 0.2, BRASS)
    kx0 = ex - 0.55                              # the kiosk at the top, with its dome
    for (px, py) in ((kx0, by0), (kx0, by1 - 0.08), (ex - 0.1, by0), (ex - 0.1, by1 - 0.08)):
        box('kpost', px, py, px + 0.08, py + 0.08, 0.42 * steps, 0.42 * steps + 1.3, CARVED, bevel=0)
    box('kroof', kx0 - 0.05, by0 - 0.05, ex, by1 + 0.05, 0.42 * steps + 1.3, 0.42 * steps + 1.42, CARVED, bevel=0.02)
    ball('kdome', ex - 0.27, (by0 + by1) / 2, 0.42 * steps + 1.6, 0.32, BRASS, (1, 1, 1.2))

    # shoe rack by the door, the bench and the wudu basin with three brass taps
    door = spawn['musalla-door']
    box('shoerack', mx0 + 0.05, door[1] - 2.95, mx0 + 0.75, door[1] - 1.05, 0, 1.1, WALNUT, bevel=0.02)
    for i in range(6):
        sz = 0.12 + (i % 2) * 0.45
        box('shoe', mx0 + 0.15, door[1] - 2.85 + (i // 2) * 0.6, mx0 + 0.6, door[1] - 2.6 + (i // 2) * 0.6, sz, sz + 0.12, BLACKMETAL if i % 3 else FABRIC2, bevel=0.03)
    wudu = sorted(spawn[k] for k in spawn if k.startswith('wudu-'))
    wy = wudu[0][1] + 1 if wudu else my1 - 1
    box('bench', mx0 + 0.08, wy - 2.9, mx0 + 0.8, wy - 1.1, 0, 0.55, MARBLE, bevel=0.04)
    box('basin', mx0 + 1.05, wy + 0.12, mx1 - 0.05, wy + 0.97, 0, 0.82, ZELLIGE_T, bevel=0.02)
    box('basinrim', mx0 + 1.0, wy + 0.08, mx1, wy + 0.99, 0.82, 0.92, MARBLE, bevel=0.02)
    box('water', mx0 + 1.2, wy + 0.25, mx1 - 0.2, wy + 0.8, 0.86, 0.93, mat('water', srgb('7fbfc4'), 0.05, transmission=0.6), bevel=0)
    for (tx, ty) in wudu:
        cyl('tappost', tx + 0.5, wy + 0.9, 0.05, 0.92, 1.55, BRASS, 12)
        box('tapspout', tx + 0.45, wy + 0.55, tx + 0.55, wy + 0.92, 1.45, 1.53, BRASS, bevel=0.01)
        ball('tapknob', tx + 0.5, wy + 0.9, 1.62, 0.07, BRASS)

    # two brass lanterns between the rows, and plants in the corners
    for (lx, ly) in ((mx0 + 4.5, my0 + 2.5), (mx0 + 4.5, my1 - 3.5)):
        cyl('lchain', lx, ly, 0.015, 4.4, 9.0, BRASS, 6)
        cyl('lcap', lx, ly, 0.22, 4.3, 4.42, BRASS, 8)
        cyl('lglass', lx, ly, 0.2, 3.6, 4.3, LANTERN_GLASS, 8)
        cyl('lbase', lx, ly, 0.24, 3.48, 3.6, BRASS, 8)
        ball('ltip', lx, ly, 3.4, 0.08, BRASS)
        pl = bpy.data.lights.new('lanternlight', 'POINT'); pl.energy = 180; pl.color = (1.0, 0.78, 0.5); pl.shadow_soft_size = 0.4
        po = bpy.data.objects.new('lanternlight', pl); col.objects.link(po); po.location = to_world(lx, ly, 3.95)
    plant(mx0, my0 + 1, True)
    plant(mx1 - 1, my0 + 1, True)
    plant(mx1 - 1, my1 - 4, True)

# ── the office's warmer look (2026-12-10, after design/prayer-refs/04) ──────
# Skirting boards along the wall faces the camera sees, two framed calligraphy pieces, rugs in the
# corridors, warm downlights washing the wall faces, and warm pools of light on the floor.
for x in range(W):
    for y in range(H - 1):
        if isw[y][x] and not isw[y + 1][x] and y >= 2:
            box('skirting', x, y + 1, x + 1, y + 1.06, 0, 0.32, WALNUT, bevel=0)

def calligraphy(x0, x1, wall_y, ztop, picture, aspect):
    w = x1 - x0
    h = w / (aspect * S)
    framed('calligraphy', x0, x1, wall_y + 0.01, ztop - h, ztop, picture, GOLD)

calligraphy(4.4, 6.8, 3, 3.45, BASMALA, 1400 / 480)          # Eng. Sayed's office
calligraphy(8.35, 10.65, 11, 3.75, IAMALU, 1400 / 480)       # the main hall, between the boardroom doors

def rug(x0, y0, x1, y1, base, edge):
    box('rug', x0, y0, x1, y1, 0.002, 0.02, base, bevel=0)
    box('rugin', x0 + 0.12, y0 + 0.1, x1 - 0.12, y1 - 0.1, 0.02, 0.024, edge, bevel=0)
    box('rugcore', x0 + 0.3, y0 + 0.22, x1 - 0.3, y1 - 0.22, 0.024, 0.028, base, bevel=0)

RUG_RED = mat('rugred', srgb('8e3b2f'), 0.95)
RUG_NAVY = mat('rugnavy', srgb('2b3a55'), 0.95)
RUG_CREAM = mat('rugcream', srgb('d9c7a2'), 0.95)
rug(3.2, 15.12, 8.8, 15.92, RUG_RED, RUG_CREAM)
rug(14.2, 15.12, 19.8, 15.92, RUG_NAVY, RUG_CREAM)
rug(8.2, 20.12, 13.8, 20.92, RUG_RED, RUG_NAVY)
rug(19.25, 4.2, 23.75, 6.8, RUG_CREAM, RUG_RED)               # the war room
rug(1.6, 5.3, 6.4, 7.6, RUG_RED, RUG_NAVY)                    # Eng. Sayed's office

def downlight(x, wall_y, energy=110):
    box('sconce', x - 0.12, wall_y, x + 0.12, wall_y + 0.12, WALL_H - 0.55, WALL_H - 0.4, BRASS, bevel=0.01)
    sl = bpy.data.lights.new('downlight', 'SPOT'); sl.energy = energy; sl.color = (1.0, 0.8, 0.55)
    sl.spot_size = math.radians(110); sl.spot_blend = 0.7; sl.shadow_soft_size = 0.15
    so_ = bpy.data.objects.new('downlight', sl); col.objects.link(so_)
    so_.location = to_world(x, wall_y + 0.25, WALL_H - 0.6)

for x in (2.5, 7.0, 12.0, 16.5):
    downlight(x, 11)
for x in (1.5, 6.5, 9.5, 17.5, 20.5, 24.0, 27.0, 31.5):
    downlight(x, 3)
for x in (26.5, 29.5, 32.5):
    downlight(x, 11)

def pool(x, y, energy=2200):
    pl = bpy.data.lights.new('ceiling', 'POINT'); pl.energy = energy; pl.color = (1.0, 0.86, 0.68); pl.shadow_soft_size = 1.2
    po = bpy.data.objects.new('ceiling', pl); col.objects.link(po); po.location = to_world(x, y, 7.5)

for x in (5, 12, 19):
    pool(x, 15.5); pool(x, 20.5)
for (x, y) in ((4, 5), (13.5, 5.5), (22, 5.5), (29.5, 5.5), (28.5, 15), (28.5, 22)):
    pool(x, y)
if mz:
    for y in (my0 + 6, my0 + 14):
        pool(mx0 + 4, y, 1400)

# ── light, camera, render ───────────────────────────────────────────────────
world = bpy.data.worlds.new('world'); scene.world = world
world.use_nodes = True
bg = world.node_tree.nodes['Background']
bg.inputs['Color'].default_value = (*srgb('e8eef5'), 1)
bg.inputs['Strength'].default_value = 0.9

sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = 3.2; sun.angle = math.radians(12)
so = bpy.data.objects.new('sun', sun); col.objects.link(so)
so.rotation_euler = (math.radians(38), math.radians(-18), math.radians(-25))

cam = bpy.data.cameras.new('cam'); cam.type = 'ORTHO'; cam.ortho_scale = W
co = bpy.data.objects.new('cam', cam); col.objects.link(co)
scene.camera = co
d = (0, math.sin(TILT), -math.cos(TILT))
P = to_world(W / 2, H / 2, 0)
co.location = (P[0] - d[0] * 80, P[1] - d[1] * 80, P[2] - d[2] * 80)
co.rotation_euler = (TILT, 0, 0)
cam.clip_end = 400

r = scene.render
r.engine = 'CYCLES'
r.resolution_x = W * PX_PER_TILE // 1
r.resolution_y = H * PX_PER_TILE // 1
r.resolution_percentage = 100
r.image_settings.file_format = 'PNG'
r.image_settings.color_mode = 'RGB'
r.image_settings.compression = 90
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
scene.view_settings.view_transform = 'AgX'
try: scene.view_settings.look = 'AgX - Medium High Contrast'
except Exception: pass
scene.view_settings.exposure = 0.15

try:
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for kind in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI'):
        try:
            prefs.compute_device_type = kind
            prefs.get_devices()
            if any(dv.type == kind for dv in prefs.devices):
                for dv in prefs.devices: dv.use = dv.type == kind
                scene.cycles.device = 'GPU'
                print('cycles device', kind)
                break
        except Exception:
            continue
except Exception as e:
    print('gpu setup failed', e)

os.makedirs(OUT_DIR, exist_ok=True)
r.filepath = os.path.join(OUT_DIR, 'backdrop.png')
bpy.ops.render.render(write_still=True)
json.dump({'pxPerMapPx': PX_PER_TILE / 16, 'width': W * 16, 'height': H * 16, 'tilt': 30, 'screens': screens},
          open(os.path.join(OUT_DIR, 'backdrop.json'), 'w'), indent=1)
print('wrote', r.filepath, len(screens), 'screens')
