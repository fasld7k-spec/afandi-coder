# Builds the big mosque scene for the Mosque overlay (components/MosqueScene.tsx) in Blender and renders it.
#
# Run headless on a machine with a GPU through render.sh, which sets BLENDER_USER_RESOURCES to a scratch folder:
#   bash tools/office-art/render.sh mosque
#
# A Cairo prayer hall in the office's look (palette from design/prayer-refs/02 and 03): red carpet with cream
# row bands, the qibla wall on the right (east) with a marble-and-tile mihrab and a tall wooden minbar, ablaq
# arcades along the sides, brass ring chandeliers, stained-glass windows. The camera is orthographic, tilted
# 30 degrees down like the office and turned 35 degrees toward the qibla wall, so the mihrab faces it while the
# worshippers (painted in profile facing right) still read from the side.
#
# Writes src/renderer/src/assets/office/mosque.png and mosque.json: where the imam, the minbar and every row
# place land in the image (px), and how many image px one metre is (for the sprites' size).

import bpy, json, math, os
from mathutils import Vector
from bpy_extras.object_utils import world_to_camera_view

ROOT = os.environ.get('OFFICE_ROOT') or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT_DIR = os.environ.get('OFFICE_OUT') or os.path.join(ROOT, 'src', 'renderer', 'src', 'assets', 'office')
RES_X, RES_Y = int(os.environ.get('MOSQUE_W', '1920')), int(os.environ.get('MOSQUE_H', '1080'))
SAMPLES = int(os.environ.get('OFFICE_SAMPLES', '96'))

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
col = scene.collection

def srgb(h):
    h = h.lstrip('#')
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple((v / 12.92) if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)

MATS = {}
def mat(name, color, rough=0.5, metal=0.0, emit=None, emit_strength=0.0, coat=0.0, transmission=0.0):
    if name in MATS: return MATS[name]
    mt = bpy.data.materials.new(name); mt.use_nodes = True
    b = mt.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Roughness'].default_value = rough
    b.inputs['Metallic'].default_value = metal
    if coat: b.inputs['Coat Weight'].default_value = coat
    if transmission: b.inputs['Transmission Weight'].default_value = transmission
    if emit:
        b.inputs['Emission Color'].default_value = (*emit, 1)
        b.inputs['Emission Strength'].default_value = emit_strength
    MATS[name] = mt
    return mt

def zellige(name, colors, scale):
    if name in MATS: return MATS[name]
    mt = bpy.data.materials.new(name); mt.use_nodes = True
    nt = mt.node_tree; n = nt.nodes; L = nt.links; b = n['Principled BSDF']
    tc = n.new('ShaderNodeTexCoord')
    vo = n.new('ShaderNodeTexVoronoi'); vo.inputs['Scale'].default_value = scale
    L.new(tc.outputs['Object'], vo.inputs['Vector'])
    ramp = n.new('ShaderNodeValToRGB'); ramp.color_ramp.interpolation = 'CONSTANT'
    els = ramp.color_ramp.elements
    els[0].color = (*colors[0], 1); els[1].position = 1.0; els[1].color = (*colors[-1], 1)
    for i, c in enumerate(colors[1:-1], start=1):
        e = els.new(i / (len(colors) - 1)); e.color = (*c, 1)
    L.new(vo.outputs['Color'], ramp.inputs['Fac'])
    ed = n.new('ShaderNodeTexVoronoi'); ed.feature = 'DISTANCE_TO_EDGE'; ed.inputs['Scale'].default_value = scale
    L.new(tc.outputs['Object'], ed.inputs['Vector'])
    gr = n.new('ShaderNodeMath'); gr.operation = 'GREATER_THAN'; gr.inputs[1].default_value = 0.05
    L.new(ed.outputs['Distance'], gr.inputs[0])
    mix = n.new('ShaderNodeMix'); mix.data_type = 'RGBA'; mix.inputs['A'].default_value = (*srgb('e9e1cf'), 1)
    L.new(gr.outputs['Value'], mix.inputs['Factor']); L.new(ramp.outputs['Color'], mix.inputs['B'])
    L.new(mix.outputs['Result'], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.25; b.inputs['Coat Weight'].default_value = 0.4
    MATS[name] = mt
    return mt

def carpet(name, base, pattern):
    if name in MATS: return MATS[name]
    mt = bpy.data.materials.new(name); mt.use_nodes = True
    nt = mt.node_tree; n = nt.nodes; L = nt.links; b = n['Principled BSDF']
    tc = n.new('ShaderNodeTexCoord')
    wv = n.new('ShaderNodeTexWave'); wv.inputs['Scale'].default_value = 6; wv.inputs['Distortion'].default_value = 6
    L.new(tc.outputs['Object'], wv.inputs['Vector'])
    mix = n.new('ShaderNodeMix'); mix.data_type = 'RGBA'
    mix.inputs['A'].default_value = (*base, 1); mix.inputs['B'].default_value = (*pattern, 1)
    m = n.new('ShaderNodeMath'); m.operation = 'MULTIPLY'; m.inputs[1].default_value = 0.35
    L.new(wv.outputs['Fac'], m.inputs[0]); L.new(m.outputs['Value'], mix.inputs['Factor'])
    L.new(mix.outputs['Result'], b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.95
    MATS[name] = mt
    return mt

def box(name, x0, y0, x1, y1, z0, z1, material, bevel=0.02):
    me = bpy.data.meshes.new(name)
    v = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    me.from_pydata(v, [], f); me.update()
    ob = bpy.data.objects.new(name, me); col.objects.link(ob); ob.data.materials.append(material)
    if bevel:
        md = ob.modifiers.new('bevel', 'BEVEL'); md.width = bevel; md.segments = 2
    return ob

def cyl(name, x, y, r, z0, z1, material, verts=24):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=z1 - z0, location=(x, y, (z0 + z1) / 2))
    ob = bpy.context.active_object; ob.name = name; ob.data.materials.append(material)
    return ob

def ball(name, x, y, z, r, material, scale=(1, 1, 1)):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=(x, y, z), segments=32, ring_count=16)
    ob = bpy.context.active_object; ob.name = name; ob.scale = scale
    bpy.ops.object.shade_smooth(); ob.data.materials.append(material)
    return ob

