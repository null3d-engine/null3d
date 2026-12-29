# Builds the island showcase scene's harbour and beach props in Blender: a sailing yacht, an open
# fishing boat, five boulders, a beach parasol, a sun lounger and a harbour bench. Everything comes
# from this script and a fixed seed: the forms and every texture, which numpy paints. Nothing is
# downloaded.
#
#   blender --background --factory-startup \
#     --python tools/samples/blender/island-props.py -- <output folder> [--preview <folder>]
#
# `bun tools/samples/blender/island-props.ts <folder>` runs it and optimizes the file for the scene.
#
# It writes one binary glTF file, `props.glb`, with a node for each material of each prop. The yacht,
# the fishing boat and the five boulders carry two lower levels of detail (MSFT_lod); the small
# props do not need any. The scene draws each node as an instance batch over its copies, so the
# harbour's many boats and the coast's thousands of stones cost a few draw calls.
#
# Coordinates are the showcase scene's own: x across, y up and z toward a boat's bow or a bench's
# front, in meters. A boat's origin is its waterline, so its hull reaches below y = 0 as the scene's
# code-built boats do, and every other prop's origin is its ground point. `common.py` turns them
# into Blender's axes as it builds, where a model's front faces -y, which glTF exports as +z.
#
# Every texture is painted here: white gelcoat, golden teak planks, woven canvas, brushed metal,
# dark glazing and weathered stone. Vertex colors carry the paint, the interior shade and the
# stone's tone, which the glTF material multiplies into the texture.

import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Vector, noise
from mathutils.kdtree import KDTree

# The shared module loads from beside this script, and leaves no bytecode cache in the repository.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import (  # noqa: E402
    Builder, arguments, at_distance, export, fbm, frame_of, half, image, link, material, normal_map,
    occlusion_of, orm, smoothstep, stage, value_noise,
)

SEED = 20261123

SKY = (0.42, 0.56, 0.80)

TAU = math.tau

# ---------------------------------------------------------------------------------------------
# Painting
# ---------------------------------------------------------------------------------------------


def gelcoat_texture(size, rng):
    """White boat paint: a warm near-white with a fine orange-peel mottle and a few pale scuffs."""
    base = np.array([0.955, 0.958, 0.95])
    broad = fbm(size, size, 4, 4, rng, 4)
    peel = fbm(size, size, 48, 48, rng, 3)
    grain = value_noise(size, size, 128, 128, rng)
    scuff = smoothstep(0.74, 0.96, fbm(size, size, 18, 18, rng, 3))
    shade = 1.0 + 0.018 * (broad - 0.5) + 0.012 * (peel - 0.5) + 0.008 * (grain - 0.5)
    shade = shade * (1 - 0.05 * scuff)
    return np.clip(base[None, None, :] * shade[..., None], 0, 1)


