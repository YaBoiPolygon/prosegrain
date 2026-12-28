"""A piece of wooden display type: a mirrored Besley "P" in relief, inked vermilion, end-grain body.

  blender -b --python tools/blender/type_block.py -- Besley.ttf out_dir [samples]

Then compress it: npx gltfpack -i type-block.glb -o type-block.glb -cc -kn -km

Writes out_dir/type-block.glb with all light baked into one texture (the site draws it unlit).
Blender X right, Y away from the viewer, Z up. The sun direction matches SUN in apps/studio/src/pool/poolScene.ts.
"""
import bpy, math, os, sys
from mathutils import Vector

font, out = sys.argv[sys.argv.index("--") + 1:][:2]
extra = sys.argv[sys.argv.index("--") + 3:]
samples = int(extra[0]) if extra else 96
W, D, H, RELIEF = 1.36, 1.7, 1.0, 0.13
SUN = Vector((-0.50, 0.42, 0.76)).normalized()

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.engine = "CYCLES"
sc.cycles.device = "CPU"
sc.cycles.samples = samples
sc.cycles.use_denoising = True
sc.view_settings.view_transform = "Standard"


def activate(o):
    bpy.ops.object.select_all(action="DESELECT")
    o.select_set(True)
    bpy.context.view_layer.objects.active = o


def material(name, build):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    p = n["Principled BSDF"]
    build(n, l, p)
    return m


def wood(n, l, p, dark, light, end):
    """Growth rings around an axis well outside the block, plus fine fibre."""
    co = n.new("ShaderNodeTexCoord")
    mp = n.new("ShaderNodeMapping")
    mp.inputs["Location"].default_value = (1.9, 1.2, 0)
    wv = n.new("ShaderNodeTexWave")
    wv.wave_type = "RINGS"
    wv.rings_direction = "Z"
    wv.inputs["Scale"].default_value = 3.1
    wv.inputs["Distortion"].default_value = 2.2
    wv.inputs["Detail"].default_value = 3
    ns = n.new("ShaderNodeTexNoise")
    ns.inputs["Scale"].default_value = 9
    ns.inputs["Detail"].default_value = 6
    sm = n.new("ShaderNodeMapping")
    sm.inputs["Scale"].default_value = (5, 5, 0.35) if not end else (4, 4, 4)
    mx = n.new("ShaderNodeMath")
    mx.operation = "MULTIPLY_ADD"
    mx.inputs[1].default_value = 0.55
    add = n.new("ShaderNodeMath")
    add.operation = "MULTIPLY"
    add.inputs[1].default_value = 0.6
    rp = n.new("ShaderNodeValToRGB")
    rp.color_ramp.elements[0].color = (*dark, 1)
    rp.color_ramp.elements[1].color = (*light, 1)
    l.new(co.outputs["Object"], mp.inputs[0]); l.new(mp.outputs[0], wv.inputs["Vector"])
    l.new(co.outputs["Object"], sm.inputs[0]); l.new(sm.outputs[0], ns.inputs["Vector"])
    l.new(ns.outputs[0], add.inputs[0])
    l.new(wv.outputs["Fac"], mx.inputs[0]); l.new(add.outputs[0], mx.inputs[2])
    l.new(mx.outputs[0], rp.inputs[0]); l.new(rp.outputs[0], p.inputs["Base Color"])
    p.inputs["Roughness"].default_value = 0.55


def ink(n, l, p):
    ns = n.new("ShaderNodeTexNoise")
    ns.inputs["Scale"].default_value = 26
    ns.inputs["Detail"].default_value = 8
    rp = n.new("ShaderNodeValToRGB")
    rp.color_ramp.elements[0].position = 0.30
    rp.color_ramp.elements[0].color = (0.30, 0.022, 0.008, 1)
    rp.color_ramp.elements[1].position = 0.46
    rp.color_ramp.elements[1].color = (0.62, 0.050, 0.014, 1)
    l.new(ns.outputs[0], rp.inputs[0]); l.new(rp.outputs[0], p.inputs["Base Color"])
    p.inputs["Roughness"].default_value = 0.32


side = material("side", lambda n, l, p: wood(n, l, p, (0.17, 0.066, 0.022), (0.46, 0.235, 0.095), False))
top = material("top", lambda n, l, p: wood(n, l, p, (0.10, 0.040, 0.016), (0.29, 0.140, 0.058), True))
face = material("face", ink)