def torus(name, x, y, z, R, r, material):
    bpy.ops.mesh.primitive_torus_add(major_radius=R, minor_radius=r, location=(x, y, z))
    ob = bpy.context.active_object; ob.name = name; ob.data.materials.append(material)
    return ob

STONE = mat('stone', srgb('e7dcc6'), 0.75)
MARBLE = mat('marble', srgb('efe8da'), 0.25, coat=0.5)
DARK = mat('darkstone', srgb('3f3b39'), 0.4, coat=0.3)
TERRA = mat('terracotta', srgb('b4664a'), 0.4)
WOOD = mat('wood', srgb('4b3022'), 0.45, coat=0.3)
GOLD = mat('gold', srgb('c9a24e'), 0.3, metal=0.9)
BRASS = mat('brass', srgb('b8893a'), 0.28, metal=1.0)
LAMP = mat('lamp', srgb('f7d9a0'), 0.1, emit=srgb('ffcf7a'), emit_strength=7.0)
BAND = mat('band', srgb('e6dab9'), 0.9)
GLASS = [mat(f'glass{i}', srgb(c), 0.1, emit=srgb(c), emit_strength=2.5) for i, c in enumerate(['2a5fb0', 'c43c3c', 'e3b341', '2f9a6a'])]
ZELLIGE = zellige('zellige', [srgb('1f4fa0'), srgb('2aa7a6'), srgb('f1ead8'), srgb('173a7a'), srgb('3cc0b8')], 3.0)
RED_CARPET = carpet('carpet', srgb('8e2f2a'), srgb('b5503d'))

# ── the hall: X west→east (the qibla wall at X = 18), Y south→north, Z up; one unit is a metre ─────────
HX, HY, WALL = 18.0, 12.0, 7.0
box('floor', -1, -1, HX, HY, -0.1, 0, STONE, bevel=0)
box('carpet', 0.4, 1.3, HX - 1.2, HY - 1.3, 0, 0.03, RED_CARPET, bevel=0)
ROW_XS = [HX - 3.2 - 1.45 * k for k in range(6)]     # the rows, parallel to the qibla wall
for rx in ROW_XS:
    box('band', rx + 0.65, 1.4, rx + 0.85, HY - 1.4, 0.03, 0.04, BAND, bevel=0)
box('northwall', -1, HY, HX + 1, HY + 0.6, 0, WALL, STONE, bevel=0)
box('eastwall', HX, -1, HX + 0.6, HY + 0.6, 0, WALL, STONE, bevel=0)
for z in (1.0, 2.6, 4.2):                              # ablaq courses on the visible walls
    box('ablaqN', -1, HY - 0.02, HX, HY, z, z + 0.35, DARK, bevel=0)
    box('ablaqE', HX - 0.02, -1, HX, HY, z, z + 0.35, DARK, bevel=0)
box('dadoE', HX - 0.03, 0, HX, HY, 0, 0.9, ZELLIGE, bevel=0)
box('dadoN', 0, HY - 0.03, HX, HY, 0, 0.9, ZELLIGE, bevel=0)

