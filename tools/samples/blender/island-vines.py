# Builds the bougainvillea of the island showcase: one that climbs a house of two floors, one that
# climbs to a low house's eaves and lies on them, one that spills over a rail or a beam, and one that
# stands as a bush, with a shrub of the same leaves that has no flowers. Woody stems carry dense clusters of cards, dark leaves inside and flowers outside.
# The cards show sprays that the script models from two CC0 leaf scans and pictures itself: a
# bougainvillea's flowers are colored leaves, so the scans' veins serve for both.
#
#   blender --background --factory-startup \
#     --python tools/samples/blender/island-vines.py -- <output folder> --raw <folder>
#
# `bun tools/samples/blender/island-vines.ts <folder> --raw <folder>` runs it and optimizes the file.
# The raw folder holds ambientCG's 1K JPG sets LeafSet018 and LeafSet023, and Poly Haven's
# jolcham_oak_bark_01, each in a folder named by its id.
#
# It writes `vines.glb` with the parts `vine-<form>-wood` and `vine-<form>-leaves` for the forms
# `wall-a`, `wall-b`, `eaves-a`, `eaves-b`, `spill`, `bush` and `shrub`, with four lower levels each, and `vine-petals`, the petals that
# lie on the ground. A climber's wall is the plane z = 0 in glTF's axes. The second texture
# coordinates hold the sway, which only the loose ends have.

import math
import os
import sys
import tempfile

import bpy
import numpy as np
from mathutils import Vector

# The shared module loads from beside this script, and leaves no bytecode cache in the repository.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import Builder, arguments, export, material, rounded, spread_edges, tube  # noqa: E402

SEED = 5179
# The atlas's side in texels. It holds three sprays and a cell of single petals and leaves.
ATLAS = 1024
CELL = ATLAS // 2
LEAFY, MIXED, FLOWERY, SINGLES = range(4)
# A climber's card's side, in meters.
CARD = 0.36
# Each level's share of the cards, and how much larger they grow to keep the plant's cover.
LEVELS = ((1.0, 1.0), (0.45, 1.45), (0.18, 2.1), (0.07, 3.2), (0.022, 5.6))
LEAF_ERRORS = (0.02, 0.06, 0.16, 0.34)
WOOD_ERRORS = (0.006, 0.03, 0.09, 0.22)
# The linear colors that the scans turn to, and how strongly their veins show.
GREEN = np.array([0.045, 0.125, 0.03], np.float32)
DRY = np.array([0.23, 0.15, 0.06], np.float32)
PINK = np.array([0.56, 0.02, 0.2], np.float32)


def at(x, y, z):
    """A place in glTF's axes, y up and z out of the wall, as Blender's."""
    return Vector((x, -z, y))


# ---------------------------------------------------------------------------------------------
# The sprays
# ---------------------------------------------------------------------------------------------


def pixels_of(path):
    image = bpy.data.images.load(path)
    image.colorspace_settings.name = 'Non-Color'
    px = np.empty(image.size[0] * image.size[1] * 4, np.float32)
    image.pixels.foreach_get(px)
    size = (image.size[1], image.size[0], 4)
    bpy.data.images.remove(image)
    return px.reshape(size)


def runs(filled, least):
    """The start and the end of each run of true values that is at least `least` long."""
    edges = np.flatnonzero(np.diff(np.concatenate([[False], filled, [False]]).astype(np.int8)))
    return [(a, b) for a, b in zip(edges[::2], edges[1::2]) if b - a >= least]


def scan_leaves(folder, turned):
    """Each leaf of a set, cut out with its stalk down: its light about a mean of one, and its cover."""
    name = os.path.basename(folder)
    color = pixels_of(os.path.join(folder, f'{name}_1K-JPG_Color.jpg'))[..., :3]
    cover = pixels_of(os.path.join(folder, f'{name}_1K-JPG_Opacity.jpg'))[..., 0]
    light = np.where(color <= 0.04045, color / 12.92, ((color + 0.055) / 1.055) ** 2.4) @ np.array([0.3, 0.6, 0.1])
    leaves = []
    # The clear gaps between the leaves part the set into columns, and each column into leaves.
    for x0, x1 in runs((cover > 0.5).any(axis=0), 40):
        for y0, y1 in runs((cover[:, x0:x1] > 0.5).any(axis=1), 40):
            [a, l] = [cover[y0:y1, x0:x1], light[y0:y1, x0:x1]]
            if turned:
                # These leaves point along +x, so a quarter turn stands them up.
                [a, l] = [np.rot90(a), np.rot90(l)]
            leaves.append((l / l[a > 0.5].mean(), a))
    return leaves