def teak_texture(size, rng):
    """Golden teak boards: long planks along v, dark caulk seams, grain and a little sun bleach."""
    planks = 6
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    width = size / planks
    u = (xx % width) / width
    seam = smoothstep(0.0, 0.035, u) * smoothstep(1.0, 0.965, u)
    tone = rng.uniform(0.85, 1.12, planks)[(xx // width).astype(int) % planks]
    # The grain's lines run along the boards and drift a little to the side on their way.
    grain = 0.5 + 0.5 * np.sin(xx * 0.62 + np.sin(yy * TAU / size + fbm(size, size, 6, 3, rng, 2) * 5.0) * 1.6)
    bleach = smoothstep(0.6, 0.95, fbm(size, size, 6, 6, rng, 3))
    colour = np.array([0.47, 0.29, 0.13])[None, None, :] * tone[..., None]
    colour = colour * (0.78 + 0.22 * grain[..., None])
    colour = colour * (0.5 + 0.5 * seam[..., None])
    colour = colour * (1 - 0.18 * bleach[..., None])
    return np.clip(colour, 0, 1)


def canvas_texture(size, rng):
    """Woven canvas: a near-white cloth with a fine weave, soft folds and a few stains."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    weave = 0.5 + 0.25 * (np.sin(xx * 1.9) + np.sin(yy * 1.9))
    shade_fold = fbm(size, size, 5, 5, rng, 4)
    stain = smoothstep(0.7, 0.94, fbm(size, size, 9, 9, rng, 3))
    tone = 0.94 + 0.035 * (weave - 0.5) + 0.04 * (shade_fold - 0.5) - 0.06 * stain
    colour = np.array([0.95, 0.94, 0.9])[None, None, :] * tone[..., None]
    return np.clip(colour, 0, 1)


def awning_texture(size, rng):
    """
    A parasol's cloth over two of its panels: across them runs u, and v runs from the hub to the hem.
    A doubled seam with its stitches lies along each rib and over the hem. The sun has bleached the
    panels' open middles, and rain, sand and hands have left stains, the most near the hem.
    Returns the color and the height.
    """
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32) / size
    panel = (xx * 2) % 1.0
    # The distance to the nearest rib, in meters on a panel that is wide at the hem and ends at the hub.
    rib = np.minimum(panel, 1 - panel) * 1.12 * np.maximum(yy, 0.05)
    seam = smoothstep(0.017, 0.012, rib) + (smoothstep(0.012, 0.007, np.abs(yy - AWNING_HEM)))
    seam = np.clip(seam + smoothstep(0.975, 0.985, yy), 0, 1)
    stitch = smoothstep(0.0035, 0.001, np.abs(rib - 0.0105)) * (np.sin(yy * size * 1.05) > -0.2)
    thread = np.repeat(rng.random((size, 1)), size, 1) + np.repeat(rng.random((1, size)), size, 0) - 1
    weave = np.sin(xx * size * math.pi / 2) * np.sin(yy * size * math.pi / 2)
    fold = fbm(size, size, 3, 14, rng, 4) - 0.5
    open_ = smoothstep(0.0, 0.3, rib) * smoothstep(0.05, 0.4, yy) * (1 - 0.6 * smoothstep(0.8, 1.0, yy))
    blotch = fbm(size, size, 3, 3, rng, 3)
    # A dried puddle is a little darker, the most toward its edge.
    ring = smoothstep(0.6, 0.64, blotch) * (1 - 0.6 * smoothstep(0.64, 0.74, blotch))
    grime = smoothstep(0.35, 0.75, fbm(size, size, 9, 5, rng, 4)) * smoothstep(0.62, 1.0, yy)
    dirt = np.clip(0.32 * ring + grime + 0.5 * smoothstep(0.14, 0.02, yy), 0, 1)
    tone = 0.84 + 0.11 * open_ + 0.05 * thread + 0.02 * weave + 0.06 * fold - 0.09 * seam - 0.12 * stitch
    color = np.array([1.0, 0.99, 0.96])[None, None] * tone[..., None]
    color = color * (1 - 0.22 * dirt[..., None] * np.array([0.8, 1.0, 1.35])[None, None])
    height = 0.5 + 0.3 * fold + 0.05 * weave + 0.05 * thread + 0.12 * seam - 0.08 * stitch
    return np.clip(color, 0, 1), np.clip(height, 0, 1)


def metal_texture(size, rng):
    """Brushed aluminium: a cool grey with fine streaks along v and slight clouding."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    streak = value_noise(size, size, 256, 6, rng)
    cloud = fbm(size, size, 6, 6, rng, 3)
    shade = 0.9 + 0.1 * (streak - 0.5) + 0.05 * (cloud - 0.5)
    colour = np.array([0.6, 0.62, 0.65])[None, None, :] * shade[..., None]
    return np.clip(colour, 0, 1)


def glazing_texture(size, rng):
    """Old boat glass: near black with a few bright streaks and a little grime."""
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    streak = smoothstep(
        0.3, 0.8, np.sin((xx * 0.9 + yy * 0.25) / size * 8 + fbm(size, size, 8, 8, rng, 2) * 6)
    )
    grime = fbm(size, size, 24, 24, rng, 3)
    colour = np.array([0.03, 0.04, 0.055])[None, None, :] * (1 + 3.0 * streak[..., None])
    return np.clip(colour * (0.85 + 0.3 * grime[..., None]), 0, 1)


def stone_texture(size, rng):
    """Weathered sea stone: broad tones, dark cracks, a fine grain and a little pale lichen."""
    broad = fbm(size, size, 4, 4, rng, 6)
    # A crack opens in some places and closes in others, so no line runs on over the whole stone.
    open_here = smoothstep(0.5, 0.72, fbm(size, size, 5, 5, rng, 3))
    cracks = open_here * (1 - smoothstep(0.0, 0.05, np.abs(fbm(size, size, 6, 6, rng, 4) - 0.5)))
    pits = smoothstep(0.62, 0.8, fbm(size, size, 34, 34, rng, 3))
    chips = fbm(size, size, 14, 14, rng, 4)
    grain = value_noise(size, size, 256, 256, rng)
    height = broad * 1.4 + chips * 0.55 - cracks * 0.2 - pits * 0.28 + grain * 0.08
    tone = 0.27 + 0.26 * broad + 0.16 * chips - 0.03 * cracks - 0.1 * pits + 0.06 * grain
    warm = fbm(size, size, 3, 3, rng, 3)
    colour = np.dstack([
        tone * (0.80 + 0.20 * warm),
        tone * (0.76 + 0.14 * warm),
        tone * (0.68 + 0.08 * warm),
    ])
    lichen = smoothstep(0.76, 0.95, fbm(size, size, 7, 7, rng, 3))
    pale = np.dstack([tone * 1.02, tone * 1.04, tone * 0.86])
    colour = colour * (1 - 0.3 * lichen[..., None]) + pale * (0.3 * lichen[..., None])
    rough = 0.8 + 0.15 * (1 - broad) + 0.1 * lichen
    return np.clip(colour, 0, 1), height, np.clip(rough, 0, 1)


def make_materials(rng):
    """The materials that the props share, each with the maps it needs."""
    stone_colour, stone_height, stone_rough = stone_texture(512, rng)
    awning, awning_height = awning_texture(512, rng)
    return {
        'gelcoat': material(
            'props-gelcoat', image('props-gelcoat', gelcoat_texture(256, rng)), roughness=1.0
        ),
        'teak': material('props-teak', image('props-teak', teak_texture(256, rng)), roughness=1.0),
        'canvas': material(
            'props-canvas', image('props-canvas', canvas_texture(256, rng)), roughness=0.92
        ),
        'awning': material(
            'props-awning', image('props-awning', awning),
            image('props-awning-normal', half(normal_map(awning_height, 1.6)), 'Non-Color'), roughness=0.92
        ),
        'metal': material(
            'props-metal', image('props-metal', metal_texture(256, rng)), roughness=0.42
        ),
        'glass': material(
            'props-glass', image('props-glass', glazing_texture(128, rng)), roughness=0.12
        ),
        'stone': material(
            'props-stone',
            image('props-stone', stone_colour),
            image('props-stone-normal', half(normal_map(stone_height, 2.2)), 'Non-Color'),
            image('props-stone-orm', half(orm(occlusion_of(stone_height, 8), stone_rough)),
                  'Non-Color'),
            roughness=1.0,
        ),
    }


# ---------------------------------------------------------------------------------------------
# Shapes
# ---------------------------------------------------------------------------------------------

WHITE = (1.0, 1.0, 1.0)
# How far down a parasol's cloth picture its hem starts, as a share of the picture.
AWNING_HEM = 0.9
DECK = (0.92, 0.9, 0.86)
INTERIOR = (0.62, 0.6, 0.56)
NAVY = (0.05, 0.11, 0.24)
RUBBER = (0.1, 0.1, 0.11)


def _sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def _cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def _unit(v):
    length = math.sqrt(_dot(v, v)) or 1.0
    return (v[0] / length, v[1] / length, v[2] / length)


def _average(points):
    n = len(points)
    return (
        sum(p[0] for p in points) / n,
        sum(p[1] for p in points) / n,
        sum(p[2] for p in points) / n,
    )


class Geo:
    """Faces of one material, in the scene's coordinates, drawn into a Builder in Blender's axes."""

    def __init__(self, sway=False):
        """`sway` true gives each vertex a weight and a phase, for a cloth that the wind moves."""
        self.builder = Builder(sway=sway)

    def vertex(self, p, uv, color, normal, sway=(0.0, 0.0)):
        return self.builder.vertex(
            (p[0], -p[2], p[1]), uv, color, (normal[0], -normal[2], normal[1]), sway
        )

    def face(self, points, color, tile=1.0, normal=None, uvs=None, normals=None, shade=1.0, sways=None):
        """
        A face, counter-clockwise seen from outside. A given `normal` also turns the points' order
        right, so a caller may name them in any order, and the normals with them. Its texture
        coordinates run in meters along the face's own plane unless `uvs` gives them.
        """
        if len(points) < 3:
            return None
        turned = _cross(_sub(points[1], points[0]), _sub(points[2], points[0]))
        if normal is not None and _dot(turned, normal) < 0:
            points = tuple(reversed(points))
            uvs = None if uvs is None else list(reversed(uvs))
            normals = None if normals is None else list(reversed(normals))
            sways = None if sways is None else list(reversed(sways))
        n = normal or (_average(normals) if normals else _unit(turned))
        n = _unit(n)
        if abs(n[0]) >= abs(n[1]) and abs(n[0]) >= abs(n[2]):
            u_axis, v_axis = (0, 0, 1), (0, 1, 0)
        elif abs(n[1]) >= abs(n[2]):
            u_axis, v_axis = (1, 0, 0), (0, 0, 1)
        else:
            u_axis, v_axis = (1, 0, 0), (0, 1, 0)
        ids = []
        for k, p in enumerate(points):
            uv = uvs[k] if uvs is not None else (_dot(p, u_axis) / tile, _dot(p, v_axis) / tile)
            corner = tuple(c * shade for c in color)
            ids.append(self.vertex(p, uv, corner, normals[k] if normals else n, sways[k] if sways else (0.0, 0.0)))
        self.builder.face(*ids)
        return n

    def box(self, x0, y0, z0, x1, y1, z1, color, tile=1.0, top=True, bottom=False):
        """The box's faces, outward; `top` and `bottom` may leave a lid off."""
        if top:
            self.face([(x0, y1, z1), (x1, y1, z1), (x1, y1, z0), (x0, y1, z0)], color, tile, (0, 1, 0))
        if bottom:
            self.face([(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)], color, tile, (0, -1, 0))
        self.face([(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], color, tile, (0, 0, 1))
        self.face([(x1, y0, z0), (x0, y0, z0), (x0, y1, z0), (x1, y1, z0)], color, tile, (0, 0, -1))
        self.face([(x1, y0, z1), (x1, y0, z0), (x1, y1, z0), (x1, y1, z1)], color, tile, (1, 0, 0))
        self.face([(x0, y0, z0), (x0, y0, z1), (x0, y1, z1), (x0, y1, z0)], color, tile, (-1, 0, 0))


def face_out(geo, points, centre, color, tile=1.0, shade=1.0):
    """A face whose normal points away from `centre`, whatever order the points come in."""
    middle = _average(points)
    n = _unit(_cross(_sub(points[1], points[0]), _sub(points[2], points[0])))
    if _dot(n, _sub(middle, centre)) < 0:
        points = list(reversed(points))
    return geo.face(points, color, tile, shade=shade)


def smooth_normals(rings):
    """The outward normal at each point of a loft, from the tangents along and around it."""
    out = []
    for i, ring in enumerate(rings):
        before = rings[max(0, i - 1)]
        after = rings[min(len(rings) - 1, i + 1)]
        row = []
        for j, p in enumerate(ring):
            along = after[j] - before[j]
            around = ring[min(j + 1, len(ring) - 1)] - ring[max(j - 1, 0)]
            row.append(_unit(_cross(tuple(around), tuple(along))))
        out.append(row)
    return out


def end_cap(geo, ring, inside, top_mid, color, tile=1.2):
    """
    A hull's end closes as a fan from the middle of its section, so its concave bilges leave no gap,
    and one more triangle closes the deck's camber above the section's straight top edge. The fan
    covers the edge that closes the section across its top, which is part of the outline too.
    """
    centre = Vector(_average(ring))
    for j in range(len(ring)):
        face_out(geo, [ring[j], ring[(j + 1) % len(ring)], centre], inside, color, tile)
    if top_mid is not None:
        face_out(geo, [ring[0], top_mid, ring[-1]], inside, color, tile)


def tube(geo, points, radii, sides, color, tile=1.0, caps=(True, True)):
    """A tube along points, with rings that turn with the path and smooth radial normals."""
    points = [Vector(p) for p in points]
    side, _ = frame_of(points[1] - points[0])
    rings, normals = [], []
    for i, p in enumerate(points):
        ahead = points[min(i + 1, len(points) - 1)] - points[max(i - 1, 0)]
        d = ahead.normalized()
        side = side - d * side.dot(d)
        side = side.normalized() if side.length > 1e-6 else frame_of(d)[0]
        up = d.cross(side).normalized()
        ring, row = [], []
        for j in range(sides):
            a = TAU * j / sides
            radial = side * math.cos(a) + up * math.sin(a)
            ring.append(p + radial * radii[i])
            row.append(tuple(radial))
        rings.append(ring)
        normals.append(row)
    for i in range(len(rings) - 1):
        for j in range(sides):
            k = (j + 1) % sides
            pts = [rings[i][j], rings[i][k], rings[i + 1][k], rings[i + 1][j]]
            norm = _average([normals[i][j], normals[i][k], normals[i + 1][k], normals[i + 1][j]])
            geo.face(pts, color, tile, normal=norm, normals=[
                normals[i][j], normals[i][k], normals[i + 1][k], normals[i + 1][j]
            ])
    if caps[0]:
        d = (points[0] - points[1]).normalized()
        for j in range(1, sides - 1):
            geo.face([rings[0][0], rings[0][j], rings[0][j + 1]], color, tile, normal=tuple(d))
    if caps[1]:
        d = (points[-1] - points[-2]).normalized()
        for j in range(1, sides - 1):
            geo.face([rings[-1][0], rings[-1][j], rings[-1][j + 1]], color, tile, normal=tuple(d))


def slab(geo, corners, thickness, color, tile=1.0):
    """A thin box whose mid-plane is the quad `corners`, wound around it."""
    n = _unit(_cross(_sub(corners[1], corners[0]), _sub(corners[2], corners[0])))
    up = [Vector(c) + Vector(n) * (thickness / 2) for c in corners]
    down = [Vector(c) - Vector(n) * (thickness / 2) for c in corners]
    centre = Vector(_average(corners))
    geo.face([tuple(p) for p in up], color, tile, normal=n)
    geo.face([tuple(p) for p in reversed(down)], color, tile, normal=tuple(-Vector(n)))
    for k in range(4):
        j = (k + 1) % 4
        face_out(geo, [tuple(up[k]), tuple(up[j]), tuple(down[j]), tuple(down[k])],
                 tuple(centre), color, tile)


# ---------------------------------------------------------------------------------------------
# The sailing yacht
# ---------------------------------------------------------------------------------------------

# Each station is its place along z, its half beam at the sheer, its sheer height, its waterline
# height and its keel. The sheer rises toward the bow, and the hull tapers to the stem.
YACHT_STATIONS = (
    (-4.60, 1.22, 0.94, 0.02, -0.26),
    (-3.70, 1.40, 1.00, 0.00, -0.36),
    (-2.60, 1.58, 1.04, 0.00, -0.42),
    (-1.20, 1.70, 1.06, 0.00, -0.44),
    (0.40, 1.68, 1.08, 0.00, -0.44),
    (1.90, 1.52, 1.12, 0.00, -0.40),
    (3.10, 1.22, 1.20, 0.04, -0.30),
    (4.00, 0.86, 1.28, 0.10, -0.12),
    (4.60, 0.44, 1.36, 0.20, 0.10),
    (5.00, 0.08, 1.44, 0.36, 0.36),
)


def yacht_hull(model, detail):
    """A round-bilge hull with a boot stripe, a cambered deck, a coachroof and dark glazing."""
    hull = model.shape('hull', 'gelcoat')
    deck = model.shape('deck', 'teak')
    cabin = model.shape('cabin', 'gelcoat')
    glass = model.shape('glass', 'glass')
    stations = {
        0: YACHT_STATIONS,
        1: tuple(YACHT_STATIONS[i] for i in (0, 2, 4, 6, 8, 9)),
        2: tuple(YACHT_STATIONS[i] for i in (0, 3, 6, 9)),
    }[detail]
    fine = detail == 0
    rings = []
    for z, w, sheer, waterline, keel in stations:
        if fine:
            entries = (
                (sheer, 1.0, 'top'),
                (sheer - 0.14, 0.988, 'top'),
                (waterline + 0.30, 0.968, 'top'),
                (waterline + 0.16, 0.958, 'stripe'),
                (waterline + 0.06, 0.944, 'stripe'),
                (keel + 0.28, 0.62, 'bottom'),
                (keel, 0.0, 'bottom'),
            )
        else:
            entries = (
                (sheer, 1.0, 'top'),
                (waterline + 0.18, 0.96, 'top'),
                (keel + 0.30, 0.60, 'bottom'),
                (keel, 0.0, 'bottom'),
            )
        port = [Vector((-w * share, y, z)) for y, share, _ in entries]
        starboard = [Vector((w * share, y, z)) for y, share, _ in reversed(entries[:-1])]
        rings.append(port + starboard)
    normals = smooth_normals(rings)
    bands = len(rings[0]) - 1
    stripes = {3, 8} if fine else set()
    for i in range(len(rings) - 1):
        for j in range(bands):
            colour = NAVY if j in stripes else WHITE
            pts = [rings[i][j], rings[i][j + 1], rings[i + 1][j + 1], rings[i + 1][j]]
            norm = _average([normals[i][j], normals[i][j + 1], normals[i + 1][j + 1], normals[i + 1][j]])
            hull.face(pts, colour, 1.2, normal=norm, normals=[
                normals[i][j], normals[i][j + 1], normals[i + 1][j + 1], normals[i + 1][j]
            ])
    # The transom closes the stern, and the stem closes the bow.
    stern = rings[0]
    z0 = stations[0][0]
    end_cap(hull, stern, (0, stations[0][2], z0 + 1),
            Vector((0, stations[0][2] + 0.05, z0)), WHITE)
    bow = rings[-1]
    z1 = stations[-1][0]
    end_cap(hull, bow, (0, stations[-1][2], z1 - 1),
            Vector((0, stations[-1][2] + 0.05, z1)), WHITE)
    # The deck spans the sheer line, cambered a little across.
    for i in range(len(stations) - 1):
        z_a, _, sheer_a, _, _ = stations[i]
        z_b, _, sheer_b, _, _ = stations[i + 1]
        a0, a1 = rings[i][0], rings[i][-1]
        b0, b1 = rings[i + 1][0], rings[i + 1][-1]
        ca = Vector((0, sheer_a + 0.05, z_a))
        cb = Vector((0, sheer_b + 0.05, z_b))
        deck.face([a0, b0, cb, ca], DECK, 1.0, normal=(0, 1, 0))
        deck.face([ca, cb, b1, a1], DECK, 1.0, normal=(0, 1, 0))
        # A teak rail caps the seam between the deck and the hull, so no level shows a gap there.
        for (p, q, s) in ((a0, b0, -1), (a1, b1, 1)):
            out, up, down = Vector((s * 0.025, 0, 0)), Vector((0, 0.035, 0)), Vector((0, -0.08, 0))
            inner = Vector((-s * 0.05, 0, 0))
            deck.face([p + out + down, q + out + down, q + out + up, p + out + up], DECK, 1.0, normal=(s, 0, 0))
            deck.face([p + out + up, q + out + up, q + inner + up, p + inner + up], DECK, 1.0, normal=(0, 1, 0))
    # The coachroof: a box on the deck with raked sides and a raked windscreen. Its foot lies just
    # under the deck, so no slit shows along the join.
    base = [Vector((-1.02, 0.98, -2.95)), Vector((1.02, 0.98, -2.95)),
            Vector((1.02, 0.98, 1.50)), Vector((-1.02, 0.98, 1.50))]
    top = [Vector((-0.86, 1.52, -2.80)), Vector((0.86, 1.52, -2.80)),
           Vector((0.86, 1.52, 0.95)), Vector((-0.86, 1.52, 0.95))]
    roof_centre = (0.0, 1.3, -0.7)
    cabin.face([tuple(p) for p in top], WHITE, 1.0, normal=(0, 1, 0))
    for k in range(4):
        j = (k + 1) % 4
        face_out(cabin, [tuple(base[k]), tuple(base[j]), tuple(top[j]), tuple(top[k])],
                 roof_centre, WHITE, 1.0)
    if detail <= 1:
        def side_x(y):
            return 1.02 - (y - 0.98) * (0.16 / 0.54)

        for side in (-1, 1):
            glass.face([
                (side * (side_x(1.14) + 0.012), 1.14, -2.55),
                (side * (side_x(1.14) + 0.012), 1.14, 0.30),
                (side * (side_x(1.36) + 0.012), 1.36, 0.30),
                (side * (side_x(1.36) + 0.012), 1.36, -2.55),
            ], WHITE, 1.0, normal=(side, 0, 0))
        if detail == 0:
            # The windscreen lies on the raked front, between the two side strips.
            glass.face([
                (-0.70, 1.16, 1.327), (0.70, 1.16, 1.327),
                (0.70, 1.40, 1.082), (-0.70, 1.40, 1.082),
            ], WHITE, 1.0, normal=(0, 0.4, 0.92))


def yacht_rig(model, detail):
    """The mast and the boom in brushed metal, the thin stays that hold them, and a furled mainsail."""
    rig = model.shape('rig', 'metal')
    # The sketch draws the stays with a material of its own, which knows their radius.
    wires = model.shape('stays', 'metal')
    sail = model.shape('sail', 'canvas')
    masthead = (0, 12.1, 0.74)
    tube(rig, [(0, 1.50, 0.90), (0, 7.0, 0.82), masthead],
         [0.075, 0.05, 0.035], 6 if detail == 0 else 4, WHITE, 0.6)
    tube(rig, [(0, 2.12, 0.82), (0, 2.12, -3.25)], [0.06, 0.05], 5, WHITE, 0.6)
    stays = [
        (masthead, (0, 1.55, 4.96)),      # the forestay
        (masthead, (0, 1.00, -4.55)),     # the backstay
    ]
    if detail <= 1:
        stays += [
            (masthead, (1.02, 1.12, 0.35)),
            (masthead, (-1.02, 1.12, 0.35)),
        ]
    if detail == 0:
        stays += [
            ((0, 6.6, 0.8), (1.05, 1.12, -1.6)),
            ((0, 6.6, 0.8), (-1.05, 1.12, -1.6)),
        ]
    for a, b in stays:
        tube(wires, [a, b], [0.012, 0.012], 3, WHITE, 0.4, caps=(False, False))
    if detail <= 1:
        # The mainsail furls along the boom, thickest at its foot.
        if detail == 0:
            tube(sail, [(0, 2.28, -3.02), (0, 2.28, -1.2), (0, 2.28, 0.72)],
                 [0.08, 0.16, 0.09], 5, WHITE, 0.8)
        else:
            tube(sail, [(0, 2.28, -3.0), (0, 2.28, 0.7)], [0.11, 0.09], 4, WHITE, 0.8)


def yacht(model, detail):
    """An eight to ten meter sailing yacht at anchor, its bow toward +z and its waterline at y = 0."""
    yacht_hull(model, detail)
    yacht_rig(model, detail)


# ---------------------------------------------------------------------------------------------
# The open fishing boat
# ---------------------------------------------------------------------------------------------

SKIFF_STATIONS = (
    (-2.40, 0.76, 0.62, -0.14),
    (-1.40, 0.84, 0.64, -0.19),
    (-0.20, 0.86, 0.66, -0.21),
    (1.00, 0.76, 0.70, -0.19),
    (1.90, 0.50, 0.76, -0.10),
    (2.55, 0.16, 0.84, 0.16),
)


def skiff_hull(model, detail):
    """A small open boat: a painted shell with a dark inside, floorboards, thwarts and a gunwale."""
    hull = model.shape('hull', 'gelcoat')
    wood = model.shape('wood', 'teak')
    stations = {
        0: SKIFF_STATIONS,
        1: tuple(SKIFF_STATIONS[i] for i in (0, 2, 3, 4, 5)),
        2: tuple(SKIFF_STATIONS[i] for i in (0, 2, 4, 5)),
    }[detail]
    fine = detail == 0
    rings = []
    for z, w, top, keel in stations:
        if fine:
            entries = ((top, 1.0), (top - 0.30, 0.94), (keel + 0.16, 0.62), (keel, 0.0))
        else:
            entries = ((top, 1.0), (keel + 0.18, 0.66), (keel, 0.0))
        port = [Vector((-w * share, y, z)) for y, share in entries]
        starboard = [Vector((w * share, y, z)) for y, share in reversed(entries[:-1])]
        rings.append(port + starboard)
    normals = smooth_normals(rings)
    bands = len(rings[0]) - 1
    for i in range(len(rings) - 1):
        for j in range(bands):
            pts = [rings[i][j], rings[i][j + 1], rings[i + 1][j + 1], rings[i + 1][j]]
            norm = _average([normals[i][j], normals[i][j + 1], normals[i + 1][j + 1], normals[i + 1][j]])
            hull.face(pts, WHITE, 1.0, normal=norm, normals=[
                normals[i][j], normals[i][j + 1], normals[i + 1][j + 1], normals[i + 1][j]
            ])
            # The inside of the open hull shows, so each face also draws a smaller reversed copy.
            axes = [(0, (stations[i][2] + stations[i][3]) / 2, stations[i][0]),
                    (0, (stations[i + 1][2] + stations[i + 1][3]) / 2, stations[i + 1][0])]
            inner = []
            for n, p in enumerate(pts):
                axis = Vector(axes[0] if n < 2 else axes[1])
                inward = axis - Vector(p)
                inner.append(tuple(Vector(p) + inward.normalized() * 0.035) if inward.length > 1e-4 else p)
            hull.face(list(reversed(inner)), INTERIOR, 1.0,
                      normal=tuple(-Vector(norm)), shade=1.0)
    z0 = stations[0][0]
    end_cap(hull, rings[0], (0, stations[0][2], z0 + 1), None, WHITE, 1.0)
    # The inside of the transom lies just forward of its outside, so both show from their own side.
    end_cap(hull, [Vector(p) + Vector((0, 0, 0.05)) for p in rings[0]],
            (0, stations[0][2], z0 - 1), None, INTERIOR, 1.0)
    z1 = stations[-1][0]
    end_cap(hull, rings[-1], (0, stations[-1][2], z1 - 1), None, WHITE, 1.0)
    # The gunwale caps the wall, and the floorboards lie over the inside.
    for i in range(len(rings) - 1):
        for j in (0, len(rings[0]) - 1):
            outer, inner = rings[i][j], rings[i + 1][j]
            inward = 0.06 if j == 0 else -0.06
            wood.face([outer, inner, (inner[0] + inward, inner[1] + 0.03, inner[2]),
                       (outer[0] + inward, outer[1] + 0.03, outer[2])],
                      WHITE, 0.8, normal=(0, 1, 0))
    wood.face([(-0.52, -0.02, -1.95), (0.52, -0.02, -1.95),
               (0.40, -0.02, 1.30), (-0.40, -0.02, 1.30)], WHITE, 0.8, normal=(0, 1, 0))
    # Thwarts across the boat at three places.
    for z, half in (((-1.55, 0.70), (-0.35, 0.78), (0.85, 0.66)) if detail == 0 else
                    (((-1.25, 0.73), (0.55, 0.72)) if detail == 1 else ((-0.3, 0.76),))):
        wood.box(-half, 0.30, z - 0.11, half, 0.35, z + 0.11, WHITE, 0.8, bottom=True)
    # The bow deck closes the fore part of the shell.
    wood.face([(-0.30, 0.76, 1.9), (0.30, 0.76, 1.9), (0.05, 0.86, 2.55),
               (-0.05, 0.86, 2.55)], WHITE, 0.8, normal=(0, 1, 0))


def skiff_engine(model, detail):
    """An outboard on the transom: its cowl, its shaft and its skeg."""
    engine = model.shape('engine', 'metal')
    engine.box(-0.15, 0.60, -2.66, 0.15, 0.92, -2.38, WHITE, 0.6, top=True, bottom=True)
    engine.box(-0.055, -0.24, -2.62, 0.055, 0.62, -2.48, RUBBER, 0.5, top=False, bottom=True)
    if detail == 0:
        engine.box(-0.09, -0.30, -2.68, 0.09, -0.22, -2.36, RUBBER, 0.5)
        engine.box(-0.02, -0.06, -2.56, 0.02, 0.02, -2.48, WHITE, 0.4, top=False, bottom=False)


def skiff(model, detail):
    """A four to six meter open fishing boat, its bow toward +z and its waterline at y = 0."""
    skiff_hull(model, detail)
    skiff_engine(model, detail)


# ---------------------------------------------------------------------------------------------
# The boulders
# ---------------------------------------------------------------------------------------------


# The triangles of a stone at each level of detail.
ROCK_TRIANGLES = (2200, 480, 110)
# The sides of the square of stone that the texture covers, in meters.
ROCK_TILE = 1.2


def broken_stone(seed, size, planes, blunt):
    """
    A stone that waves have worn, at full detail, as an object in the scene's axes, and the tone of
    each of its points. Planes cut a ball into broken faces. The soft minimum of their distances and
    the ball's own radius wears every edge and tip round, by more as `blunt` grows, and two sizes of
    noise roughen it. It fills the box of `size` exactly and stands on y = 0.
    """
    rng = np.random.default_rng(seed)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=6, radius=1)
    ways = np.array([v.co for v in bm.verts])
    normals = rng.normal(size=(planes, 3))
    normals /= np.linalg.norm(normals, axis=1)[:, None]
    # A level cut above and one below make the stone lie as a slab broken from its bed does.
    normals[0], normals[1] = (0.12, 0.98, -0.09), (0, -1, 0)
    depths = rng.uniform(0.5, 0.82, planes)
    facing = np.maximum(ways @ normals.T, 1e-3)
    # The ball stands a little inside the planes' corners, so no corner runs out to a point.
    reach = np.column_stack([depths / facing, np.full(len(ways), 0.98)])
    radius = -blunt * np.log(np.exp(-np.minimum(reach, 6) / blunt).sum(axis=1))
    offset = Vector(rng.uniform(-50, 50, 3))
    rough = np.array([
        0.07 * noise.fractal(Vector(w) * 1.7 + offset, 1.0, 2.0, 3)
        + 0.014 * noise.ridged_multi_fractal(Vector(w) * 4.5 + offset, 1.0, 2.0, 4, 1.0, 2.0)
        for w in ways
    ])
    points = ways * (radius + rough)[:, None]
    low, high = points.min(axis=0), points.max(axis=0)
    points = (points - low) / (high - low) * np.array(size)
    points -= np.array([size[0] / 2, 0, size[2] / 2])
    for v, co in zip(bm.verts, points):
        v.co = co
    mesh = bpy.data.meshes.new('stone-full')
    bm.to_mesh(mesh)
    links = np.array([[e.verts[0].index, e.verts[1].index] for e in bm.edges])
    bm.free()
    mesh.update()
    # Dirt lies in the hollows and the worn edges are paler: how far a point stands in or out from
    # the ground about it says which it is.
    away = np.array([v.normal for v in mesh.vertices])
    mean, count = points.copy(), np.ones(len(points))
    for _ in range(12):
        total = mean.copy()
        count[:] = 1
        for a, b in ((0, 1), (1, 0)):
            np.add.at(total, links[:, a], mean[links[:, b]])
            np.add.at(count, links[:, a], 1)
        mean = total / count[:, None]
    out = ((points - mean) * away).sum(axis=1)
    out = np.clip((out - np.median(out)) / (2 * out.std()), -1, 1)
    return bpy.data.objects.new('stone-full', mesh), 0.84 + np.where(out < 0, 0.34, 0.12) * out


def reduced(full, triangles):
    """The points and the triangles of a stone, cut down to about a number of triangles."""
    link(full)
    cut = full.modifiers.new('reduce', 'DECIMATE')
    cut.ratio = triangles / len(full.data.polygons)
    graph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(full.evaluated_get(graph))
    full.modifiers.remove(cut)
    bpy.context.scene.collection.objects.unlink(full)
    mesh.calc_loop_triangles()
    made = ([v.co.copy() for v in mesh.vertices], [tuple(t.vertices) for t in mesh.loop_triangles])
    bpy.data.meshes.remove(mesh)
    return made


def rock(model, detail, seed, size, planes, blunt):
    """
    An irregular stone whose origin is its lowest point, so a copy stands on the ground it is placed
    on. Every level takes its normals from the full stone, so the light runs smoothly over the faces
    of the plainer ones. The texture lies on each side from the way that the side faces.
    """
    stone = model.shape('stone', 'stone')
    full, tone = broken_stone(seed, size, planes, blunt)
    points, triangles = reduced(full, ROCK_TRIANGLES[detail])
    full.data.update()
    corners = KDTree(len(full.data.vertices))
    for k, v in enumerate(full.data.vertices):
        corners.insert(v.co, k)
    corners.balance()
    normals, tones = [], []
    for p in points:
        near = corners.find_n(p, 7)
        n = sum((full.data.vertices[k].normal for _, k, _ in near), Vector((0, 0, 0))).normalized()
        normals.append(tuple(n))
        # Broad patches of the stone are a little darker or paler than the rest.
        patch = 0.07 * noise.noise(p * 1.9 + Vector((seed, 0, 0)))
        tones.append(float(np.mean([tone[k] for _, k, _ in near])) + patch)
    made = {}
    for ids in triangles:
        # The smooth normals choose the side, so one rough face does not turn its texture alone.
        n = [sum(normals[k][axis] for k in ids) for axis in range(3)]
        side = max(range(3), key=lambda axis: abs(n[axis]))
        u, v = ((2, 1), (0, 2), (0, 1))[side]
        row = []
        for k in ids:
            if (k, side) not in made:
                p = points[k]
                made[k, side] = stone.vertex(
                    tuple(p), (p[u] / ROCK_TILE + side * 0.37, p[v] / ROCK_TILE), (tones[k],) * 3, normals[k]
                )
            row.append(made[k, side])
        stone.builder.face(*row)
    data = full.data
    bpy.data.objects.remove(full)
    bpy.data.meshes.remove(data)


def rock_a(model, detail):
    """A broad squat boulder."""
    rock(model, detail, 11, (2.4, 1.5, 1.95), 9, 0.05)


def rock_b(model, detail):
    """A long stone, worn at both ends."""
    rock(model, detail, 29, (2.75, 1.3, 1.75), 8, 0.06)


def rock_c(model, detail):
    """A tall block with a broken face."""
    rock(model, detail, 47, (1.85, 1.9, 1.9), 10, 0.045)


def rock_d(model, detail):
    """A low stone that the waves have rolled round."""
    rock(model, detail, 61, (2.5, 1.25, 2.1), 4, 0.2)


def rock_e(model, detail):
    """A blunt wedge."""
    rock(model, detail, 83, (2.05, 1.6, 2.3), 7, 0.055)


# ---------------------------------------------------------------------------------------------
# The small props
# ---------------------------------------------------------------------------------------------


def parasol(model, detail, striped=False):
    """
    A canvas beach parasol on a timber pole: the canvas hangs between eight ribs, over a hem that is
    cut in scallops, and a stretcher props each rib. The wind moves the hem most halfway between two
    ribs, and the ribs hold it still. `striped` puts every second panel in a part of its own, for a
    cloth of two colors.
    """
    pole = model.shape('pole', 'teak')
    canvas = model.shape('canvas', 'awning', True)
    other = model.shape('panel', 'awning', True) if striped else canvas
    ribs = 8
    steps = (6, 3, 1)[detail]
    across = ribs * steps
    hub = Vector((0, 2.60, 0))

    def slack(k):
        # Tight at a rib, and loosest halfway to the next one.
        return math.sin(math.pi * (k % steps) / steps)

    def at(k, share, drop=0.0):
        a = TAU * (k % across) / across
        r = 1.46 * share * (1 - 0.075 * slack(k))
        y = 2.60 - 0.55 * share ** 1.15 - 0.045 * slack(k) * share - drop
        return Vector((math.sin(a) * r, y, math.cos(a) * r))

    def hem(k):
        return 0.06 + 0.075 * slack(k)

    def hem_normal_at(k):
        # The hem hangs, so it faces out, and bows a little between its ribs.
        middle = (math.floor(k / steps) + 0.5) * steps
        a = TAU * (k + (0 if steps == 1 else 0.6 * (k - middle) / steps * steps / 3)) / across
        return _unit((math.sin(a), 0.12, math.cos(a)))

    def normal_at(k, share):
        # The slope of the cloth along and across it, so the light runs smoothly over a panel's sag.
        # Each panel keeps its own slope at its ribs, where the cloth bends over the wood.
        step = 0.25
        inner, outer = at(k, max(share - 0.1, 0.02)), at(k, share)
        a = TAU * k / across
        n = Vector((math.sin(a) * 0.38, 0.92, math.cos(a) * 0.38))
        run = outer - inner
        if run.length > 1e-6:
            side = Vector((math.cos(a), 0, -math.sin(a)))
            n = Vector(_unit(_cross(tuple(run), tuple(side))))
            n = n if n.y > 0 else -n
        middle = (math.floor(k / steps) + 0.5) * steps
        lean = 0.0 if steps == 1 else step * (k - middle) / steps * share
        return _unit(tuple(n - Vector((math.cos(a), 0, -math.sin(a))) * lean))

    def sheet(geo, k, shares, shade):
        """One step of a panel between two distances from the hub. It draws from both sides, and the sun shines through."""
        # The two edges of a panel are its ribs, so its picture starts at one and ends at the next.
        near, far = shares
        points, uvs, normals, sways = [], [], [], []
        first = k // steps
        for i, share, drop in ((k, near, 0), (k + 1, near, 0), (k + 1, far, 0), (k, far, 0)) if far <= 1 else (
            (k, 1, 0), (k + 1, 1, 0), (k + 1, 1, 1), (k, 1, 1)
        ):
            if share == 0 and i != k:
                continue
            u = 0.5 * ((first % 2) + (i - first * steps) / steps)
            loose = 0.0 if i % steps == 0 else slack(i)
            points.append(at(i, share, hem(i) if drop else 0.0) if share else hub)
            uvs.append((u if share else u + 0.25 / steps, 0.99 if drop else AWNING_HEM * share))
            # Within a panel the slope is read a little inside its edges.
            inside = min(max(i, first * steps + 0.001), (first + 1) * steps - 0.001)
            normals.append(hem_normal_at(inside) if far > 1 else normal_at(inside, max(share, 0.1)))
            sways.append((loose * (1.0 if drop else 0.3 * share ** 3), (first * 0.37) % 1.0))
        geo.face(points, WHITE, 1.0, _unit(_average(normals)), uvs, normals, shade, sways)

    for k in range(across):
        # Every second panel is cut from cloth a shade paler, so the ribs read from afar.
        odd = (k // steps) % 2 == 1
        geo, tone = (other, 1.0) if odd else (canvas, 1.0 if striped else 0.9)
        sheet(geo, k, (0, 0.5), tone)
        sheet(geo, k, (0.5, 1), tone)
        if detail < 2:
            sheet(geo, k, (1, 2), tone * 0.94)
    if detail == 0:
        for rib in range(ribs):
            k = rib * steps
            tube(pole, [(0, 2.555, 0), tuple(at(k, 0.5, 0.022)), tuple(at(k, 0.99, 0.018))],
                 [0.011, 0.010, 0.007], 3, WHITE, 0.8, caps=(False, False))
            tube(pole, [(0, 1.98, 0), tuple(at(k, 0.52, 0.03))], [0.009, 0.008], 3, WHITE, 0.8,
                 caps=(False, False))
        tube(pole, [(0, 1.93, 0), (0, 2.03, 0)], [0.05, 0.05], 6, WHITE, 0.6)
    tube(pole, [(0, -0.3, 0), (0, 2.58, 0)], [0.034, 0.030], (6, 5, 3)[detail], WHITE, 0.8)
    tube(pole, [(0, 2.58, 0), (0, 2.74, 0)], [0.030, 0.018], (5, 4, 3)[detail], WHITE, 0.5,
         caps=(False, True))


def parasol_striped(model, detail):
    """A parasol whose every second panel is of another cloth."""
    parasol(model, detail, True)


# A lounger's measures in meters: half its width, its ends along z, the hinge of its back, the height
# of its rails' top, and the length and the slope of a raised back.
LOUNGER_HALF = 0.34
LOUNGER_FOOT, LOUNGER_HEAD, LOUNGER_HINGE = -0.94, 0.94, 0.26
LOUNGER_TOP = 0.31
LOUNGER_BACK, LOUNGER_SLOPE = 0.70, math.radians(41)


def beam(geo, a, b, wide, high, color, tile=0.7, shade=1.0):
    """A straight timber from `a` to `b`, `wide` across and `high` deep, with its top face up."""
    a, b = Vector(a), Vector(b)
    way = (b - a).normalized()
    across = Vector((0, 1, 0)).cross(way)
    across = across.normalized() if across.length > 1e-3 else Vector((1, 0, 0))
    up = way.cross(across).normalized()
    ends = [[p + across * u * wide / 2 + up * v * high / 2 for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1))] for p in (a, b)]
    centre = tuple((a + b) / 2)
    for k in range(4):
        j = (k + 1) % 4
        # The grain runs along the timber, whichever way the timber lies.
        turn = (across * (1 if k % 2 == 0 else 0) + up * (k % 2))
        points = (ends[0][k], ends[0][j], ends[1][j], ends[1][k])
        normal = (_average([tuple(p - Vector(centre)) for p in points]))
        out = Vector(normal) - way * Vector(normal).dot(way)
        geo.face([tuple(p) for p in points], color, tile, normal=tuple(out.normalized()),
                 uvs=[(p.dot(turn) / tile, p.dot(way) / tile) for p in points], shade=shade)
    for end in ends:
        face_out(geo, [tuple(p) for p in end], centre, color, tile, shade)


def lounger_frame(model, detail, slope):
    """
    A lounger's timber: two rails on four legs, slats across them, and a back of its own two rails and
    slats that turns on the hinge by `slope` and rests on a strut when it is raised.
    """
    frame = model.shape('frame', 'teak')
    top, half = LOUNGER_TOP, LOUNGER_HALF
    lift = Vector((0, math.sin(slope), math.cos(slope)))
    hinge = Vector((0, top, LOUNGER_HINGE))
    for side in (-1, 1):
        x = side * (half - 0.022)
        beam(frame, (x, top - 0.035, LOUNGER_FOOT), (x, top - 0.035, LOUNGER_HEAD), 0.044, 0.07, WHITE)
        for z in (LOUNGER_FOOT + 0.14, LOUNGER_HEAD - 0.16):
            frame.box(x - 0.024, -0.04, z - 0.03, x + 0.024, top - 0.07, z + 0.03, WHITE, 0.6, top=False)
        inner = Vector((side * (half - 0.075), 0, 0))
        if slope > 0.05:
            beam(frame, tuple(hinge + inner), tuple(hinge + inner + lift * LOUNGER_BACK), 0.036, 0.034, WHITE)
            if detail == 0:
                beam(frame, tuple(hinge + inner + lift * 0.44), (inner.x, top - 0.05, LOUNGER_HINGE + 0.56), 0.026, 0.026, WHITE)
    if detail == 2:
        slab(frame, [(-half + 0.04, top, LOUNGER_FOOT), (half - 0.04, top, LOUNGER_FOOT),
                     (half - 0.04, top, LOUNGER_HINGE), (-half + 0.04, top, LOUNGER_HINGE)], 0.02, WHITE, 0.7)
        ends = [hinge, hinge + lift * LOUNGER_BACK]
        slab(frame, [tuple(ends[0] + Vector((-half + 0.06, 0, 0))), tuple(ends[0] + Vector((half - 0.06, 0, 0))),
                     tuple(ends[1] + Vector((half - 0.06, 0, 0))), tuple(ends[1] + Vector((-half + 0.06, 0, 0)))], 0.02, WHITE, 0.7)
        return
    # The slats lie apart, so an empty lounger shows the sand between them.
    seats, backs = (12, 7) if detail == 0 else (6, 4)
    for k in range(seats):
        z = LOUNGER_FOOT + 0.05 + (LOUNGER_HINGE - LOUNGER_FOOT - 0.08) * k / (seats - 1)
        beam(frame, (-half + 0.03, top + 0.004, z), (half - 0.03, top + 0.004, z), 0.062 if detail == 0 else 0.1, 0.018, WHITE, 0.7, 0.94 + 0.06 * (k % 2))
    for k in range(backs):
        middle = hinge + lift * (0.05 + (LOUNGER_BACK - 0.08) * k / (backs - 1)) + Vector((0, math.cos(slope), -math.sin(slope))) * 0.021
        beam(frame, tuple(middle + Vector((-half + 0.05, 0, 0))), tuple(middle + Vector((half - 0.05, 0, 0))), 0.062 if detail == 0 else 0.1, 0.018, WHITE, 0.7, 0.94 + 0.06 * (k % 2))


def pillow(geo, start, way, length, half, thick, detail, dent):
    """
    A cushion on a slanted bed: from `start` along `way`, `length` long, `half` to each side and
    `thick` high, with round edges, a seam corded with piping around its waist, and a soft hollow
    where people lie, `dent` deep.
    """
    start, way = Vector(start), Vector(way).normalized()
    side = Vector((1, 0, 0))
    up = way.cross(side).normalized()
    if up.y < 0:
        up = -up
    across, along = ((8, 9), (4, 4), (1, 1))[detail]
    # A row's places crowd toward the cushion's edges, where it curves.
    ease = (lambda t: 0.5 - 0.5 * math.cos(math.pi * t)) if detail < 2 else (lambda t: t)

    def at(u, v, face):
        x, z = 2 * u - 1, 2 * v - 1
        full = max(0.0, (1 - abs(x) ** 9) * (1 - abs(z) ** 14)) ** 0.3 if detail < 2 else 1.0
        hollow = dent * math.exp(-(x / 0.55) ** 2 - ((z + 0.15) / 0.6) ** 2) * face
        # Two tufted lines cross the cushion, where its filling is stitched down.
        stitch = 0.012 * sum(math.exp(-((v - line) / 0.035) ** 2) for line in (0.34, 0.67)) if face > 0 and detail == 0 else 0.0
        height = thick * (0.5 + 0.5 * face * full) - (hollow + stitch) * full
        round_x, round_z = 1 - 0.03 * abs(z) ** 8, 1 - 0.012 * abs(x) ** 8
        return start + side * (half * x * round_x) + way * (length * (0.5 + 0.5 * z * round_z)) + up * height

    for face in (1, -1) if detail < 2 else (1,):
        rows = [[at(ease(i / across), ease(j / along), face) for i in range(across + 1)] for j in range(along + 1)]
        normals = []
        for j in range(along + 1):
            row = []
            for i in range(across + 1):
                du = rows[j][min(i + 1, across)] - rows[j][max(i - 1, 0)]
                dv = rows[min(j + 1, along)][i] - rows[max(j - 1, 0)][i]
                n = dv.cross(du)
                n = n.normalized() if n.length > 1e-9 else up * face
                row.append(tuple(n if n.dot(up) * face > 0 else -n))
            normals.append(row)
        for j in range(along):
            for i in range(across):
                cells = ((j, i), (j, i + 1), (j + 1, i + 1), (j + 1, i))
                points = [tuple(rows[r][c]) for r, c in cells]
                uvs = [(rows[r][c].x / 0.45, (rows[r][c] - start).dot(way) / 0.45) for r, c in cells]
                geo.face(points, WHITE, 0.45, normal=tuple(up * face), uvs=uvs, normals=[normals[r][c] for r, c in cells])
    if detail == 2:
        corners = [at(u, v, 1) for u, v in ((0, 0), (1, 0), (1, 1), (0, 1))]
        for k in range(4):
            p, q = corners[k], corners[(k + 1) % 4]
            face_out(geo, [tuple(p), tuple(q), tuple(q - up * thick), tuple(p - up * thick)],
                     tuple(start + way * length / 2 + up * thick / 2), WHITE, 0.45, 0.92)
    if detail == 0:
        ring = [at(u, v, 0) for u, v in (
            (0.02, 0.03), (0.0, 0.2), (0.0, 0.5), (0.0, 0.8), (0.02, 0.97), (0.3, 1.0), (0.7, 1.0), (0.98, 0.97),
            (1.0, 0.8), (1.0, 0.5), (1.0, 0.2), (0.98, 0.03), (0.7, 0.0), (0.3, 0.0), (0.02, 0.03))]
        tube(geo, [tuple(p) for p in ring], [0.0075] * len(ring), 4, (0.72, 0.72, 0.72), 0.3, caps=(False, False))


def lounger_cushions(model, detail, slope):
    """The seat's and the back's cushions, which meet at the hinge."""
    fabric = model.shape('fabric', 'canvas')
    half, rest = LOUNGER_HALF - 0.035, LOUNGER_TOP + 0.016
    pillow(fabric, (0, rest, LOUNGER_FOOT + 0.03), (0, 0, 1), LOUNGER_HINGE - LOUNGER_FOOT - 0.05, half, 0.075, detail, 0.016)
    way = Vector((0, math.sin(slope), math.cos(slope)))
    up = Vector((0, math.cos(slope), -math.sin(slope)))
    foot = Vector((0, LOUNGER_TOP, LOUNGER_HINGE)) + up * 0.033 + way * 0.03
    pillow(fabric, tuple(foot), tuple(way), LOUNGER_BACK - 0.02, half, 0.07, detail, 0.012)


def lounger(model, detail):
    """A timber sun lounger with a raised back and two soft cushions."""
    lounger_frame(model, detail, LOUNGER_SLOPE)
    lounger_cushions(model, detail, LOUNGER_SLOPE)


def lounger_flat(model, detail):
    """The same lounger with its back let down."""
    lounger_frame(model, detail, 0.0)
    lounger_cushions(model, detail, 0.0)


def towel(model, detail):
    """
    A beach towel laid askew over a lounger's foot end: it follows the cushion, falls over one side in
    loose folds, and ends in a border of a darker stripe.
    """
    cloth = model.shape('fabric', 'canvas')
    wide, long = ((12, 8), (6, 4), (4, 1))[detail]
    top = LOUNGER_TOP + 0.016 + 0.079
    edge = LOUNGER_HALF - 0.02

    def at(i, j):
        u, v = i / wide, j / long
        # Along the towel's length: from the far edge of the cushion, over it and down the near side.
        run = -0.2 + 1.02 * u
        z = -0.78 + 0.62 * v + 0.1 * (u - 0.5)
        ripple = 0.006 * math.sin(9 * v * math.pi / 2 + 3 * u) * (1 if detail < 2 else 0)
        bend = 0.05
        if run < edge - bend:
            x, y = run, top + 0.003 + abs(ripple) - 0.017 * math.exp(-(run / 0.17) ** 2) * math.exp(-((z + 0.46) / 0.36) ** 2)
        elif run < edge + bend * 0.57:
            a = (run - edge + bend) / bend
            x, y = edge - bend + math.sin(a) * bend, top - bend + math.cos(a) * bend + 0.004
        else:
            down = run - edge - bend * 0.57
            fold = 0.022 * math.sin(v * math.pi * 5 + 0.6) * min(1.0, down / 0.2) if detail < 2 else 0.0
            x, y = edge + 0.006 + 0.02 * min(1.0, down / 0.1) + fold, top - bend - down
        return Vector((x, y, z + 0.02 * math.sin(4 * u)))

    rows = [[at(i, j) for i in range(wide + 1)] for j in range(long + 1)]
    for i in range(wide):
        shade = 0.62 if i in (wide - 2,) and detail < 2 else 1.0
        for j in range(long):
            points = [rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]]
            face_out(cloth, [tuple(p) for p in points], (-0.1, 0.1, -0.5), WHITE, 0.3, shade)