# stained-glass windows high on the north wall
for i, wx in enumerate((2.0, 6.0, 10.0, 14.0)):
    box('win', wx, HY - 0.05, wx + 1.2, HY - 0.01, 4.8, 6.4, GLASS[i % 4], bevel=0)
    ball('winarch', wx + 0.6, HY - 0.03, 6.4, 0.6, GLASS[(i + 1) % 4], (1, 0.05, 0.9))
    box('winframe', wx - 0.08, HY - 0.07, wx + 1.28, HY - 0.04, 4.72, 4.8, GOLD, bevel=0)

# stained glass high on the qibla wall too, either side of the mihrab
for i, wy in enumerate((0.8, HY - 2.0)):
    box('winE', HX - 0.05, wy, HX - 0.01, wy + 1.2, 4.8, 6.4, GLASS[(i + 2) % 4], bevel=0)
    ball('winEarch', HX - 0.03, wy + 0.6, 6.4, 0.6, GLASS[(i + 3) % 4], (0.05, 1, 0.9))

# the mihrab in the qibla wall, at the hall's middle
MY = HY / 2
box('mihrabframe', HX - 0.25, MY - 1.6, HX, MY + 1.6, 0, 4.6, MARBLE, bevel=0.03)
for i in range(8):
    if i % 2: box('mihrabablaq', HX - 0.27, MY - 1.62, HX - 0.24, MY + 1.62, 0.3 + i * 0.5, 0.3 + i * 0.5 + 0.45, DARK, bevel=0)
box('niche', HX - 0.3, MY - 0.9, HX - 0.26, MY + 0.9, 0.05, 3.2, ZELLIGE, bevel=0)
ball('nichehood', HX - 0.28, MY, 3.2, 0.9, ZELLIGE, (0.25, 1, 1))
box('calligraphyband', HX - 0.3, MY - 1.6, HX - 0.27, MY + 1.6, 4.0, 4.5, GOLD, bevel=0)
for dy in (-1.2, 1.2):
    cyl('mcol', HX - 0.45, MY + dy, 0.13, 0, 3.4, MARBLE, 16)
    cyl('mcap', HX - 0.45, MY + dy, 0.18, 3.35, 3.5, GOLD, 16)
cyl('mihrabstep', HX - 0.9, MY, 1.0, 0.03, 0.08, TERRA, 40).scale = (0.6, 1, 1)

# the minbar, south of the mihrab (right of it as the rows face it), stairs rising toward the wall
MBY0, MBY1 = MY - 3.4, MY - 2.5
steps = 9
for i in range(steps):
    box('mstep', HX - 4.2 + i * 0.42, MBY0, HX - 0.3, MBY1, 0, 0.32 * (i + 1), WOOD, bevel=0.01)
for (ya, yb) in ((MBY0 - 0.06, MBY0), (MBY1, MBY1 + 0.06)):
    for i in range(steps):
        box('mpanel', HX - 4.2 + i * 0.42, ya, HX - 4.2 + (i + 1) * 0.42, yb, 0, 0.32 * (i + 1) + 0.9, ZELLIGE if i % 3 == 1 else WOOD, bevel=0)
for (px, py) in ((HX - 0.95, MBY0), (HX - 0.95, MBY1 - 0.1), (HX - 0.35, MBY0), (HX - 0.35, MBY1 - 0.1)):
    box('kpost', px, py, px + 0.1, py + 0.1, 0.32 * steps, 0.32 * steps + 1.6, WOOD, bevel=0)
box('kroof', HX - 1.0, MBY0 - 0.05, HX - 0.25, MBY1 + 0.05, 0.32 * steps + 1.6, 0.32 * steps + 1.75, WOOD, bevel=0.02)
ball('kdome', HX - 0.62, (MBY0 + MBY1) / 2, 0.32 * steps + 2.05, 0.4, BRASS, (1, 1, 1.25))
box('mdoor', HX - 4.35, MBY0 - 0.08, HX - 4.2, MBY1 + 0.08, 0, 2.9, WOOD, bevel=0.01)
ball('mdoorcrown', HX - 4.28, (MBY0 + MBY1) / 2, 3.1, 0.22, BRASS)

