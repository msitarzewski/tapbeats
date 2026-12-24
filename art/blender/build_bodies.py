"""Builds the six resonating bodies of the TapBeats stage and exports them as GLB.

    blender -b --factory-startup -P art/blender/build_bodies.py [-- wood metal ...]

Every body is one closed mesh: an outline (circle or rounded square) swept through a
profile, so the top face is a regular ring grid that the stage can bend into mode shapes.
Materials are solid (3D) OSL procedurals, so grain and flutes run through the edges like
the real thing; Cycles bakes them to colour, roughness and normal maps.

Units: 1 = half the width of a plate. The top face sits at z = 0 and the body hangs below.
"""
import math
import os
import sys
import tempfile

import bpy

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, "public", "models")
SEGMENTS = 80
TOP_RINGS = 15

NOISE = """
float fbm(point p, int oct) {
  float a = 0.5, s = 0.0; point q = p;
  for (int i = 0; i < oct; i++) { s += a * noise("perlin", q); q *= 2.03; a *= 0.5; }
  return s;
}
"""

OSL = {
    # Flat-sawn walnut: rings around an axis below the board give the "cathedral" figure
    "wood": NOISE + """
shader body(point P0 = P, output color Col = 0, output float Rough = 0.5, output float Height = 0) {
  point p = P0;
  float wob = fbm(point(p[0]*0.55, p[1]*1.1, p[2]*1.1) + 4.0, 2);
  float bow = 0.34 + 0.30*(p[0] + 0.75) + 0.16*wob;
  float d = hypot(p[1] - 0.16 + 0.10*wob, p[2]*0.8 + bow);
  float ring = d*19.0 + 0.10*fbm(point(p[0]*3.0, p[1]*14.0, p[2]*14.0), 3);
  float f = ring - floor(ring);
  float late = smoothstep(0.35, 0.96, f) * (1.0 - smoothstep(0.965, 1.0, f));
  float fibre = 0.5 + 0.5*noise("perlin", point(p[0]*5.0, p[1]*95.0, p[2]*95.0));
  float pore = smoothstep(0.70, 0.86, 0.5 + 0.5*noise("perlin", point(p[0]*9.0, p[1]*150.0 + 7.0, p[2]*150.0)));
  float broad = 0.5 + 0.9*fbm(point(p[0]*0.7, p[1]*2.2, p[2]*2.2) + 11.0, 3);
  color light = color(0.300, 0.150, 0.072);
  color dark  = color(0.090, 0.038, 0.018);
  color c = mix(light, dark, clamp(0.14 + 0.40*late + 0.55*(broad - 0.4), 0.0, 1.0));
  c *= 0.80 + 0.36*fibre;
  c = mix(c, color(0.028, 0.013, 0.008), 0.65*pore);
  Col = c;
  Rough = 0.40 + 0.14*fibre + 0.22*pore - 0.06*late;
  Height = 0.25*fibre - 0.9*pore + 0.12*late;
}""",
    # Brass, lightly patinated toward the rim (its lathe marks are drawn by the stage's shader)
    "metal": NOISE + """
shader body(point P0 = P, output color Col = 0, output float Rough = 0.3, output float Height = 0) {
  point p = P0;
  float r = hypot(p[0], p[1]);
  float pat = fbm(p*2.3 + 5.0, 5);
  float spots = smoothstep(0.20, 0.42, fbm(p*7.0 + 17.0, 4));
  color c = mix(color(0.60, 0.36, 0.135), color(0.42, 0.225, 0.080), clamp(0.5 + pat, 0.0, 1.0));
  c = mix(c, color(0.26, 0.15, 0.08), 0.55*smoothstep(0.80, 1.0, r + 0.12*pat));
  c = mix(c, color(0.34, 0.20, 0.10), 0.45*spots);
  Col = c;
  Rough = clamp(0.30 + 0.16*spots + 0.10*pat + 0.12*smoothstep(0.85, 1.0, r), 0.12, 0.8);
  Height = 0;
}""",
    # Tenmoku: near-black iron glaze breaking to rust where it thins over an edge
    "ceramic": NOISE + """
shader body(point P0 = P, normal N0 = N, output color Col = 0, output float Rough = 0.2, output float Height = 0) {
  point p = P0;
  float r = hypot(p[0], p[1]);
  float n = fbm(p*3.1 + 2.0, 5);
  float fine = fbm(p*26.0, 3);
  color deep = color(0.014, 0.030, 0.038);
  color blue = color(0.026, 0.066, 0.078);
  color rust = color(0.270, 0.090, 0.028);
  float ang = atan2(p[1], p[0]);
  float streak = noise("perlin", point(cos(ang)*9.0, sin(ang)*9.0, r*1.5));
  color c = mix(deep, blue, clamp(0.45 + 1.1*n, 0.0, 1.0));
  float edge = smoothstep(0.915, 0.985, r + 0.03*streak + 0.02*n) ;
  c = mix(c, rust, 0.9*edge);
  float slope = smoothstep(0.80, 0.93, r + 0.05*streak) * (1.0 - edge);
  c = mix(c, color(0.075, 0.052, 0.040), 0.5*slope);
  float speck = smoothstep(0.55, 0.70, noise("perlin", p*38.0) + 0.25*n);
  c = mix(c, color(0.30, 0.16, 0.08), 0.55*speck);
  float bare = 1.0 - smoothstep(-0.112, -0.098, p[2] + 0.010*streak);
  color clay = color(0.34, 0.205, 0.125) * (0.85 + 0.5*fine);
  Col = mix(c, clay, bare);
  Rough = mix(0.13 + 0.10*fine + 0.10*speck + 0.10*edge, 0.86, bare);
  Height = mix(0.8*n + 0.15*speck, fine*2.0, bare);
}""",
    # Double-faced corrugated board: kraft liners, open flutes on the cut edge
    "cardboard": NOISE + """
shader body(point P0 = P, output color Col = 0, output float Rough = 0.85, output float Height = 0) {
  point p = P0;
  float T = 0.11;
  float zc = (p[2] + T*0.5) / (T*0.5);
  float fib = fbm(point(p[0]*14.0, p[1]*42.0, p[2]*30.0), 4);
  float mott = fbm(p*3.0 + 9.0, 4);
  float fleck = smoothstep(0.52, 0.66, noise("perlin", point(p[0]*50.0, p[1]*110.0, 3.0)));
  color kraft = color(0.360, 0.215, 0.110);
  color c = kraft * (1.0 + 0.55*fib + 0.30*mott);
  c = mix(c, color(0.13, 0.075, 0.040), 0.55*fleck);
  float wash = sin(p[0]*58.0);
  c *= 1.0 + 0.045*wash;
  float side = (1.0 - smoothstep(0.80, 0.86, abs(zc)));
  float cutY = smoothstep(0.80, 0.83, abs(p[1]));
  float flute = 1.0 - smoothstep(0.10, 0.24, abs(zc - 0.72*wash) / sqrt(1.0 + 1.6*pow(cos(p[0]*58.0), 2.0)));
  color hollow = color(0.035, 0.019, 0.010);
  color cut = mix(hollow, kraft*1.05, flute);
  float shade = 0.5 + 0.5*noise("perlin", point(p[1]*9.0, zc*1.5, 1.0));
  color parallel_ = mix(hollow, kraft*0.6, 0.2 + 0.4*shade);
  Col = mix(c, mix(parallel_, cut, cutY), side);
  Rough = 0.80 + 0.12*fib;
  Height = 0.55*wash + 0.5*fib - 1.5*side*(1.0 - flute)*cutY;
}""",
    # Heathered wool felt
    "soft": NOISE + """
shader body(point P0 = P, output color Col = 0, output float Rough = 0.95, output float Height = 0) {
  point p = P0;
  point w = p + 0.05*vector(noise("perlin", p*9.0), noise("perlin", p*9.0 + 40.0), 0.0);
  float a = noise("perlin", point(w[0]*150.0, w[1]*22.0, p[2]*40.0));
  float b = noise("perlin", point(w[0]*24.0 + 9.0, w[1]*140.0, p[2]*40.0));
  float d = noise("perlin", point((w[0] + w[1])*100.0, (w[0] - w[1])*18.0, 5.0 + p[2]*40.0));
  float fibre = max(a, max(b, d));
  float mott = fbm(p*4.0, 4);
  color c = mix(color(0.040, 0.041, 0.046), color(0.150, 0.150, 0.158), clamp(0.25 + 0.75*fibre + 0.35*mott, 0.0, 1.0));
  Col = c;
  Rough = 0.93;
  Height = fibre + 0.8*mott;
}""",
}