def bench(model, detail):
    """A harbour bench of timber slats on iron end frames."""
    timber = model.shape('timber', 'teak')
    iron = model.shape('iron', 'metal')
    for k in range(4):
        z = -0.23 + k * 0.125
        timber.box(-0.92, 0.43, z, 0.92, 0.475, z + 0.11, WHITE, 0.7, top=True, bottom=True)
    for k in range(3):
        y = 0.56 + k * 0.135
        timber.box(-0.92, y, -0.30, 0.92, y + 0.10, -0.26, WHITE, 0.7, bottom=True)
    for x in (-0.86, 0.78):
        iron.box(x, 0, -0.24, x + 0.08, 0.43, -0.16, WHITE, 0.5, top=False)
        iron.box(x, 0, 0.12, x + 0.08, 0.43, 0.20, WHITE, 0.5, top=False)
        iron.box(x, 0.43, -0.30, x + 0.08, 0.93, -0.24, WHITE, 0.5, top=False)
        iron.box(x, 0.43, -0.33, x + 0.08, 0.48, 0.22, WHITE, 0.5, top=False)


# ---------------------------------------------------------------------------------------------
# The forms, and the parts that each one builds
# ---------------------------------------------------------------------------------------------

# Each row is the form's name, the function that builds it, the parts it may build and whether a
# view picks lower levels of it. The sail and the glazing of a distant yacht may be left out.
FORMS = (
    ('yacht', yacht, ('hull', 'deck', 'cabin', 'glass', 'rig', 'stays', 'sail'), True),
    ('skiff', skiff, ('hull', 'wood', 'engine'), True),
    ('rock-a', rock_a, ('stone',), True),
    ('rock-b', rock_b, ('stone',), True),
    ('rock-c', rock_c, ('stone',), True),
    ('rock-d', rock_d, ('stone',), True),
    ('rock-e', rock_e, ('stone',), True),
    ('parasol', parasol, ('canvas', 'pole'), True),
    ('parasol-striped', parasol_striped, ('canvas', 'panel', 'pole'), True),
    ('lounger', lounger, ('frame', 'fabric'), True),
    ('lounger-flat', lounger_flat, ('frame', 'fabric'), True),
    ('towel', towel, ('fabric',), True),
    ('bench', bench, ('timber', 'iron'), False),
)