# arcades along the north and south sides: marble columns and ablaq arches
for ay in (HY - 1.6,):                                # the far (north) side only: a near arcade would hide the rows
    for i, cx in enumerate([1.0 + 3.2 * k for k in range(6)]):
        cyl('col', cx, ay, 0.22, 0, 4.2, MARBLE, 20)
        cyl('colcap', cx, ay, 0.3, 4.15, 4.4, GOLD, 20)
        cyl('colbase', cx, ay, 0.3, 0, 0.2, MARBLE, 20)
        if i < 5:
            for j in range(17):
                a = math.pi * (j + 0.5) / 17
                ax = cx + 1.6 - math.cos(a) * 1.6
                az = 4.4 + math.sin(a) * 1.25
                box('voussoir', ax - 0.12, ay - 0.22, ax + 0.12, ay + 0.22, az - 0.14, az + 0.14, DARK if (j // 2) % 2 else MARBLE, bevel=0.01)

# brass ring chandeliers over the rows
for (lx, ly) in ((7.0, 4.0), (7.0, 8.0), (12.5, 6.0)):
    cyl('chain', lx, ly, 0.02, 3.6, 12, BRASS, 6)
    torus('ring', lx, ly, 3.5, 1.0, 0.05, BRASS)
    for k in range(10):
        a = math.tau * k / 10
        ball('lamp', lx + math.cos(a) * 1.0, ly + math.sin(a) * 1.0, 3.35, 0.12, LAMP)
    pl = bpy.data.lights.new('chandelier', 'POINT'); pl.energy = 900; pl.color = (1.0, 0.8, 0.55); pl.shadow_soft_size = 1.0
    po = bpy.data.objects.new('chandelier', pl); col.objects.link(po); po.location = (lx, ly, 3.2)

# light: warm sky through the windows, a low sun
world = bpy.data.worlds.new('world'); scene.world = world
world.use_nodes = True
bg = world.node_tree.nodes['Background']; bg.inputs['Color'].default_value = (*srgb('efe6d6'), 1); bg.inputs['Strength'].default_value = 0.7
sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = 2.6; sun.angle = math.radians(8); sun.color = (1.0, 0.9, 0.78)
so = bpy.data.objects.new('sun', sun); col.objects.link(so); so.rotation_euler = (math.radians(50), 0, math.radians(200))

# ── camera: orthographic, 30° down, turned 35° toward the qibla wall ─────────────────────────────────
cam = bpy.data.cameras.new('cam'); cam.type = 'ORTHO'; cam.ortho_scale = 22.5
co = bpy.data.objects.new('cam', cam); col.objects.link(co); scene.camera = co
TILT, YAW = math.radians(30), math.radians(-58)
co.rotation_euler = (math.radians(90) - TILT, 0, YAW)
target = Vector((HX / 2 + 1.2, HY / 2 - 0.2, 2.4))
d = co.rotation_euler.to_matrix() @ Vector((0, 0, -1))
co.location = target - d * 60
cam.clip_end = 300

r = scene.render
r.engine = 'CYCLES'; r.resolution_x = RES_X; r.resolution_y = RES_Y; r.resolution_percentage = 100
r.image_settings.file_format = 'PNG'; r.image_settings.color_mode = 'RGB'; r.image_settings.compression = 90
scene.cycles.samples = SAMPLES; scene.cycles.use_denoising = True
scene.view_settings.view_transform = 'AgX'
try: scene.view_settings.look = 'AgX - Medium High Contrast'
except Exception: pass
try:
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for kind in ('OPTIX', 'CUDA'):
        try:
            prefs.compute_device_type = kind; prefs.get_devices()
            if any(dv.type == kind for dv in prefs.devices):
                for dv in prefs.devices: dv.use = dv.type == kind
                scene.cycles.device = 'GPU'; print('cycles device', kind); break
        except Exception:
            continue
except Exception as e:
    print('gpu setup failed', e)

# ── where people stand, in image px ─────────────────────────────────────────────────────────────────
bpy.context.view_layer.update()
def px(x, y, z=0.0):
    v = world_to_camera_view(scene, co, Vector((x, y, z)))
    return [round(v.x * RES_X, 1), round((1 - v.y) * RES_Y, 1)]

ys = [MY + dy for dy in (0, -0.85, 0.85, -1.7, 1.7, -2.55, 2.55, -3.4, 3.4)]
men = [px(rx, y) for rx in ROW_XS[:4] for y in ys if not (rx > HX - 4.6 and y < MY - 2.0)]   # keep clear of the minbar
women = [px(rx, y) for rx in ROW_XS[4:] for y in ys]
a, b = px(0, 0), px(0, 0, 1.0)
meta = {'w': RES_X, 'h': RES_Y, 'imam': px(HX - 1.3, MY), 'minbar': px(HX - 4.7, (MBY0 + MBY1) / 2),
        'men': men, 'women': women, 'pxPerMetre': round(math.hypot(a[0] - b[0], a[1] - b[1]), 2)}

os.makedirs(OUT_DIR, exist_ok=True)
r.filepath = os.path.join(OUT_DIR, 'mosque.png')
bpy.ops.render.render(write_still=True)
json.dump(meta, open(os.path.join(OUT_DIR, 'mosque.json'), 'w'), indent=1)
print('wrote', r.filepath, len(men), 'men', len(women), 'women places')