def tinted(leaf, color, veins, name):
    """A leaf's image in a color, with its veins' light and dark."""
    [light, cover] = leaf
    light = np.clip(light, 0.2, 2.2) ** veins
    linear = np.clip(light[..., None] * color, 0, 1)
    srgb = np.where(linear <= 0.0031308, linear * 12.92, 1.055 * np.maximum(linear, 1e-6) ** (1 / 2.4) - 0.055)
    rgba = np.concatenate([srgb, cover[..., None]], axis=2).astype(np.float32)
    # No leaf edge may draw the scan's backdrop.
    rgba = spread_edges(rgba)
    image = bpy.data.images.new(name, rgba.shape[1], rgba.shape[0], alpha=True)
    image.alpha_mode = 'CHANNEL_PACKED'
    image.pixels.foreach_set(rgba.ravel())
    image.pack()
    return image


def glow(image, normals, color=None):
    """An unlit material that shows an image's color, or its surface's facing as the camera sees it."""
    mat = bpy.data.materials.new('picture')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    out, shine = nodes.new('ShaderNodeOutputMaterial'), nodes.new('ShaderNodeEmission')
    clear, mix = nodes.new('ShaderNodeBsdfTransparent'), nodes.new('ShaderNodeMixShader')
    mix.inputs[0].default_value = 1.0
    if image is not None:
        tex = nodes.new('ShaderNodeTexImage')
        tex.image = image
        links.new(tex.outputs['Alpha'], mix.inputs[0])
        # Each leaf takes a share of the light by how deep it lies, which its vertex color holds.
        shade, times = nodes.new('ShaderNodeVertexColor'), nodes.new('ShaderNodeMix')
        shade.layer_name = 'Color'
        times.data_type, times.blend_type = 'RGBA', 'MULTIPLY'
        times.inputs['Factor'].default_value = 1.0
        links.new(tex.outputs['Color'], times.inputs['A'])
        links.new(shade.outputs['Color'], times.inputs['B'])
        links.new(times.outputs['Result'], shine.inputs['Color'])
    else:
        shine.inputs['Color'].default_value = (*color, 1)
    if normals:
        geometry, turn, scale = (nodes.new(f'ShaderNode{n}') for n in ('NewGeometry', 'VectorTransform', 'VectorMath'))
        turn.vector_type, turn.convert_from, turn.convert_to = 'NORMAL', 'WORLD', 'CAMERA'
        scale.operation = 'MULTIPLY_ADD'
        # The camera looks down its own far axis, so a face turned to it points back along it.
        scale.inputs[1].default_value = (0.5, 0.5, -0.5)
        scale.inputs[2].default_value = (0.5, 0.5, 0.5)
        links.new(geometry.outputs['Normal'], turn.inputs[0])
        links.new(turn.outputs[0], scale.inputs[0])
        links.new(scale.outputs[0], shine.inputs['Color'])
    links.new(clear.outputs[0], mix.inputs[1])
    links.new(shine.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], out.inputs['Surface'])
    return mat


class Spray:
    """The leaves, petals and twigs of one picture, which the camera sees from +z."""

    def __init__(self, rng):
        self.rng = rng
        self.parts = {}

    def leaf(self, kind, count, base, way, face, long, shade, curl=0.22):
        """A leaf of one kind from its stalk, along a way and facing another, cupped across its rib."""
        b = self.parts.setdefault((kind, int(self.rng.integers(count))), Builder(sway=False))
        way = way.normalized()
        face = (face - way * face.dot(way)).normalized()
        side = way.cross(face)
        wide = long * WIDTHS[kind]
        rows = []
        for r in range(6):
            v = r / 5
            row = []
            for c in range(5):
                u = c / 4
                across = (u - 0.5) * 2
                p = (base + way * (v * long) + side * (across * wide / 2)
                     + face * (curl * long * (0.5 * across * across - 0.9 * v * v + 0.4 * v)))
                row.append(b.vertex(p, (u, v), (shade, shade, shade)))
            rows.append(row)
        for r in range(5):
            for c in range(4):
                b.face(rows[r][c], rows[r][c + 1], rows[r + 1][c + 1], rows[r + 1][c])

    def twig(self, points, radius):
        b = self.parts.setdefault(('twig', 0), Builder(sway=False))
        tube(b, points, [radius * (1 - 0.6 * k / (len(points) - 1)) for k in range(len(points))], 6, (1, 1),
             lambda p, share: (1, 1, 1))