class Model:
    """The parts of one form, each a Geo of one shared material."""

    def __init__(self, mats):
        self.mats = mats
        self.parts = {}
        self.material_of = {}

    def shape(self, part, material_name, sway=False):
        self.material_of.setdefault(part, material_name)
        return self.parts.setdefault(part, Geo(sway))

    def objects(self, name, level=None):
        suffix = '' if level is None else f'-{level}'
        made = []
        for part, geo in self.parts.items():
            if not geo.builder.faces:
                continue
            made.append(geo.builder.build(f'{name}-{part}{suffix}', self.mats[self.material_of[part]]))
        return made


def build(mats, form, make, parts, leveled):
    """A form's objects at every level, the nearest one first."""
    steps = ((None, 0), (1, 1), (2, 2)) if leveled else ((None, 0),)
    levels = []
    for level, detail in steps:
        model = Model(mats)
        make(model, detail)
        if not set(model.parts) <= set(parts):
            raise SystemExit(f'{form}-{level}: built {sorted(model.parts)}, outside {parts}')
        if level is None and set(model.parts) != set(parts):
            raise SystemExit(f'{form}: built {sorted(model.parts)}, missing {sorted(set(parts) - set(model.parts))}')
        levels.append(model.objects(form, level))
    return levels


# ---------------------------------------------------------------------------------------------
# The measured error of each lower level
# ---------------------------------------------------------------------------------------------