def circle(theta, s):
    return s * math.sin(theta), s * math.cos(theta)


def rounded_square(half, corner):
    """Outline by direction angle; constant angle steps, straight sides, true round corners."""

    def radius(theta):
        c, s = abs(math.cos(theta)), abs(math.sin(theta))
        if s > c:
            c, s = s, c
        inner = half - corner
        edge = half / c
        if edge * s <= inner:
            return edge
        dot = inner * (c + s)
        return dot + math.sqrt(max(0.0, dot * dot - 2 * inner * inner + corner * corner))

    def outline(theta, s):
        r = radius(theta) * s
        return r * math.sin(theta), r * math.cos(theta)

    # Spend vertices where the outline turns: 8 of every 20 segments go round the corner
    side = math.atan2(half - corner, half)
    quarter = [math.atan2((half - corner) * i / 6, half) for i in range(6)]
    quarter += [side + (math.pi / 2 - 2 * side) * i / 8 for i in range(8)]
    quarter += [math.pi / 2 - math.atan2((half - corner) * (6 - i) / 6, half) for i in range(6)]
    outline.angles = [q * math.pi / 2 + a for q in range(4) for a in quarter]
    return outline


def arc(cx, cz, r, a0, a1, n):
    """Profile points on a quarter bevel; angles in degrees, 90 = up, 0 = outward."""
    return [
        (cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / n)),
         cz + r * math.sin(math.radians(a0 + (a1 - a0) * i / n)))
        for i in range(n + 1)
    ]