# A leaf's width for each unit of its length, by kind.
WIDTHS = {'green': 0.66, 'dry': 0.62, 'petal': 0.72}


def spray(rng, flowers, leaves):
    """A round spray in the square from -1 to 1: twigs from its foot, leaves along them, flowers above."""
    s = Spray(rng)
    ends = []
    for k in range(9):
        a = (k / 8 - 0.5) * 1.9 + rng.normal(0, 0.08)
        reach = (1.0 + 0.4 * rng.random()) * (1 - 0.18 * a * a)
        foot = Vector((0, -0.95, -0.25))
        way = Vector((math.sin(a), math.cos(a), 0))
        points = [foot + way * (reach * t) + Vector((0, 0, 0.35 * math.sin(t * 2.4))) for t in np.linspace(0, 1, 7)]
        s.twig(points, 0.02)
        ends += points[2:]
    placed = []

    def free_place(gap, reach):
        """A place in the disc apart from the others, or the last one tried."""
        for _ in range(40):
            [a, r] = [rng.random() * math.tau, reach * math.sqrt(rng.random())]
            p = Vector((math.cos(a) * r, math.sin(a) * r))
            if all((p - q).length > gap for q in placed):
                break
        placed.append(p)
        return p

    for k in range(leaves):
        p = free_place(0.13, 0.8)
        deep = k / leaves
        near = min(ends, key=lambda e: (e.xy - p).length)
        way = Vector((*(p - near.xy), 0)).normalized() + Vector((p.x, p.y + 0.2, 0)) * 0.7
        way += Vector((*rng.normal(0, 0.35, 2), rng.normal(0, 0.3)))
        face = Vector((*rng.normal(0, 0.45, 2), 1))
        base = Vector((p.x, p.y, -0.25 + 0.4 * deep)) - way.normalized() * 0.17
        s.leaf('dry' if rng.random() < 0.035 else 'green', 6, base, way, face,
               0.34 + 0.12 * rng.random(), 0.42 + 0.58 * deep * (0.6 + 0.4 * rng.random()))
    placed.clear()
    for k in range(flowers):
        p = free_place(0.24, 0.74)
        deep = k / flowers
        out = Vector((*(p * 0.75), 1)) + Vector((*rng.normal(0, 0.35, 2), 0))
        out.normalize()
        base = Vector((p.x, p.y, 0.22 + 0.16 * deep))
        turn = rng.random() * math.tau
        across = out.orthogonal().normalized()
        long = 0.27 + 0.05 * rng.random()
        for petal in range(3):
            a = turn + petal * math.tau / 3
            way = across * math.cos(a) + out.cross(across) * math.sin(a) + out * 0.65
            s.leaf('petal', 3, base, way, out - way * 0.4, long, 0.78 + 0.22 * deep, 0.3)
        s.twig([base, base + out * 0.09], 0.016)
    return s