def _triangles_of(obj):
    """A built object's faces as triangles, each a row of three corners."""
    mesh = obj.data
    points = [tuple(v.co) for v in mesh.vertices]
    made = []
    for poly in mesh.polygons:
        ids = list(poly.vertices)
        for k in range(1, len(ids) - 1):
            made.append([points[ids[0]], points[ids[k]], points[ids[k + 1]]])
    return np.array(made, np.float64) if made else np.zeros((0, 3, 3))


def _segment_distance(p, a, b):
    """The squared distance from each point to a segment."""
    ab = b - a
    t = np.clip(((p - a) @ ab) / max(float(ab @ ab), 1e-12), 0, 1)
    q = a + t[:, None] * ab
    return ((p - q) ** 2).sum(axis=1)


def _triangle_distance(p, a, b, c):
    """The squared distance from each point to one triangle."""
    best = np.minimum(
        np.minimum(_segment_distance(p, a, b), _segment_distance(p, b, c)),
        _segment_distance(p, c, a),
    )
    n = np.cross(b - a, c - a)
    n2 = float(n @ n)
    if n2 <= 1e-12:
        return best
    normal = n / math.sqrt(n2)
    height = (p - a) @ normal
    q = p - height[:, None] * normal
    v0, v1 = b - a, c - a
    d00, d01, d11 = float(v0 @ v0), float(v0 @ v1), float(v1 @ v1)
    d20, d21 = (q - a) @ v0, (q - a) @ v1
    den = d00 * d11 - d01 * d01
    if abs(den) <= 1e-12:
        return best
    u = (d11 * d20 - d01 * d21) / den
    v = (d00 * d21 - d01 * d20) / den
    inside = (u >= 0) & (v >= 0) & (u + v <= 1)
    return np.where(inside, height * height, best)