def slab(edge, thickness, bevel, steps=3):
    return (
        [(edge - bevel) * i / TOP_RINGS for i in range(1, TOP_RINGS)],
        arc(edge - bevel, -bevel, bevel, 90, 0, steps)
        + arc(edge - bevel, -thickness + bevel, bevel, 0, -90, steps),
        -thickness,
    )


def bodies():
    flat = lambda inner, rim, under: [(s, 0.0) for s in inner] + rim + [(0.45, under), (0.06, under)]
    out = {}
    inner, rim, under = slab(1.0, 0.125, 0.022)
    out["wood"] = (rounded_square(0.88, 0.13), flat(inner, rim, under), 0.0022)
    # A thin plate with a softly rolled bead at the rim
    inner = [0.955 * i / TOP_RINGS for i in range(1, TOP_RINGS)]
    bead = [(0.955, 0.0), (0.966, 0.006)] + arc(0.982, -0.006, 0.0185, 120, -90, 6) + [(0.965, -0.03)]
    out["metal"] = (circle, flat(inner, bead, -0.03), 0.0011)
    inner, rim, under = slab(0.98, 0.115, 0.034, 4)
    out["glass"] = (circle, flat(inner, rim, under), 0)
    # Shallow dish: flat well, a sweep up to a rounded lip, then a foot below
    well = [(0.80 * i / 12, 0.0) for i in range(1, 13)]
    sweep = [(0.86, 0.008), (0.905, 0.028), (0.94, 0.055), (0.963, 0.080)]
    lip = arc(0.981, 0.088, 0.019, 150, -40, 5)
    outside = [(0.965, 0.035), (0.92, -0.010), (0.84, -0.045), (0.72, -0.070), (0.63, -0.082),
               (0.615, -0.125), (0.605, -0.130), (0.55, -0.130), (0.54, -0.120), (0.53, -0.080), (0.06, -0.080)]
    out["ceramic"] = (circle, well + sweep + lip + outside, 0.0035)
    inner, rim, under = slab(1.0, 0.11, 0.007, 1)
    out["cardboard"] = (rounded_square(0.88, 0.022), flat(inner, rim, under), 0.0035)
    # Pad: flat centre, a stitched channel, then a full rounded edge
    pad = [(0.80 * i / 12, 0.0) for i in range(1, 13)]
    channel = [(0.825, -0.006), (0.842, -0.022), (0.858, -0.022), (0.875, -0.005), (0.90, 0.001)]
    puff = arc(0.925, -0.075, 0.075, 88, -88, 8)
    out["soft"] = (rounded_square(0.89, 0.24), pad + channel + puff + [(0.45, -0.15), (0.06, -0.15)], 0.0060)
    return out