def singles(rng):
    """The cell of loose petals and leaves, one in each quarter, seen flat."""
    s = Spray(rng)
    for k, kind in enumerate(('petal', 'petal', 'petal', 'dry')):
        [x, y] = [(k % 2) - 0.5, (k // 2) - 0.5]
        s.leaf(kind, 3, Vector((x, y - 0.42, 0)), Vector((0, 1, 0)), Vector((0, 0, 1)), 0.84, 1.0, 0.06)
    return s


def pictures(sprays, images):
    """The atlas's color and normals, one cell for each spray."""
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 24
    scene.cycles.use_denoising = False
    scene.cycles.transparent_max_bounces = 32
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = CELL
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    lens = bpy.data.cameras.new('spray')
    lens.type, lens.ortho_scale = 'ORTHO', 2.04
    eye = bpy.data.objects.new('spray', lens)
    eye.location = (0, 0, 5)
    scene.collection.objects.link(eye)
    scene.camera = eye
    atlases = [np.zeros((ATLAS, ATLAS, 4), np.float32) for _ in range(2)]
    path = os.path.join(tempfile.gettempdir(), f'vine-{os.getpid()}.png')
    for cell, s in enumerate(sprays):
        made = [(b.build(f'spray-{kind}-{n}', None), kind, n) for (kind, n), b in s.parts.items()]
        for normals in (False, True):
            scene.view_settings.view_transform = 'Raw' if normals else 'Standard'
            for o, kind, n in made:
                own = images.get(kind)
                o.data.materials[0] = glow(own[n % len(own)] if own else None, normals, (0.1, 0.065, 0.035))
            scene.render.filepath = path
            bpy.ops.render.render(write_still=True)
            shot = pixels_of(path)
            [x, y] = [(cell % 2) * CELL, (cell // 2) * CELL]
            atlases[normals][y:y + CELL, x:x + CELL] = spread_edges(shot)
            print(f'ISLAND-VINES cell {cell}: {(shot[..., 3] > 0.5).mean():.2f} covered')
        for o, _, _ in made:
            bpy.data.objects.remove(o)
    os.remove(path)
    return atlases


def packed(name, pixels, data):
    image = bpy.data.images.new(name, pixels.shape[1], pixels.shape[0], alpha=True)
    image.colorspace_settings.name = 'Non-Color' if data else 'sRGB'
    image.pixels.foreach_set(pixels.astype(np.float32).ravel())
    image.file_format = 'PNG'
    image.pack()
    return image


# ---------------------------------------------------------------------------------------------
# The plants
# ---------------------------------------------------------------------------------------------


def cluster(b, center, along, facing, size, cell, color, heart, sway, rows):
    """
    A card bowed both ways, its rim behind its middle, so no turn shows it as a flat plate. Its
    normals lean away from `heart`, the middle of its mass, which shades the mass as one soft form.
    """
    across = along.cross(facing)
    [u, v] = [(cell % 2) * 0.5, (cell // 2) * 0.5]
    grid = []
    for j in range(rows + 1):
        for i in range(3):
            [x, y] = [i - 1, 2 * j / rows - 1]
            bow = 0.17 * (1 - 0.8 * x * x - 0.8 * y * y)
            p = center + (across * (x * 0.5) + along * (y * 0.5) + facing * bow) * size
            out = (p - heart).normalized()
            normal = (facing * 0.35 + (across * x + along * y) * 0.2 + out * 0.65).normalized()
            grid.append(b.vertex(p, (u + (x + 1) * 0.25, v + (y + 1) * 0.25), color, normal, sway))
    for j in range(rows):
        for i in range(2):
            k = j * 3 + i
            b.face(grid[k], grid[k + 1], grid[k + 4], grid[k + 3])


def curve(points, step=0.12):
    """A smooth line through points."""
    p = [Vector(q) for q in points]
    p = [p[0] * 2 - p[1], *p, p[-1] * 2 - p[-2]]
    out = []
    for a, b, c, d in zip(p, p[1:], p[2:], p[3:]):
        n = max(2, round((c - b).length / step))
        for k in range(n):
            t = k / n
            out.append(0.5 * ((2 * b) + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    return [*out, p[-2]]


class Vine:
    """A plant's stems, and the places of its cards with the wood that each one grows from."""

    def __init__(self, seed, light=(0, 0.3, 0.6), side=1, card=CARD):
        """
        The clusters turn a little to `light`, which points away from a climber's wall. A `side` of -1
        mirrors the plant across its foot.
        """
        self.side = side
        # The side of a cluster's card, in meters, which sets the size of the leaves on it.
        self.card = card
        self.rng = np.random.default_rng(seed)
        self.light = at(*light)
        self.stems = []
        self.cards = []

    def place(self, x, y, z):
        return at(x * self.side, y, z)

    def stem(self, points, thick, thin=None, wander=0.02):
        line = curve([self.place(*p) for p in points])
        for k, p in enumerate(line[1:-1]):
            p += Vector(self.rng.normal(0, wander, 3)) * min(1, k / 3)
        self.stems.append((line, thick, thick * 0.35 if thin is None else thin))
        return line

    def mass(self, line, count, half, flowers, lift=(0, 0, 0), loose=0.0, behind=0.03, taper=(1, 1)):
        """
        Clusters around a line, in an ellipse of half sizes `half` across it, up and out of the wall.
        The outer ones flower, by the share `flowers`; the inner ones are leaves in the shade. The
        ellipse runs from the first share of its size in `taper` to the second along the line.
        """
        rng = self.rng
        lumps = rng.random(4) * math.tau
        for k in range(count):
            # The clusters stand thinner where the mass is smaller.
            t = rng.random()
            while rng.random() * max(taper) > taper[0] + (taper[1] - taper[0]) * t:
                t = rng.random()
            t *= len(line) - 1
            root = line[int(t)].lerp(line[min(len(line) - 1, int(t) + 1)], t % 1) + at(*lift)
            d = Vector(rng.normal(0, 1, 3)).normalized()
            # Two thirds of the clusters make the skin, and the rest fill the dark inside.
            deep = 0.82 + 0.18 * rng.random() if rng.random() < 0.68 else 0.25 + 0.5 * rng.random()
            share = t / (len(line) - 1)
            lump = 1 + 0.42 * math.sin(share * 6 + lumps[0]) * math.sin(share * 15 + d.z * 1.5 + lumps[1])
            lump *= taper[0] + (taper[1] - taper[0]) * share
            p = root + Vector((d.x * half[0], d.y * half[2], d.z * half[1])) * (deep * lump)
            p.y = min(p.y, -behind)
            gather = 0.5 + 0.5 * math.sin(p.x * 4.3 + lumps[2]) * math.sin(p.z * 5.1 + p.y * 4 + lumps[3])
            blooms = deep > 0.75 and rng.random() < flowers * (0.45 + 1.1 * gather)
            self.cards.append((p, root, d, deep, blooms, loose, rng.random(8)))

    def shoot(self, base, way, long, flowers):
        """A loose end that leaves the mass and hangs, with small clusters along it."""
        points = []
        for t in np.linspace(0, 1, 6):
            points.append((base[0] + way[0] * long * t, base[1] + long * (0.35 * t * way[1] - 0.95 * t * t),
                           base[2] + way[2] * long * t))
        line = curve(self.stem(points, 0.009, 0.004, 0.006)[::2], 0.055)
        for k, p in enumerate(line):
            t = k / (len(line) - 1)
            d = Vector(self.rng.normal(0, 1, 3)).normalized()
            self.cards.append((p + d * 0.05, p, d, 0.95, self.rng.random() < flowers * (0.4 + t), 0.25 + 0.75 * t,
                               self.rng.random(8)))

    def leaves(self, share, grow, rows, mat, name):
        b = Builder()
        order = np.random.default_rng(3).permutation(len(self.cards))[: max(6, round(len(self.cards) * share))]
        for k in order:
            p, root, d, deep, blooms, loose, own = self.cards[k]
            wild = Vector((own[0] - 0.5, own[1] - 0.5, own[2] - 0.5))
            # A cluster faces out of its mass, away from the wall and a little up to the light.
            facing = (d * deep * 0.9 + self.light + wild * 0.9).normalized()
            along = d * 0.5 + Vector((own[3] - 0.5, own[4] - 0.5, own[5] - 0.7)) * 2
            along = (along - facing * along.dot(facing)).normalized()
            size = self.card * grow * (0.75 + 0.45 * own[6]) * (0.62 if loose > 0.2 else 1)
            cell = (FLOWERY if own[7] < 0.62 else MIXED) if blooms else LEAFY
            # The inside lies in the shade of the skin, and each cluster has a tone of its own.
            light = (0.3 + 0.7 * min(1, (deep / 0.85) ** 1.6)) * (0.8 + 0.2 * own[5])
            warm = 0.1 * (own[4] - 0.5)
            # Colors of at most one fit in bytes, as the wood's do, so both take one vertex layout.
            color = tuple(min(1.0, light * tone) for tone in (1 + warm, 1, 1 - warm))
            cluster(b, p, along, facing, size, cell, color, root - d * 0.12, (loose, own[3]), rows)
        return b.build(name, mat)

    def wood(self, level, mat, name):
        b = Builder()
        for line, thick, thin in self.stems:
            if level >= 2 and thick < 0.012:
                continue
            kept = line if level == 0 else [*line[:: 2**level], line[-1]]
            n = len(kept) - 1
            loose = thick < 0.01
            if loose and level == 1:
                kept = line[::3] + [line[-1]]
            tube(b, kept, [thick + (thin - thick) * (k / n) for k in range(n + 1)], (9, 6, 4, 3, 3)[level], (2, 0.5),
                 lambda p, share: (0.8, 0.8, 0.8),
                 flare=None if loose else (lambda height, angle: 1 + 0.16 * math.sin(angle * 3 + height * 9)),
                 sway_of=lambda p, share: (0.25 + 0.75 * share if loose else 0.0, 0.3))
        return b.build(name, mat)


def climb(v, path, thick, twin):
    """Two stems from the ground up a wall, wound about each other, by the first one's path."""
    v.stem(path, thick, thick * 0.65)
    v.stem([(x - 0.06 + 0.1 * (k % 2), y, z - 0.03 * (z > 0.2)) for k, (x, y, z) in enumerate(path)][:twin], thick * 0.6, thick * 0.4)


# A climber's leaves start low on one side, where the house has its door: -x, or +x where `side` is -1.


def wall_vine(seed, side, reach, drop, climbs):
    """
    Climbs between two windows of a house of two floors, and spreads between the floors. Its arms reach
    by the shares `reach`, its low side starts at the height `drop`, and `climbs` takes it higher.
    """
    v = Vine(seed, side=side)
    climb(v, [(0.05, -0.8, 0.38), (0.02, 0.1, 0.36), (0.04, 0.75, 0.22), (-0.04, 1.4, 0.09), (0.05, 2.1, 0.08), (0, 2.8, 0.1)], 0.036, 6)
    [far, near] = reach
    left = v.stem([(0, 2.75, 0.1), (-0.4, 3.1, 0.13), (-1.0 * far, 3.36, 0.14), (-1.75 * far, 3.44, 0.12)], 0.024, 0.008)
    low = v.stem([(0.02, 1.9, 0.1), (-0.25, 2.4, 0.14), (-0.65 * far, 2.78, 0.16), (-1.35 * far, 2.86, 0.14)], 0.02, 0.007)
    right = v.stem([(0, 2.8, 0.1), (0.35, 3.0, 0.13), (0.8 * near, 3.12, 0.15), (1.25 * near, 3.0, 0.12)], 0.022, 0.008)
    # The low side hangs beside the door, thick at its top and thin at its foot.
    v.mass([v.place(-0.12, drop, 0.13), v.place(-0.16, 2.0, 0.15), v.place(-0.12, 2.8, 0.16)], 120, (0.3, 0.2, 0.22), 0.7,
           taper=(0.35, 1.25))
    v.mass([v.place(-0.4, 3.08, 0.17), v.place(0.3, 3.2, 0.19)], 150, (0.42, 0.5, 0.38), 0.95)
    v.mass(left, 135, (0.26, 0.34, 0.33), 0.9, (0, 0, 0.06), taper=(1.15, 0.22))
    v.mass(low[len(low) // 3:], 95, (0.26, 0.3, 0.3), 0.95, (0, -0.02, 0.06), taper=(1.15, 0.3))
    v.mass(right, 100, (0.26, 0.36, 0.3), 0.9, (0, 0.04, 0.06), taper=(1.2, 0.25))
    if climbs:
        up = v.stem([(0, 2.9, 0.1), (0.12, 3.6, 0.09), (-0.02, 4.2, 0.08), (0.1, 4.8, 0.09)], 0.018, 0.006)
        v.mass(up, 85, (0.27, 0.24, 0.22), 0.7, (0, 0, 0.04), taper=(1.25, 0.15))
        v.shoot((0.1, 4.7, 0.12), (0.4, 1.9, 0.5), 0.5, 0.5)
    for x, z, long in ((-1.3 * far, 0.2, 0.4), (-0.8, 0.36, 0.6), (-0.45, 0.4, 0.95), (0.2, 0.42, 0.75), (0.75 * near, 0.32, 0.55)):
        v.shoot((x, 2.95, z), (v.rng.normal(0, 0.25), 0.6, 0.35), long * (0.8 + 0.4 * v.rng.random()), 0.7)
    for x, y, z, way in ((-1.5 * far, 3.42, 0.14, -0.7), (-0.2, 3.5, 0.35, -0.5), (0.6 * near, 3.35, 0.3, 0.6)):
        v.shoot((x, y, z), (way, 2.2, 0.8), 0.5 + 0.3 * v.rng.random(), 0.8)
    return v


def eaves_vine(seed, side, reach, drop, up_roof):
    """
    Climbs a low house beside its door, round the eaves and onto the roof, and hangs over its edge.
    `up_roof` is how far the arm on the roof climbs back from the edge, in meters.
    """
    v = Vine(seed, side=side)
    climb(v, [(0.05, -0.8, 0.38), (0.02, 0.1, 0.36), (0, 0.8, 0.2), (0.05, 1.5, 0.09), (-0.04, 2.2, 0.1), (0.02, 2.6, 0.26),
              (0.05, 2.84, 0.64), (0.02, 3.1, 0.68), (0, 3.2, 0.5)], 0.034, 7)
    [far, near] = reach
    # The arm on the roof keeps over its tiles, which rise from the eaves.
    left = v.stem([(0, 3.14, 0.6), (-0.5, 3.26, 0.42), (-1.1 * far, 3.26 + 0.24 * up_roof, 0.42 - 0.5 * up_roof),
                   (-1.7 * far, 3.26 + 0.46 * up_roof, 0.42 - up_roof)], 0.02, 0.007)
    # The other follows the wall's top under the eaves, over the door.
    under = v.stem([(0, 2.35, 0.12), (-0.35, 2.62, 0.16), (-0.9 * far, 2.72, 0.2), (-1.5 * far, 2.66, 0.18)], 0.018, 0.007)
    right = v.stem([(0, 3.14, 0.6), (0.45, 3.16, 0.56), (0.95 * near, 3.1, 0.6), (1.45 * near, 3.02, 0.58)], 0.02, 0.007)
    v.mass([v.place(-0.12, drop, 0.13), v.place(-0.18, 1.8, 0.16), v.place(-0.12, 2.6, 0.2)], 115, (0.3, 0.2, 0.22), 0.7,
           taper=(0.35, 1.25))
    v.mass([v.place(-0.1, 2.6, 0.3), v.place(0, 2.95, 0.6)], 60, (0.36, 0.24, 0.26), 0.7)
    v.mass(under, 95, (0.24, 0.2, 0.24), 0.9, (0, 0, 0.05), taper=(1.2, 0.35))
    v.mass([v.place(-0.35, 3.24, 0.5), v.place(0.3, 3.22, 0.5)], 125, (0.45, 0.36, 0.5), 0.85, behind=-9)
    v.mass(left, 125, (0.26, 0.28, 0.38), 0.9, (0, 0.05, 0.06), behind=-9, taper=(1.3, 0.35))
    v.mass([v.place(-0.4, 3.18, 0.58), v.place(-1.2 * far, 3.1, 0.64)], 55, (0.26, 0.24, 0.22), 0.9, taper=(1.2, 0.3))
    v.mass(right, 90, (0.26, 0.26, 0.36), 0.9, (0, 0.05, 0.06), taper=(1.3, 0.22))
    for x, long in ((-1.1 * far, 0.35), (-0.45, 0.7), (0.05, 0.85), (0.4, 0.5), (0.85 * near, 0.65), (1.25 * near, 0.3)):
        v.shoot((x, 3.05, 0.76), (v.rng.normal(0, 0.2), 0.7, 0.3), long * (0.8 + 0.4 * v.rng.random()), 0.75)
    for x, way in ((-0.9 * far, -0.6), (-0.1, 0.3), (0.65 * near, 0.7)):
        v.shoot((x, 3.35, 0.5), (way, 2.3, 0.8), 0.45 + 0.3 * v.rng.random(), 0.8)
    return v


def spill_vine():
    """Lies along a rail or a beam of a little over two meters and hangs over its front."""
    v = Vine(37)
    line = v.stem([(-1.1, 0.03, 0.02), (-0.5, 0.07, 0.05), (0.1, 0.04, 0.02), (0.6, 0.08, 0.05), (1.1, 0.04, 0.02)], 0.014, 0.008)
    v.mass([line[0], *line, line[-1]], 150, (0.22, 0.24, 0.26), 0.8, (0, 0.06, 0.04), behind=-0.3)
    v.mass(line, 60, (0.2, 0.2, 0.14), 0.75, (0, -0.16, 0.2), 0.15)
    for x in (-0.95, -0.6, -0.2, 0.15, 0.5, 0.95):
        v.shoot((x, 0.05, 0.2), (v.rng.normal(0, 0.2), 0.7, 0.3), 0.3 + 0.5 * v.rng.random(), 0.75)
    return v


def bush_vine(seed, flowers):
    """Stands free, as wide as it is high, on several stems from one root."""
    v = Vine(seed, (0, 0.4, 0), card=0.6 * CARD)
    ends = []
    for k in range(7):
        a = k / 7 * math.tau + v.rng.normal(0, 0.2)
        r = 0.42 + 0.15 * v.rng.random()
        line = v.stem([(math.cos(a) * 0.07, -0.1, math.sin(a) * 0.07), (math.cos(a) * 0.16, 0.45, math.sin(a) * 0.16),
                       (math.cos(a) * r, 1.0 + 0.2 * v.rng.random(), math.sin(a) * r)], 0.026, 0.012)
        ends.append(line)
    for line in ends:
        v.mass(line[len(line) // 3:], 135, (0.4, 0.34, 0.4), flowers, behind=-9)
    v.mass([at(0, 0.8, 0), at(0, 1.3, 0)], 190, (0.46, 0.36, 0.46), flowers, behind=-9)
    for k in range(9):
        a = k / 9 * math.tau
        v.shoot((math.cos(a) * 0.6, 1.2, math.sin(a) * 0.6), (math.cos(a) * 0.6, 0.9, math.sin(a) * 0.6), 0.5, flowers)
    return v


def petals(rng, mat):
    """Petals and a few dry leaves that lie on level ground before a climber's foot, each curled a little."""
    b = Builder()
    for _ in range(130):
        [x, z] = [rng.normal(0, 0.75), 0.12 + abs(rng.normal(0, 0.5))]
        a = rng.random() * math.tau
        size = 0.034 + 0.02 * rng.random()
        k = int(rng.integers(4)) if rng.random() < 0.35 else int(rng.integers(3))
        [u, v] = [0.5 + (k % 2) * 0.25, 0.5 + (k // 2) * 0.25]
        [cx, cz] = [math.cos(a) * size, math.sin(a) * size]
        tip = 0.006 + 0.016 * rng.random()
        tone = 0.6 + 0.4 * rng.random()
        ids = [b.vertex(at(x + p * cx - q * cz, 0.004 + (tip if q > 0 else 0), z + p * cz + q * cx),
                        (u + 0.125 + p * 0.12, v + 0.125 + q * 0.12), (tone, tone * 0.97, tone * 0.94), (0, 0, 1))
               for p, q in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        b.face(*reversed(ids))
    return b.build('vine-petals', mat)


def main():
    out, _ = arguments('island-vines.py')
    raw = os.path.abspath(sys.argv[sys.argv.index('--raw') + 1])
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    rng = np.random.default_rng(SEED)
    green = scan_leaves(os.path.join(raw, 'LeafSet023'), True)
    veined = scan_leaves(os.path.join(raw, 'LeafSet018'), False)
    images = {
        'green': [tinted(leaf, GREEN * (0.85 + 0.06 * k), 1.5, f'green-{k}') for k, leaf in enumerate(green)],
        'dry': [tinted(leaf, DRY, 1.4, f'dry-{k}') for k, leaf in enumerate(veined)],
        'petal': [tinted(leaf, PINK * (0.85 + 0.15 * k), 1.25, f'petal-{k}') for k, leaf in enumerate(veined)],
    }
    color, facing = pictures([spray(rng, 0, 62), spray(rng, 9, 46), spray(rng, 26, 30), singles(rng)], images)
    leaf_mat = material('vine-leaves', packed('vine-leaves-color', color, False),
                        packed('vine-leaves-normal', facing, True), cutout=True, roughness=0.6)
    bark = pixels_of(os.path.join(raw, 'jolcham_oak_bark_01', 'color.jpg'))[::4, ::4]
    bark_mat = material('vine-wood', packed('vine-wood-color', bark, False), roughness=0.9)

    everything, levels = [petals(rng, leaf_mat)], {}
    for form, vine in (
            ('wall-a', wall_vine(11, 1, (1.0, 0.9), 1.0, True)), ('wall-b', wall_vine(12, -1, (0.8, 1.05), 1.35, False)),
            ('eaves-a', eaves_vine(23, 1, (1.0, 0.7), 0.95, 0.9)), ('eaves-b', eaves_vine(24, -1, (0.75, 0.95), 1.3, 0.3)),
            ('spill', spill_vine()), ('bush', bush_vine(53, 0.75)), ('shrub', bush_vine(71, 0))):
        for k, (share, grow) in enumerate(LEVELS):
            end = '' if k == 0 else f'-{k}'
            everything.append(vine.leaves(share, grow, 2 if k == 0 else 1, leaf_mat, f'vine-{form}-leaves{end}'))
            everything.append(vine.wood(k, bark_mat, f'vine-{form}-wood{end}'))
        levels[f'vine-{form}-leaves'], levels[f'vine-{form}-wood'] = LEAF_ERRORS, WOOD_ERRORS
        print(f'ISLAND-VINES {form}: {len(vine.cards)} cards')
    for name, pixels in (('color', color), ('normal', facing)):
        shot = packed(f'check-{name}', pixels, name == 'normal')
        shot.filepath_raw = os.path.join(out, f'vines-{name}.png')
        shot.save()
    rounded(everything)
    export(os.path.join(out, 'vines.glb'), everything, {'vine-leaves'}, levels)


main()