def _furthest(objects, surface, limit=200):
    """The worst distance from the given objects' vertices to a surface, and the object that sets it."""
    worst, where = 0.0, ''
    for obj in objects:
        triangles = _triangles_of(obj)
        if len(triangles) == 0:
            continue
        points = np.unique(triangles.reshape(-1, 3), axis=0)
        if len(points) > limit:
            points = points[np.linspace(0, len(points) - 1, limit).astype(int)]
        best = np.full(len(points), np.inf)
        for [a, b, c] in surface:
            best = np.minimum(best, _triangle_distance(points, a, b, c))
        error = float(np.sqrt(best.max()))
        if error > worst:
            worst, where = error, obj.name
    return worst, where


def measured_error(fine, coarse):
    """The greatest distance in either direction between the two levels' surfaces, in meters."""
    high_surface = np.concatenate([_triangles_of(o) for o in fine])
    low_surface = np.concatenate([_triangles_of(o) for o in coarse])
    up = _furthest(fine, low_surface)
    down = _furthest(coarse, high_surface)
    return up if up[0] >= down[0] else down


def measure(levels, form):
    """Each lower level's worst measured surface error, and the lines that report them."""
    errors, notes = [], []
    for index in (1, 2):
        error, where = measured_error(levels[0], levels[index])
        notes.append(f'ISLAND-PROPS {form}: level {index} measured error {error:.3f} m at {where}')
        errors.append(error)
    for note in notes:
        print(note)
    return errors, notes