def build_mesh(name, outline, profile):
    angles = getattr(outline, "angles", [2 * math.pi * k / SEGMENTS for k in range(SEGMENTS)])
    verts = [(0.0, 0.0, profile[0][1])]
    for s, z in profile:
        for k in range(SEGMENTS):
            x, y = outline(angles[k], s)
            verts.append((x, y, z))
    faces = [(0, 1 + (k + 1) % SEGMENTS, 1 + k) for k in range(SEGMENTS)]
    for i in range(len(profile) - 1):
        a, b = 1 + i * SEGMENTS, 1 + (i + 1) * SEGMENTS
        for k in range(SEGMENTS):
            n = (k + 1) % SEGMENTS
            faces.append((a + k, a + n, b + n, b + k))
    last = 1 + (len(profile) - 1) * SEGMENTS
    faces.append(tuple(last + k for k in range(SEGMENTS)))

    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()

    # UVs: the top is one large planar island, the edge a strip, the underside a stamp
    length = [0.0]
    widest = max(range(len(profile)), key=lambda i: profile[i][0])
    top_end = widest
    for i in range(len(profile) - 1, 0, -1):
        (s0, z0), (s1, z1) = profile[i - 1], profile[i]
        if i <= widest and s1 - s0 > abs(z1 - z0) * 0.6:
            top_end = i
            break
    strip_end = next(
        (i for i in range(widest + 1, len(profile)) if profile[i][0] < 0.5), len(profile) - 1
    ) - 1
    for i in range(top_end, strip_end):
        (s0, z0), (s1, z1) = profile[i], profile[i + 1]
        length.append(length[-1] + math.hypot(s1 - s0, z1 - z0))
    total = max(length[-1], 1e-6)
    uv = mesh.uv_layers.new(name="UVMap")
    for poly in mesh.polygons:
        ring_of = [(v - 1) // SEGMENTS if v > 0 else -1 for v in poly.vertices]
        seg_of = [(v - 1) % SEGMENTS if v > 0 else 0 for v in poly.vertices]
        lo, hi = min(ring_of), max(ring_of)
        for li, v, ring, seg in zip(poly.loop_indices, poly.vertices, ring_of, seg_of):
            x, y, _ = mesh.vertices[v].co
            if hi <= top_end:
                uv.data[li].uv = (0.44 + x * 0.43, 0.56 + y * 0.43)
            elif lo >= top_end and hi <= strip_end:
                if seg == 0 and max(seg_of) == SEGMENTS - 1:
                    seg = SEGMENTS
                uv.data[li].uv = (0.004 + 0.992 * (angles + [2 * math.pi])[seg] / (2 * math.pi), 0.005 + 0.105 * length[ring - top_end] / total)
            else:
                uv.data[li].uv = (0.94 + x * 0.05, 0.5 + y * 0.05)
    for poly in mesh.polygons:
        poly.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    if name in ("cardboard",):
        mesh.set_sharp_from_angle(angle=math.radians(40))
    return obj


def add_stitches(outline):
    """Hand-sewn running stitch lying in the pad's channel."""
    count, bm_verts, bm_faces = 56, [], []
    sides, spans = 5, 5
    # Walk the outline by arc length so every stitch is the same size
    pts = [outline(2 * math.pi * i / 2000, 0.85) for i in range(2001)]
    cum = [0.0]
    for a, b in zip(pts, pts[1:]):
        cum.append(cum[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))

    def at(d):
        d %= cum[-1]
        lo = next(i for i in range(len(cum) - 1) if cum[i + 1] >= d)
        t = (d - cum[lo]) / (cum[lo + 1] - cum[lo])
        return tuple(pts[lo][j] + t * (pts[lo + 1][j] - pts[lo][j]) for j in (0, 1))

    pitch = cum[-1] / count
    for n in range(count):
        base = len(bm_verts)
        for i in range(spans + 1):
            t = i / spans
            d = (n + 0.16 + 0.68 * t) * pitch
            (x, y), (x2, y2) = at(d), at(d + 0.01)
            tx, ty = x2 - x, y2 - y
            ln = math.hypot(tx, ty)
            nx, ny = -ty / ln, tx / ln
            rad = 0.0085 * (0.5 + 0.5 * math.sin(math.pi * t) ** 0.5)
            z = -0.024 + 0.022 * math.sin(math.pi * t)
            for k in range(sides):
                a = 2 * math.pi * k / sides
                bm_verts.append((x + nx * rad * math.cos(a), y + ny * rad * math.cos(a), z + rad * math.sin(a)))
        for i in range(spans):
            for k in range(sides):
                a, b = base + i * sides + k, base + i * sides + (k + 1) % sides
                bm_faces.append((a, b, b + sides, a + sides))
    mesh = bpy.data.meshes.new("stitches")
    mesh.from_pydata(bm_verts, [], bm_faces)
    mesh.update()
    for poly in mesh.polygons:
        poly.use_smooth = True
    obj = bpy.data.objects.new("stitches", mesh)
    bpy.context.collection.objects.link(obj)
    mat = bpy.data.materials.new("thread")
    mat.use_nodes = True
    bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (1.0, 0.147, 0.047, 1)  # brand orange, linear
    bsdf.inputs["Roughness"].default_value = 0.7
    mesh.materials.append(mat)
    return obj


def bake(obj, name, bump, tmp):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.shading_system = True
    scene.cycles.samples = 24
    scene.render.bake.margin = 6
    mat = bpy.data.materials.new(name + "_bake")
    mat.use_nodes = True
    tree = mat.node_tree
    tree.nodes.clear()
    text = bpy.data.texts.new(name + ".osl")
    text.write(OSL[name])
    script = tree.nodes.new("ShaderNodeScript")
    script.mode = "INTERNAL"
    script.script = text
    script.update() if hasattr(script, "update") else None
    coord = tree.nodes.new("ShaderNodeTexCoord")
    if "P0" not in script.inputs:
        raise RuntimeError(f"OSL for {name} did not compile")
    tree.links.new(coord.outputs["Object"], script.inputs["P0"])
    out = tree.nodes.new("ShaderNodeOutputMaterial")
    emit = tree.nodes.new("ShaderNodeEmission")
    ao = tree.nodes.new("ShaderNodeAmbientOcclusion")
    ao.inputs["Distance"].default_value = 0.16
    ao.samples = 16
    mix = tree.nodes.new("ShaderNodeVectorMath")
    mix.operation = "MULTIPLY"
    diffuse = tree.nodes.new("ShaderNodeBsdfDiffuse")
    bump_node = tree.nodes.new("ShaderNodeBump")
    bump_node.inputs["Distance"].default_value = bump
    bump_node.inputs["Strength"].default_value = 1.0
    tree.links.new(script.outputs["Height"], bump_node.inputs["Height"])
    tree.links.new(bump_node.outputs["Normal"], diffuse.inputs["Normal"])
    target = tree.nodes.new("ShaderNodeTexImage")
    tree.nodes.active = target
    obj.data.materials.clear()
    obj.data.materials.append(mat)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    def run(kind, size, colour, source):
        img = bpy.data.images.new(f"{name}_{kind}", size, size, alpha=False)
        img.colorspace_settings.name = "sRGB" if colour else "Non-Color"
        target.image = img
        if source is not None:
            tree.links.new(source, emit.inputs["Color"])
            tree.links.new(emit.outputs[0], out.inputs["Surface"])
            bpy.ops.object.bake(type="EMIT")
        else:
            tree.links.new(diffuse.outputs[0], out.inputs["Surface"])
            bpy.ops.object.bake(type="NORMAL")
        img.filepath_raw = os.path.join(tmp, f"{name}_{kind}.png")
        img.file_format = "PNG"
        img.save()
        return img

    # The plates are lit almost entirely from above, so cavity AO belongs in the colour
    tree.links.new(script.outputs["Col"], mix.inputs[0])
    tree.links.new(ao.outputs["AO"], mix.inputs[1])
    colour = run("colour", 1024, True, mix.outputs[0])
    rough = run("rough", 512, False, script.outputs["Rough"])
    if name == "metal":
        return colour, rough, None
    normal = run("normal", 1024 if name in ("wood", "soft", "cardboard") else 512, False, None)
    return colour, rough, normal


def final_material(name, maps):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    tree = mat.node_tree
    bsdf = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Metallic"].default_value = 1.0 if name == "metal" else 0.0
    if maps is None:
        bsdf.inputs["Base Color"].default_value = (0.75, 0.9, 0.86, 1)
        bsdf.inputs["Roughness"].default_value = 0.05
        return mat
    colour, rough, normal = maps
    t = tree.nodes.new("ShaderNodeTexImage")
    t.image = colour
    tree.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
    t = tree.nodes.new("ShaderNodeTexImage")
    t.image = rough
    sep = tree.nodes.new("ShaderNodeSeparateColor")
    tree.links.new(t.outputs["Color"], sep.inputs[0])
    tree.links.new(sep.outputs[1], bsdf.inputs["Roughness"])
    if normal is None:
        return mat
    t = tree.nodes.new("ShaderNodeTexImage")
    t.image = normal
    nm = tree.nodes.new("ShaderNodeNormalMap")
    tree.links.new(t.outputs["Color"], nm.inputs["Color"])
    tree.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def main():
    wanted = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    os.makedirs(OUT, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="tapbeats-bake-")
    for name, (outline, profile, bump) in bodies().items():
        if wanted and name not in wanted:
            continue
        bpy.ops.wm.read_factory_settings(use_empty=True)
        obj = build_mesh(name, outline, profile)
        maps = bake(obj, name, bump, tmp) if name in OSL else None
        obj.data.materials.clear()
        obj.data.materials.append(final_material(name, maps))
        if name == "soft":
            add_stitches(outline)
        path = os.path.join(OUT, f"{name}.glb")
        bpy.ops.export_scene.gltf(
            filepath=path, export_format="GLB", export_yup=True, export_apply=True,
            export_image_format="WEBP", export_image_quality=94 if name == "ceramic" else 82, export_animations=False,
            export_skins=False, export_morph=False,
        )
        tris = sum(len(p.vertices) - 2 for o in bpy.data.objects if o.type == "MESH" for p in o.data.polygons)
        print(f"BODY {name}: {tris} triangles, {os.path.getsize(path) / 1024:.0f} KB")
    print("BAKES", tmp)


main()
