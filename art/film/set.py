"""The film set: plinth, plates, mug, tumbler, sand and light, for headless Blender 5.3.

The plates are the stage agent's own bodies. Their geometry and OSL materials are read from
art/blender/build_bodies.py (never edited) and baked here at film resolution, because the
1024 px maps shipped in public/models are too soft for a close-up.
"""
import hashlib
import math
import os
import shutil

import bpy
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CACHE = os.environ.get("TAPBEATS_FILM_CACHE") or os.path.expanduser("~/.cache/tapbeats-film")
SOURCE = os.path.join(ROOT, "art", "blender", "build_bodies.py")
BAKE = 3072


def srgb(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)


def source():
    """The bodies as they were when this film's bakes were made; delete the copy to take newer ones."""
    kept = os.path.join(CACHE, "build_bodies.snapshot.py")
    if not os.path.exists(kept):
        shutil.copy(SOURCE, kept)
    return kept


def bodies_module():
    text = open(source()).read()
    text = text[:text.rindex("\nmain()")].replace("1024", str(BAKE)).replace("512", str(BAKE // 2))
    mod = {"__file__": SOURCE, "__name__": "bodies"}
    exec(compile(text, SOURCE, "exec"), mod)
    return mod


def ensure_bakes(names):
    tag = hashlib.sha1(open(source(), "rb").read() + str(BAKE).encode()).hexdigest()[:10]
    folder = os.path.join(CACHE, "bakes-" + tag)
    os.makedirs(folder, exist_ok=True)
    for name in names:
        if name == "glass" or os.path.exists(f"{folder}/{name}_normal.png"):
            continue
        mod = bodies_module()
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.context.scene.render.threads_mode = "FIXED"
        bpy.context.scene.render.threads = 8
        outline, profile, bump = mod["bodies"]()[name]
        mod["bake"](mod["build_mesh"](name, outline, profile), name, bump, folder)
    return folder


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def principled(name, colour=(0.8, 0.8, 0.8), rough=0.5, metal=0.0, **more):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    b = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    b.inputs["Base Color"].default_value = (*colour, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    for key, value in more.items():
        b.inputs[key.replace("_", " ")].default_value = value
    return mat, b


def plate(name, folder, at=(0, 0, 0), scale=1.0, turn=0.0):
    mod = bodies_module()
    outline, profile, _ = mod["bodies"]()[name]
    obj = mod["build_mesh"](name, outline, profile)
    obj.location, obj.scale, obj.rotation_euler = at, (scale,) * 3, (0, 0, turn)
    if name == "glass":
        mat, _ = principled("glass", (0.78, 0.93, 0.89), 0.035, IOR=1.5, Transmission_Weight=1.0)
    else:
        mat, b = principled(name, metal=1.0 if name == "metal" else 0.0)
        t = mat.node_tree
        for kind, space in (("colour", "sRGB"), ("rough", "Non-Color"), ("normal", "Non-Color")):
            n = t.nodes.new("ShaderNodeTexImage")
            n.image = bpy.data.images.load(f"{folder}/{name}_{kind}.png", check_existing=True)
            n.image.colorspace_settings.name = space
            if kind == "normal":
                m = t.nodes.new("ShaderNodeNormalMap")
                t.links.new(n.outputs[0], m.inputs["Color"])
                t.links.new(m.outputs[0], b.inputs["Normal"])
            else:
                t.links.new(n.outputs[0], b.inputs["Base Color" if kind == "colour" else "Roughness"])
                if name == "wood" and kind == "colour":
                    # Oiled rather than varnished, so pale sand stands out on it under studio light
                    deep = t.nodes.new("ShaderNodeGamma")
                    deep.inputs["Gamma"].default_value = 1.28
                    t.links.new(n.outputs[0], deep.inputs["Color"])
                    calm = t.nodes.new("ShaderNodeHueSaturation")
                    calm.inputs["Saturation"].default_value = 0.78
                    t.links.new(deep.outputs[0], calm.inputs["Color"])
                    t.links.new(calm.outputs[0], b.inputs["Base Color"])
                    b.inputs["Specular IOR Level"].default_value = 0.0
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    return obj


def lathe(name, profile, material, segments=128):
    verts, faces = [], []
    for r, z in profile:
        for k in range(segments):
            a = 2 * math.pi * k / segments
            verts.append((r * math.cos(a), r * math.sin(a), z))
    for i in range(len(profile) - 1):
        for k in range(segments):
            n = (k + 1) % segments
            faces.append((i * segments + k, i * segments + n, (i + 1) * segments + n, (i + 1) * segments + k))
    faces.append(tuple(range(segments))[::-1])
    faces.append(tuple((len(profile) - 1) * segments + k for k in range(segments)))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.validate()
    for p in mesh.polygons:
        p.use_smooth = True
    mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def lamp(name, radius):
    """A low lamp under a disc: a pool of orange light, brightest in the middle. Returns (object, strength)."""
    mat, b = principled("lamp-" + name, (0.02, 0.018, 0.016), 0.5, Emission_Color=(1, 0.17, 0.035, 1))
    t = mat.node_tree
    pos, dist = t.nodes.new("ShaderNodeTexCoord"), t.nodes.new("ShaderNodeVectorMath")
    dist.operation = "LENGTH"
    fall = t.nodes.new("ShaderNodeMapRange")
    fall.interpolation_type = "SMOOTHERSTEP"
    fall.inputs["From Min"].default_value, fall.inputs["From Max"].default_value = 0, radius
    fall.inputs["To Min"].default_value, fall.inputs["To Max"].default_value = 1, 0
    gain = t.nodes.new("ShaderNodeMath")
    gain.operation = "MULTIPLY"
    gain.inputs[1].default_value = 0
    t.links.new(pos.outputs["Object"], dist.inputs[0])
    t.links.new(dist.outputs["Value"], fall.inputs["Value"])
    t.links.new(fall.outputs[0], gain.inputs[0])
    t.links.new(gain.outputs[0], b.inputs["Emission Strength"])
    return lathe("lamp", [(0, 0), (radius, 0), (radius, 0.012), (0, 0.012)], mat, 64), gain.inputs[1]


def curve_round(points, r, n=6):
    """Round the corners of a lathe profile."""
    out = [points[0]]
    for a, b, c in zip(points, points[1:], points[2:]):
        a, b, c = map(np.array, (a, b, c))
        la, lc = np.linalg.norm(a - b), np.linalg.norm(c - b)
        d = min(r, la * 0.45, lc * 0.45)
        p, q = b + (a - b) / la * d, b + (c - b) / lc * d
        for i in range(n + 1):
            t = i / n
            out.append(tuple((1 - t) ** 2 * p + 2 * t * (1 - t) * b + t * t * q))
    out.append(points[-1])
    return out


def mug(folder, at):
    """A tenmoku mug: iron glaze over a bare clay foot, like the ceramic plate it stands beside."""
    mat, b = principled("mug", rough=0.16, Coat_Weight=0.4, Coat_Roughness=0.06)
    t = mat.node_tree
    pos = t.nodes.new("ShaderNodeTexCoord")
    sep = t.nodes.new("ShaderNodeSeparateXYZ")
    noise = t.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 5
    noise.inputs["Detail"].default_value = 6
    add = t.nodes.new("ShaderNodeMath")
    add.operation = "MULTIPLY_ADD"
    add.inputs[1].default_value = 0.10
    ramp = t.nodes.new("ShaderNodeValToRGB")
    e = ramp.color_ramp.elements
    e[0].position, e[0].color = 0.125, (0.30, 0.18, 0.11, 1)
    e[1].position, e[1].color = 0.14, (0.05, 0.026, 0.015, 1)
    for p, c in ((0.24, (0.012, 0.020, 0.024, 1)), (0.80, (0.016, 0.034, 0.040, 1)),
                 (0.93, (0.07, 0.034, 0.018, 1)), (0.985, (0.26, 0.088, 0.027, 1))):
        n = e.new(p)
        n.color = c
    t.links.new(pos.outputs["Object"], sep.inputs[0])
    t.links.new(pos.outputs["Object"], noise.inputs["Vector"])
    t.links.new(noise.outputs[0], add.inputs[0])
    t.links.new(sep.outputs["Z"], add.inputs[2])
    t.links.new(add.outputs[0], ramp.inputs[0])
    t.links.new(ramp.outputs[0], b.inputs["Base Color"])
    outer = [(0.0, 0.03), (0.23, 0.03), (0.25, 0.0), (0.29, 0.0), (0.31, 0.07), (0.375, 0.13), (0.39, 0.5), (0.375, 0.93)]
    inner = [(0.335, 0.93), (0.35, 0.5), (0.33, 0.14), (0.0, 0.11)]
    body = lathe("mug", curve_round(outer + inner, 0.05), mat)
    body.location = at
    # Handle: an ellipse swept along an ear-shaped curve
    cu = bpy.data.curves.new("handle", "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth, cu.bevel_resolution, cu.resolution_u = 0.042, 6, 24
    sp = cu.splines.new("BEZIER")
    sp.bezier_points.add(2)
    for bp, (co, l, r) in zip(sp.bezier_points, (
            ((0.36, 0, 0.77), (0.30, 0, 0.76), (0.55, 0, 0.86)),
            ((0.655, 0, 0.56), (0.665, 0, 0.72), (0.645, 0, 0.42)),
            ((0.36, 0, 0.27), (0.50, 0, 0.27), (0.30, 0, 0.27)))):
        bp.co, bp.handle_left, bp.handle_right = co, l, r
    cu.materials.append(mat)
    h = bpy.data.objects.new("handle", cu)
    h.scale = (1, 1.5, 1)
    bpy.context.collection.objects.link(h)
    h.parent = body
    return body


def tumbler(at):
    mat, _ = principled("tumbler", (0.93, 0.98, 0.965), 0.0, IOR=1.5, Transmission_Weight=1.0)
    outer = [(0.0, 0.0), (0.27, 0.0), (0.285, 0.03), (0.345, 0.93)]
    inner = [(0.322, 0.93), (0.266, 0.12), (0.0, 0.10)]
    g = lathe("tumbler", curve_round(outer + inner, 0.022), mat)
    g.location = at
    return g


def slab(name, x0, x1, y0, y1, z0, z1, material, bevel=0.02):
    v = [(x, y, z) for x in (x0, x1) for y in (y0, y1) for z in (z0, z1)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(v, [], f)
    mesh.materials.append(material)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    if bevel:
        m = obj.modifiers.new("bevel", "BEVEL")
        m.width, m.segments = bevel, 3
    return obj


def stone():
    """Honed dark limestone for the plinths."""
    mat, b = principled("stone", (0.04, 0.036, 0.032), 0.55)
    t = mat.node_tree
    pos = t.nodes.new("ShaderNodeNewGeometry")
    n1, n2 = t.nodes.new("ShaderNodeTexNoise"), t.nodes.new("ShaderNodeTexNoise")
    n1.inputs["Scale"].default_value, n1.inputs["Detail"].default_value = 2.1, 9
    n2.inputs["Scale"].default_value, n2.inputs["Detail"].default_value = 140, 3
    ramp = t.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[1].position = 0.3, 0.75
    ramp.color_ramp.elements[0].color = (0.022, 0.0195, 0.0172, 1)
    ramp.color_ramp.elements[1].color = (0.060, 0.053, 0.046, 1)
    mix = t.nodes.new("ShaderNodeMath")
    mix.operation = "MULTIPLY_ADD"
    mix.inputs[1].default_value, mix.inputs[2].default_value = 0.35, -0.17
    add = t.nodes.new("ShaderNodeMath")
    bump = t.nodes.new("ShaderNodeBump")
    bump.inputs["Distance"].default_value, bump.inputs["Strength"].default_value = 0.0012, 0.5
    for n in (n1, n2):
        t.links.new(pos.outputs["Position"], n.inputs["Vector"])
    t.links.new(n2.outputs[0], mix.inputs[0])
    t.links.new(n1.outputs[0], add.inputs[0])
    t.links.new(mix.outputs[0], add.inputs[1])
    t.links.new(add.outputs[0], ramp.inputs[0])
    t.links.new(ramp.outputs[0], b.inputs["Base Color"])
    t.links.new(n2.outputs[0], bump.inputs["Height"])
    t.links.new(bump.outputs[0], b.inputs["Normal"])
    return mat


def table_legs(at, top, bottom, spread=0.66):
    """Four turned, slightly splayed legs that make the wooden plate a small table."""
    mat = bpy.data.materials.get("legs") or principled("legs", (0.085, 0.036, 0.017), 0.42)[0]
    made = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            o = lathe("leg", curve_round([(0, bottom), (0.042, bottom), (0.075, top), (0, top)], 0.012), mat, 40)
            m = o.data
            for v in m.vertices:
                k = (top - v.co.z) / (top - bottom)
                v.co.x += sx * (spread + 0.07 * k)
                v.co.y += sy * (spread + 0.07 * k)
            o.location = (at[0], at[1], 0)
            made.append(o)
    return made


def post(at, top, bottom, radius=0.07):
    """The centre post a Chladni plate is held by."""
    mat = bpy.data.materials.get("post") or principled("post", (0.55, 0.36, 0.17), 0.3, 1.0)[0]
    o = lathe("post", curve_round([(0, bottom), (radius * 2.6, bottom), (radius * 2.6, bottom + 0.04),
                                   (radius, bottom + 0.06), (radius, top), (0, top)], 0.02), mat, 48)
    o.location = (at[0], at[1], 0)
    return o


def sand(name, count, radius, colour="#e4d6bd", parent=None, seed=0):
    pc = bpy.data.pointclouds.new(name)
    pc.resize(count)
    rng = np.random.default_rng(seed)
    r = pc.attributes.get("radius") or pc.attributes.new("radius", "FLOAT", "POINT")
    r.data.foreach_set("value", (radius * rng.uniform(0.72, 1.25, count)).astype(np.float32))
    a = pc.attributes.new("shade", "FLOAT", "POINT")
    a.data.foreach_set("value", rng.random(count).astype(np.float32))
    mat, b = principled(name, srgb(colour), 0.6)
    t = mat.node_tree
    at = t.nodes.new("ShaderNodeAttribute")
    at.attribute_name = "shade"
    ramp = t.nodes.new("ShaderNodeValToRGB")
    base = np.array(srgb(colour))
    ramp.color_ramp.elements[0].color = (*(base * (0.40, 0.33, 0.27)), 1)
    ramp.color_ramp.elements[1].color = (*np.minimum(base * 1.12, 1), 1)
    ramp.color_ramp.elements.new(0.16).color = (*(base * (0.82, 0.78, 0.72)), 1)
    t.links.new(at.outputs["Fac"], ramp.inputs[0])
    t.links.new(ramp.outputs[0], b.inputs["Base Color"])
    pc.materials.append(mat)
    obj = bpy.data.objects.new(name, pc)
    bpy.context.collection.objects.link(obj)
    if parent is not None:
        obj.location, obj.scale, obj.rotation_euler = parent.location, parent.scale, parent.rotation_euler
    return obj


def place(obj, points, velocity=None):
    pc = obj.data
    pc.attributes["position"].data.foreach_set("vector", points.astype(np.float32).ravel())
    if velocity is not None:
        a = pc.attributes.get("velocity") or pc.attributes.new("velocity", "FLOAT_VECTOR", "POINT")
        a.data.foreach_set("vector", velocity.astype(np.float32).ravel())
    pc.update_tag()


def look_at(obj, target):
    from mathutils import Vector
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def area(name, at, target, size, power, colour=(1, 1, 1), spread=math.pi, size_y=None, mirrored=True):
    l = bpy.data.lights.new(name, "AREA")
    l.energy, l.color, l.size, l.spread = power, colour, size, spread
    if size_y:
        l.shape, l.size_y = "RECTANGLE", size_y
    o = bpy.data.objects.new(name, l)
    o.location = at
    bpy.context.collection.objects.link(o)
    look_at(o, target)
    o.visible_glossy = mirrored
    return o


def world(strength=1.0):
    w = bpy.data.worlds.new("w")
    bpy.context.scene.world = w
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == "BACKGROUND")
    bg.inputs[0].default_value = (0.0060, 0.0054, 0.0047, 1)
    bg.inputs[1].default_value = strength
    # The camera sees the brand's warm near-black; the set is lit by the darker value
    t = w.node_tree
    seen = t.nodes.new("ShaderNodeBackground")
    seen.inputs[0].default_value = (0.0135, 0.0117, 0.0098, 1)
    mix, path = t.nodes.new("ShaderNodeMixShader"), t.nodes.new("ShaderNodeLightPath")
    out = next(n for n in t.nodes if n.type == "OUTPUT_WORLD")
    t.links.new(path.outputs["Is Camera Ray"], mix.inputs[0])
    t.links.new(bg.outputs[0], mix.inputs[1])
    t.links.new(seen.outputs[0], mix.inputs[2])
    t.links.new(mix.outputs[0], out.inputs["Surface"])


def backdrop():
    """A far wall with a soft pool of warm light: it gives glass something to be seen against."""
    mat = bpy.data.materials.new("backdrop")
    mat.use_nodes = True
    t = mat.node_tree
    t.nodes.clear()
    pos, dist = t.nodes.new("ShaderNodeNewGeometry"), t.nodes.new("ShaderNodeVectorMath")
    dist.operation, dist.inputs[1].default_value = "DISTANCE", (2.0, 18, 0.5)
    ramp = t.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.interpolation = "EASE"
    ramp.color_ramp.elements[0].color = (0.105, 0.080, 0.060, 1)
    ramp.color_ramp.elements[1].color = (0.0135, 0.0117, 0.0098, 1)
    scale = t.nodes.new("ShaderNodeMath")
    scale.operation, scale.inputs[1].default_value = "DIVIDE", 13
    emit, out = t.nodes.new("ShaderNodeEmission"), t.nodes.new("ShaderNodeOutputMaterial")
    t.links.new(pos.outputs["Position"], dist.inputs[0])
    t.links.new(dist.outputs["Value"], scale.inputs[0])
    t.links.new(scale.outputs[0], ramp.inputs[0])
    t.links.new(ramp.outputs[0], emit.inputs[0])
    t.links.new(emit.outputs[0], out.inputs[0])
    return slab("backdrop", -60, 60, 18, 18.1, -40, 40, mat, 0)


def camera(lens=70, fstop=None, focus=None):
    c = bpy.data.cameras.new("cam")
    c.lens = lens
    o = bpy.data.objects.new("cam", c)
    bpy.context.collection.objects.link(o)
    bpy.context.scene.camera = o
    if fstop:
        c.dof.use_dof, c.dof.aperture_fstop = True, fstop
        if focus is not None:
            c.dof.focus_distance = focus
    return o


def render_settings(width, height, samples, blur=True):
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "METAL"
    prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type == "METAL"
    s.cycles.device = "GPU"
    s.cycles.samples = samples
    s.cycles.use_adaptive_sampling = True
    s.cycles.adaptive_threshold = 0.02
    s.cycles.use_denoising = True
    s.cycles.denoiser = "OPENIMAGEDENOISE"
    s.cycles.denoising_use_gpu = True
    s.cycles.max_bounces, s.cycles.transmission_bounces = 10, 10
    s.cycles.diffuse_bounces, s.cycles.glossy_bounces = 3, 4
    s.cycles.caustics_refractive = s.cycles.caustics_reflective = False
    s.cycles.sample_clamp_indirect = 6
    s.render.use_persistent_data = True
    s.render.threads_mode, s.render.threads = "FIXED", 8
    s.render.resolution_x, s.render.resolution_y, s.render.resolution_percentage = width, height, 100
    s.render.use_motion_blur, s.render.motion_blur_shutter = blur, 0.5
    s.render.fps = 30
    s.view_settings.view_transform = "AgX"
    s.view_settings.look = "AgX - Medium High Contrast"
    s.render.image_settings.file_format = "PNG"
    s.render.image_settings.color_depth = "16"
    return s