# ---------------------------------------------------------------------------------------------
# The preview pictures
# ---------------------------------------------------------------------------------------------


def bounds(objects):
    """A group's lowest and highest corners, in the scene's coordinates."""
    points = [o.matrix_world @ Vector(c) for o in objects for c in o.bound_box]
    return ((min(p.x for p in points), min(p.z for p in points), -max(p.y for p in points)),
            (max(p.x for p in points), max(p.z for p in points), -min(p.y for p in points)))


def centre(objects):
    low, high = bounds(objects)
    return tuple((low[i] + high[i]) / 2 for i in range(3))


def to_blender(p):
    return Vector((p[0], -p[2], p[1]))


def direction_to_blender(d):
    return Vector((d[0], -d[2], d[1]))


def frame_shot(objects, path, direction, distance, target=None, size=(900, 700), lens=45, samples=24):
    """Renders the objects from `distance` meters along `direction`, aimed at their middle."""
    cam, _, _ = stage(objects, SKY, size, samples)
    aim = to_blender(target) if target else to_blender(centre(objects))
    d = direction_to_blender(direction).normalized()
    cam.data.type = 'PERSP'
    cam.data.sensor_fit = 'AUTO'
    cam.data.lens = lens
    cam.location = aim + d * distance
    cam.rotation_euler = (aim - cam.location).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def spread(groups, gap=3.0):
    """Lays groups side by side along x, centred on the origin, adding to each one's place."""
    spans = [(bounds(group)[0][0], bounds(group)[1][0]) for group in groups]
    x = -(sum(high - low for low, high in spans) + gap * (len(groups) - 1)) / 2
    for group, (low, high) in zip(groups, spans):
        for o in group:
            o.location.x += x - low
        x += high - low + gap
    bpy.context.view_layer.update()