bpy.ops.mesh.primitive_cube_add(size=1)
body = bpy.context.object
body.scale = (W, D, H)
body.location = (0, 0, H / 2)
bpy.ops.object.transform_apply(location=True, scale=True)
b = body.modifiers.new("b", "BEVEL")
b.width, b.segments = 0.025, 2
bpy.ops.object.modifier_apply(modifier="b")
body.data.materials.append(side)
body.data.materials.append(top)
for f in body.data.polygons:
    f.material_index = 1 if f.normal.z > 0.9 else 0

cu = bpy.data.curves.new("P", "FONT")
cu.body = "P"
cu.font = bpy.data.fonts.load(os.path.abspath(font))
cu.extrude = RELIEF / 2
cu.bevel_depth = 0.012
cu.bevel_resolution = 0
cu.resolution_u = 5
letter = bpy.data.objects.new("P", cu)
sc.collection.objects.link(letter)
activate(letter)
bpy.ops.object.convert(target="MESH")
letter = bpy.context.object
v = [x.co for x in letter.data.vertices]
lo = Vector(min(c[i] for c in v) for i in range(3))
hi = Vector(max(c[i] for c in v) for i in range(3))
s = min((W - 0.18) / (hi.x - lo.x), (D - 0.24) / (hi.y - lo.y))
for x in letter.data.vertices:  # real type is a mirror image
    x.co = Vector((-(x.co.x - (lo.x + hi.x) / 2) * s, (x.co.y - (lo.y + hi.y) / 2) * s, H + x.co.z + RELIEF / 2 - 0.004))
letter.data.flip_normals()
letter.data.materials.append(face)
letter.data.materials.append(top)
for f in letter.data.polygons:
    f.material_index = 0 if f.normal.z > 0.4 else 1

bpy.ops.object.select_all(action="DESELECT")
body.select_set(True); letter.select_set(True)
bpy.context.view_layer.objects.active = body
bpy.ops.object.join()
block = bpy.context.object
block.name = block.data.name = "TypeBlock"
for f in block.data.polygons:
    f.use_smooth = False
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=0.012)
bpy.ops.object.mode_set(mode="OBJECT")

# stone under it, for the bounce
bpy.ops.mesh.primitive_plane_add(size=30)
ground = bpy.context.object
ground.data.materials.append(material("stone", lambda n, l, p: setattr(p.inputs["Base Color"], "default_value", (0.62, 0.59, 0.52, 1))))
sun = bpy.data.lights.new("sun", "SUN")
sun.energy, sun.angle, sun.color = 3.6, 0.03, (1.0, 0.95, 0.86)
so = bpy.data.objects.new("sun", sun)
so.rotation_euler = SUN.to_track_quat("Z", "Y").to_euler()
sc.collection.objects.link(so)
w = bpy.data.worlds.new("w")
sc.world = w
w.use_nodes = True
w.node_tree.nodes["Background"].inputs[0].default_value = (0.70, 0.83, 1.0, 1)
w.node_tree.nodes["Background"].inputs[1].default_value = 0.75

img = bpy.data.images.new("bake", 512, 512)
for m in (side, top, face):
    t = m.node_tree.nodes.new("ShaderNodeTexImage")
    t.image = img
    m.node_tree.nodes.active = t
activate(block)
sc.render.bake.margin = 6
bpy.ops.object.bake(type="COMBINED")
sc.render.image_settings.file_format = "WEBP"
sc.render.image_settings.quality = 82
tex = os.path.join(out, "type-block.webp")
img.save_render(tex, scene=sc)

baked = bpy.data.materials.new("baked")
baked.use_nodes = True
n = baked.node_tree.nodes
t = n.new("ShaderNodeTexImage")
t.image = bpy.data.images.load(tex)
baked.node_tree.links.new(t.outputs[0], n["Principled BSDF"].inputs["Base Color"])
block.data.materials.clear()
block.data.materials.append(baked)
for f in block.data.polygons:
    f.material_index = 0
activate(block)
glb = os.path.join(out, "type-block.glb")
bpy.ops.export_scene.gltf(filepath=glb, use_selection=True, export_image_format="WEBP", export_normals=False)
os.remove(tex)

# reopen the delivery and check it
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb)
m = [o for o in bpy.data.objects if o.type == "MESH"]
print("CHECK", len(m), "mesh", sum(len(o.data.loop_triangles) or len(o.data.polygons) for o in m), "tris",
      [round(x, 3) for x in m[0].dimensions], "uv", len(m[0].data.uv_layers), "images", [tuple(i.size) for i in bpy.data.images], os.path.getsize(glb), "bytes")