def reset(groups):
    for group in groups:
        for o in group:
            o.location.x = 0
    bpy.context.view_layer.update()


def shoot(near, shots):
    """Each form alone, a rock group, a close harbour row and the boats at gameplay distance."""
    for form, group in near.items():
        low, high = bounds(group)
        depth = high[2] - low[2]
        width = high[0] - low[0]
        middle = centre(group)
        frame_shot(group, os.path.join(shots, f'{form}.png'), (-0.6, 0.42, 0.68),
                   max(3.2, 2.0 * max(width, depth, high[1] - low[1])),
                   target=(middle[0], max(0.5, middle[1]), middle[2]), size=(820, 620))
    at_distance([near[f'rock-{k}'] for k in 'abcde'],
                os.path.join(shots, 'rocks-row.png'), 22, 1.2)
    # The harbour front: a yacht and a fishing boat at the range a visitor meets them, with a bench.
    at_distance([near['yacht'], near['skiff'], near['bench']],
                os.path.join(shots, 'harbour-row.png'), 34, 2.0)
    # A boat at gameplay distance, as the page draws it there: 45 degrees down a 1,080 pixel screen.
    at_distance([near['yacht']], os.path.join(shots, 'yacht-distance.png'), 80, 2.0)
    at_distance([near['skiff']], os.path.join(shots, 'skiff-distance.png'), 55, 2.0)
    at_distance([near['parasol'], near['lounger']],
                os.path.join(shots, 'beach-row.png'), 20, 1.5)
    # The yacht's two ends straight on, where a face turned the wrong way would show as a hole.
    frame_shot(near['yacht'], os.path.join(shots, 'yacht-stern.png'), (0, 0.1, -1), 13,
               target=(0, 1.5, -3.6), size=(700, 560))
    frame_shot(near['yacht'], os.path.join(shots, 'yacht-bow.png'), (0, 0.1, 1), 13,
               target=(0, 1.5, 3.6), size=(700, 560))
    groups = [near[form] for form, _, _, _ in FORMS]
    spread(groups, 2.5)
    flat = [o for group in groups for o in group]
    frame_shot(flat, os.path.join(shots, 'lineup.png'), (-0.5, 0.36, 0.78), 46,
               target=(0, 2.2, 0), size=(1500, 620))
    reset(groups)


def main():
    out, shots = arguments('island-props.py')
    rng = np.random.default_rng(SEED)
    mats = make_materials(rng)
    notes = []

    def note(text):
        print(text)
        notes.append(text)

    everything, near, levels_by_form = [], {}, {}
    for form, make, parts, leveled in FORMS:
        levels = build(mats, form, make, parts, leveled)
        near[form] = levels[0]
        levels_by_form[form] = levels
        everything += [o for level in levels for o in level]
    # The measured error of each lower level, from the nearest level's surface, sets where a view
    # switches to it. Each form has its own, so a small stone does not wait for a yacht's mast. Round
    # up, so the file never claims a level closer than it draws, and keep them rising.
    errors = {}
    for form, levels in levels_by_form.items():
        if len(levels) == 3:
            (first, second), lines = measure(levels, form)
            notes += lines
            first = math.ceil(first * 200) / 200
            second = max(math.ceil(second * 200) / 200, first + 0.005)
            for part in levels[0]:
                errors[part.name] = (first, second)
    report = export(os.path.join(out, 'props.glb'), everything, set(), errors)
    for form, _, _, _ in FORMS:
        parts = sorted(k for k in report if k.startswith(f'{form}-'))
        note(f'ISLAND-PROPS {form}: ' + ', '.join(f'{k} {report[k]}' for k in parts))
    size = os.path.getsize(os.path.join(out, 'props.glb'))
    note(f'ISLAND-PROPS props.glb: {size} bytes')
    for form, objects in near.items():
        low, high = bounds(objects)
        note(f'ISLAND-PROPS {form}: {high[1] - low[1]:.2f} m high, '
             f'{high[0] - low[0]:.2f} x {high[2] - low[2]:.2f} m')
    if shots:
        shoot(near, shots)
        with open(os.path.join(shots, 'report.txt'), 'w') as handle:
            handle.write('\n'.join(notes) + '\n')


main()
