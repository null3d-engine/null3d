# The island's small car and its bus, built from their measures: a boxy hatchback of the kind that
# parks in every Mediterranean lane, and a snub-nosed minibus. Their doors, wings, bonnet and tailgate
# are plates of their own over a dark core, so the gaps between them are real, and every window sits
# in a rubber frame. The parts need no texture: vertex colors hold the rims, the lamps' reflectors and
# the rubber.
#
# Texture coordinates carry what the scene's paint and glass read. On paint, the first one says how
# much road dust lies there. On a window they are the place on the vehicle, as shares of a fixed length
# and height, and the color holds how deep the cabin lies behind the pane and where the windows across
# it start and end. On a headlight they are the place on its disc, in a low band that no window reaches,
# and any other lens has a height of zero. On the trim and the wheels, the first one tells bare metal
# from plastic and how worn an edge is, and the second runs over the vehicle for the wear's own noise.
#
# A vehicle is laid out by three measures in meters: `a` across it from its middle, `u` along it from
# the front bumper, and `z` over the road. In Blender's axes its front faces -y.

import math
from dataclasses import dataclass

import bmesh
import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon


@dataclass(frozen=True)
class Shape:
    """A vehicle's measures: its length, its half width, the heights of its sills, its window line and
    its roof, its two axles along it, its wheels and the radius of the arches over them. `plan` is how
    much its ends narrow, `bow` how far they round, and `lean` how far its windows lean in with height."""

    length: float
    half: float
    sill: float
    shoulder: float
    roof: float
    front_axle: float
    rear_axle: float
    wheel_radius: float
    wheel_width: float
    track: float
    arch: float
    plan: float
    bow: float
    lean: float


CAR = Shape(3.62, 0.755, 0.27, 0.9, 1.44, 0.68, 2.86, 0.29, 0.165, 0.655, 0.345, 0.075, 0.085, 0.235)
BUS = Shape(4.88, 0.95, 0.34, 1.24, 2.16, 0.98, 3.72, 0.34, 0.19, 0.82, 0.405, 0.05, 0.13, 0.13)
# The width of the gap between two plates, and the round of their edges.
GAP, ROUND = 0.0065, 0.012
# The spacing of the cuts that let a plate bend: the car's, the bus's, and those in the trim.
CUT, BUS_CUT, TRIM_CUT = 0.15, 0.22, 0.4

BLACK = (0.022, 0.022, 0.023)
RUBBER = (0.03, 0.03, 0.031)
PLASTIC = (0.055, 0.055, 0.056)
CORE = (0.012, 0.012, 0.012)
CHROME = (0.62, 0.62, 0.62)
# The gray paint of a steel rim, and the brake dust and road dirt that gather round its hub.
STEEL = (0.24, 0.24, 0.23)
GRIME = (0.085, 0.07, 0.055)
# The length and the height that a window's texture coordinates count in, and the depth its color does.
ROOM_LONG, ROOM_HIGH, ROOM_DEEP = 5.0, 2.4, 4.0
# How the trim's first texture coordinate tells bare metal, and how much of it an edge's wear takes.
METAL, WORN = 0.5, 0.45
BLANK = (0.72, 0.72, 0.69)
WHITE = (1.0, 1.0, 1.0)


def smooth(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)


def bent(car, p):
    """The shape over a vehicle's flat plan: sides that swell a little, a bowed nose and tail, and crowns."""
    a, u, z = p
    belly = car.sill + 0.35
    side = 1.0 - 0.57 * car.lean * max(0.0, (z - belly) / (car.roof - belly)) ** 2 - 0.045 * max(0.0, (car.sill + 0.28 - z) / 0.3) ** 2
    end = abs(u - car.length / 2) / (car.length / 2)
    plan = 1.0 - car.plan * max(0.0, (end - 0.45) / 0.55) ** 2.4
    width = min(1.0, abs(a) / car.half)
    u += width ** 2.4 * car.bow * ((1 - smooth(0.0, 0.9, u)) - 0.7 * smooth(car.length - 0.92, car.length, u))
    crown = car.shoulder - 0.1
    if z > crown:
        z += 0.016 * (1 - width ** 2) * smooth(crown, crown + 0.15, z)
    return Vector((a * side * plan, u - car.length / 2, z))


class Part:
    """The faces of one of the car's materials, each vertex with its color."""

    def __init__(self):
        self.bm = bmesh.new()
        self.color = self.bm.verts.layers.float_color.new('Color')
        self.uv = self.bm.verts.layers.float_color.new('Place')

    def vert(self, p, color, worn=0.0):
        v = self.bm.verts.new(p)
        v[self.color] = (*color, 1.0)
        v[self.uv] = ((METAL if color == CHROME else 0.0) + WORN * worn, 0.0, 0.0, 1.0)
        return v

    def face(self, points, turned=False):
        self.bm.faces.new(reversed(points) if turned else points)

    def rings(self, rings, closed=True, cap=None, turned=False):
        """Joins rings of vertices, each a list of the same length, and may close the last one.

        The rings run counter-clockwise seen from outside, or the other way when `turned`.
        """
        for low, high in zip(rings, rings[1:]):
            count = len(low)
            for k in range(count if closed else count - 1):
                n = (k + 1) % count
                self.face([low[k], low[n], high[n], high[k]], turned)
        if cap is not None:
            flat = [Vector((*p, 0.0)) for p in cap]
            for tri in tessellate_polygon([flat]):
                self.face(facing([rings[-1][k] for k in tri], flat, tri), turned)


def facing(face, flat, tri):
    """A triangle of a flat outline's filling, in counter-clockwise order."""
    a, b, c = (flat[k] for k in tri)
    return face if (b - a).cross(c - a).z > 0 else face[::-1]


def mirrored(place):
    """Whether a call that places a flat plan on the car shows it as in a mirror."""
    o, x, y, out = (Vector(place(p, d)) for p, d in (((0, 1), 0), ((1, 1), 0), ((0, 2), 0), ((0, 1), 1)))
    return (x - o).cross(y - o).dot(out - o) < 0


def grown(points, by):
    """A polygon, counter-clockwise, with every side moved out by a distance, or in when it is negative."""
    out = []
    count = len(points)
    for k in range(count):
        (ax, ay), (bx, by_), (cx, cy) = points[k - 1], points[k], points[(k + 1) % count]
        e1, e2 = Vector((bx - ax, by_ - ay)), Vector((cx - bx, cy - by_))
        if e1.length < 1e-9 or e2.length < 1e-9:
            out.append((bx, by_))
            continue
        n1, n2 = Vector((e1.y, -e1.x)).normalized(), Vector((e2.y, -e2.x)).normalized()
        middle = n1 + n2
        scale = by / max(0.35, middle.length_squared / 2)
        out.append((bx + middle.x * scale, by_ + middle.y * scale))
    return out


def rounded(points, radius, steps=4):
    """A polygon with round corners. `radius` is one number, or one for each corner."""
    out = []
    count = len(points)
    for k in range(count):
        r = radius[k] if isinstance(radius, (list, tuple)) else radius
        a, b, c = (Vector(points[(k + d) % count]) for d in (-1, 0, 1))
        if r <= 0:
            out.append(tuple(b))
            continue
        to_a, to_c = (a - b).normalized(), (c - b).normalized()
        half = math.acos(max(-1.0, min(1.0, to_a.dot(to_c)))) / 2
        reach = min(r / max(math.tan(half), 1e-3), 0.48 * (a - b).length, 0.48 * (c - b).length)
        for s in range(steps + 1):
            t = s / steps
            out.append(tuple((b + to_a * reach) * (1 - t) ** 2 + b * 2 * t * (1 - t) + (b + to_c * reach) * t ** 2))
    return out


def side_place(car, sign, lean=False):
    """Places a side view's point, u and z, on the car's flank, `out` meters proud of it."""

    def place(p, out):
        u, z = p
        a = car.half - (car.lean * max(0.0, z - car.shoulder) if lean else 0.0)
        return (sign * (a + out), u, z + (car.lean * out if lean else 0.0))

    return place


def plane_place(low, high):
    """Places a point, across and up the slope, on the plane between two points of the car's middle line."""
    (u0, z0), (u1, z1) = low, high
    length = math.hypot(u1 - u0, z1 - z0)
    du, dz = (u1 - u0) / length, (z1 - z0) / length

    def place(p, out):
        a, s = p
        return (a, u0 + du * s - dz * out, z0 + dz * s + du * out)

    return place, length


def plate(part, points, place, color, thick=0.02, edge=ROUND, proud=0.0):
    """A plate with rounded edges: its outline in a flat plan, and the call that places it."""
    rings = []
    for inset, out, worn in ((0.0, -thick, 0), (0.0, -edge, 0.6), (edge * 0.3, -edge * 0.3, 1), (edge, 0.0, 0.5)):
        ring = grown(points, -inset)
        rings.append([part.vert(place(p, out + proud), color, worn) for p in ring])
    part.rings(rings, cap=grown(points, -edge), turned=mirrored(place))


def frame(part, points, place, color, wide, high, low):
    """A rubber frame round a window: it stands `high` proud of the car, and falls to the pane."""
    rings = []
    for inset, out in ((-0.002, -0.004), (0.0, high * 0.7), (wide * 0.25, high), (wide * 0.75, high), (wide, low)):
        ring = grown(points, -inset)
        rings.append([part.vert(place(p, out), color) for p in ring])
    part.rings(rings, turned=mirrored(place))


def pane(part, points, place, room, out, side=True):
    """A window's glass. `room` is how deep the cabin lies behind it, and the heights between which the
    windows across it stand. `side` tells a window in the vehicle's flank from one in its end."""
    deep, low, high = room
    color = (deep / ROOM_DEEP, low / ROOM_HIGH, high / ROOM_HIGH)
    ring = []
    for p in points:
        at = place(p, out)
        v = part.vert(at, color)
        v[part.uv] = ((at[1] if side else at[0] + 1.5) / ROOM_LONG, at[2] / ROOM_HIGH, 0.0, 1.0)
        ring.append(v)
    part.rings([ring], cap=points, turned=mirrored(place))


def block(part, a, u, z, size, color, edge=0.008):
    """A box with rounded edges by its middle and its size."""
    w, l, h = (s / 2 for s in size)
    shape = rounded([(-w, -l), (w, -l), (w, l), (-w, l)], min(edge * 2, w * 0.6, l * 0.6), 2)
    edge = min(edge, h * 0.8)
    rings = []
    for inset, height, worn in ((edge, -h, 0.5), (0.0, -h + edge, 0.4), (0.0, h - edge, 0.4), (edge * 0.3, h - edge * 0.3, 1), (edge, h, 0.5)):
        rings.append([part.vert((a + x, u + y, z + height), color, worn) for x, y in grown(shape, -inset)])
    bottom = grown(shape, -edge)
    part.rings(rings, cap=bottom)
    flat = [Vector((*p, 0.0)) for p in bottom]
    for tri in tessellate_polygon([flat]):
        part.face(facing([rings[0][k] for k in tri], flat, tri), True)


def turned(part, middle, axis, profile, sides, color_at, uv_at=None):
    """A shape turned about an axis: a profile of distances along it and radii. `uv_at` gives the texture
    coordinates of a place on it."""
    axis = Vector(axis).normalized()
    side = axis.orthogonal().normalized()
    other = axis.cross(side)
    rings = []
    for row, (along, radius) in enumerate(profile):
        ring = []
        for k in range(sides):
            t = math.tau * k / sides
            p = Vector(middle) + axis * along + (side * math.cos(t) + other * math.sin(t)) * max(radius, 1e-4)
            v = part.vert(p, color_at(row, k))
            if uv_at:
                v[part.uv] = (*uv_at(p), 0.0, 1.0)
            ring.append(v)
        rings.append(ring)
    part.rings(rings)


def arch(car, axle, start, end, steps=10):
    """The points of a wheel arch's edge, between two angles from the way to the rear, in degrees."""
    out = []
    for k in range(steps + 1):
        t = math.radians(start + (end - start) * k / steps)
        out.append((axle + math.cos(t) * car.arch, car.wheel_radius + math.sin(t) * car.arch))
    return out


def dusted(car, p):
    """How much road dust lies on the paint, from 0 to 1: low down, and most behind the wheels."""
    low = 1 - smooth(car.sill - 0.03, car.sill + 0.42, p[2])
    behind = max(math.exp(-((p[1] - axle - 0.42) / 0.24) ** 2) for axle in (car.front_axle, car.rear_axle))
    around = max(
        1 - smooth(car.arch, car.arch + 0.16, math.hypot(p[1] - axle, p[2] - car.wheel_radius))
        for axle in (car.front_axle, car.rear_axle)
    )
    return min(1.0, max(low * (0.55 + 0.45 * behind), 0.75 * around) + 0.05)


def arch_lips(car, hull, place, dip):
    """The rolled lip of each wheel arch, which casts a line of shade on the tire."""
    for axle in (car.front_axle, car.rear_axle):
        edge = arch(car, axle, 180 - 22 if axle == car.front_axle else 180 - dip, dip if axle == car.front_axle else 22, 14)
        rows = []
        for radius, out in ((0.0, 0.002), (0.004, 0.012), (0.02, 0.012), (0.03, 0.001)):
            row = []
            for u, z in edge:
                far = Vector((u - axle, z - car.wheel_radius)).normalized()
                row.append(hull.vert(place((u + far.x * radius, z + far.y * radius), out), WHITE))
            rows.append(row)
        hull.rings(rows, closed=False, turned=mirrored(place))


def flank(car, parts, sign):
    """One side of the car: its three plates, the windows over them, and what is fixed to them."""
    hull, trim, glass = parts['hull'], parts['trim'], parts['glass']
    place = side_place(car, sign)
    top = car.shoulder - 0.004
    front_door, rear_door = 1.09, 2.2
    dip = math.degrees(math.asin((car.sill - car.wheel_radius) / car.arch))
    wing = [(0.062, car.sill + 0.16)] + arch(car, car.front_axle, 180 - 22, dip) + [
        (front_door - GAP / 2, car.sill), (front_door - GAP / 2, top), (0.093, top - 0.084)]
    door = rounded([(front_door + GAP / 2, car.sill), (rear_door - GAP / 2, car.sill),
                    (rear_door - GAP / 2, top), (front_door + GAP / 2, top)], (0.05, 0.05, 0, 0))
    quarter = [(rear_door + GAP / 2, car.sill)] + arch(car, car.rear_axle, 180 - dip, 22) + [
        (car.length - 0.052, car.sill + 0.16), (car.length - 0.08, top), (rear_door + GAP / 2, top)]
    for shape in (wing, door, quarter):
        plate(hull, shape, place, WHITE)
    arch_lips(car, hull, place, dip)
    # The rubbing strip, the door's handle and its lock, the filler's cap and the sill's dark edge.
    for u0, u1 in ((front_door - 0.06, front_door - 0.012), (front_door + 0.012, rear_door - 0.012), (rear_door + 0.012, 2.49)):
        plate(trim, [(u0, 0.5), (u1, 0.5), (u1, 0.555), (u0, 0.555)], place, PLASTIC, 0.01, 0.006, 0.012)
    plate(trim, rounded([(1.96, 0.79), (2.12, 0.79), (2.12, 0.835), (1.96, 0.835)], 0.012), place, BLACK, 0.01, 0.005, 0.006)
    plate(trim, rounded([(1.975, 0.806), (2.1, 0.806), (2.1, 0.827), (1.975, 0.827)], 0.008), place, PLASTIC, 0.01, 0.005, 0.02)
    turned(trim, place((2.155, 0.812), 0.002), (sign, 0, 0), [(0, 0.011), (0.004, 0.009), (0.004, 0.0)], 10, lambda r, k: CHROME)
    turned(hull, place((3.2, 0.74), 0.001), (sign, 0, 0), [(-0.004, 0.068), (0.002, 0.066), (0.004, 0.06), (0.004, 0.0)], 24, lambda r, k: WHITE)
    # The upper side: a leaning wall that holds the two windows.
    lean = side_place(car, sign, True)
    wall = [(0.99, car.shoulder), (3.525, car.shoulder), (3.135, car.roof - 0.035), (1.66, car.roof - 0.035)]
    plate(hull, wall, lean, WHITE, 0.03, 0.02)
    for shape, radii in (
        ([(1.2, 0.935), (2.17, 0.935), (2.17, 1.365), (1.71, 1.365)], (0.03, 0.035, 0.045, 0.05)),
        ([(2.25, 0.935), (3.21, 0.935), (3.0, 1.365), (2.25, 1.365)], (0.035, 0.05, 0.06, 0.045)),
    ):
        shape = rounded(shape, radii)
        frame(trim, shape, lean, RUBBER, 0.024, 0.009, 0.001)
        pane(glass, grown(shape, -0.022), lean, (2 * car.half - 0.3, 0.935, 1.365), 0.002)
    # The door's gap runs on up the wall beside its window.
    plate(trim, [(2.206, 0.91), (2.212, 0.91), (2.212, 1.385), (2.206, 1.385)], lean, CORE, 0.004, 0.001, 0.0008)
    # The gutter over the doors, and the mirror on its stalk.
    plate(trim, [(1.62, 1.396), (3.14, 1.396), (3.13, 1.408), (1.63, 1.408)], lean, BLACK, 0.01, 0.004, 0.012)
    block(trim, sign * (car.half + 0.045), 1.37, 0.965, (0.09, 0.035, 0.03), BLACK)
    block(trim, sign * (car.half + 0.12), 1.35, 1.01, (0.15, 0.06, 0.105), PLASTIC, 0.02)
    block(glass, sign * (car.half + 0.12), 1.381, 1.01, (0.125, 0.006, 0.08), (0.3, 0.33, 0.35), 0.002)


def lamp(parts, a, u, z, radius):
    """A round headlight: a bright rim, and a domed lens that carries its disc's own coordinates."""
    sides = 32
    turned(parts['trim'], (a, u, z), (0, -1, 0), [(-0.02, radius + 0.022), (0.012, radius + 0.02), (0.02, radius + 0.012), (0.012, radius)], sides, lambda r, k: CHROME)

    def disc(p):
        return 0.5 + 0.4 * (p[0] - a) / radius, 0.2 + 0.1 * (p[2] - z) / radius

    turned(parts['glass'], (a, u, z), (0, -1, 0),
           [(0.012, radius), (0.026, radius * 0.86), (0.036, radius * 0.6), (0.041, radius * 0.3), (0.043, 0.0)], sides, lambda r, k: (0.7, 0.7, 0.7), disc)


def ends(car, parts):
    """The car's nose and tail, its bonnet, its roof and its screens."""
    hull, trim, glass = parts['hull'], parts['trim'], parts['glass']
    wide = car.half - 0.022
    # The bonnet, from the top of the nose to the foot of the windscreen.
    place, length = plane_place((0.085, 0.815), (1.05, car.shoulder + 0.004))
    plate(hull, rounded([(-wide, 0.0), (wide, 0.0), (wide, length), (-wide, length)], (0.06, 0.06, 0.01, 0.01)), place, WHITE, 0.03, 0.022)
    for a in (-0.3, 0.3):
        plate(trim, rounded([(a - 0.16, 0.8), (a + 0.16, 0.8), (a + 0.16, 0.86), (a - 0.16, 0.86)], 0.01), place, BLACK, 0.004, 0.001, 0.002)
    # The nose: a dark panel that holds the lamps, with the slats of the grille between them.
    place, length = plane_place((0.055, 0.45), (0.085, 0.8))
    plate(hull, [(-wide, -0.02), (wide, -0.02), (wide, length - 0.004), (-wide, length - 0.004)], place, WHITE, 0.03, 0.014, -0.006)
    plate(trim, rounded([(-0.66, 0.07), (0.66, 0.07), (0.66, 0.305), (-0.66, 0.305)], 0.03), place, BLACK, 0.012, 0.006, 0.004)
    for k in range(6):
        s = 0.098 + 0.034 * k
        plate(trim, [(-0.39, s), (0.39, s), (0.39, s + 0.016), (-0.39, s + 0.016)], place, PLASTIC, 0.006, 0.004, 0.016)
    for sign in (-1, 1):
        a = sign * 0.53
        lamp(parts, a, place((a, 0.19), 0.006)[1], place((a, 0.19), 0)[2], 0.092)
        block(glass, sign * 0.66, 0.045, 0.52, (0.11, 0.02, 0.05), (0.75, 0.24, 0.03), 0.006)
    # The windscreen, in its frame, with two wipers at rest.
    place, length = plane_place((1.04, car.shoulder + 0.005), (1.63, car.roof - 0.01))
    half0, half1 = car.half - 0.016, car.half - 0.126
    plate(hull, [(-half0, 0.0), (half0, 0.0), (half1, length), (-half1, length)], place, WHITE, 0.03, 0.016, -0.004)
    shape = rounded([(-half0 + 0.075, 0.045), (half0 - 0.075, 0.045), (half1 - 0.066, length - 0.045), (-half1 + 0.066, length - 0.045)], 0.05)
    frame(trim, shape, place, RUBBER, 0.028, 0.01, 0.001)
    pane(glass, grown(shape, -0.026), place, (2.1, 0.97, 1.33), 0.002, False)
    for a in (-0.42, 0.12):
        plate(trim, [(a, 0.075), (a + 0.46, 0.092), (a + 0.46, 0.104), (a, 0.09)], place, BLACK, 0.004, 0.003, 0.016)
        plate(trim, [(a + 0.0, 0.03), (a + 0.02, 0.03), (a + 0.25, 0.1), (a + 0.23, 0.1)], place, BLACK, 0.004, 0.003, 0.022)
    # The roof, with two long ribs.
    place, length = plane_place((1.61, car.roof - 0.012), (3.13, car.roof + 0.002))
    half = car.half - 0.128
    plate(hull, rounded([(-half, 0.0), (half, 0.0), (half, length), (-half, length)], 0.04), place, WHITE, 0.03, 0.02)
    for a in (-0.36, 0.0, 0.36):
        plate(hull, rounded([(a - 0.03, 0.12), (a + 0.03, 0.12), (a + 0.03, length - 0.1), (a - 0.03, length - 0.1)], 0.025), place, WHITE, 0.004, 0.006, 0.006)
    # The tail: a sloped upper half with the rear window, and an upright lower half with the lamps.
    place, length = plane_place((car.length - 0.075, car.shoulder - 0.03), (3.12, car.roof - 0.005))
    half0, half1 = car.half - 0.012, car.half - 0.116
    flip = lambda p, out: place((-p[0], p[1]), -out)
    plate(hull, [(-half0, 0.0), (half0, 0.0), (half1, length), (-half1, length)], flip, WHITE, 0.03, 0.016)
    shape = rounded([(-half0 + 0.125, 0.11), (half0 - 0.125, 0.11), (half1 - 0.08, length - 0.07), (-half1 + 0.08, length - 0.07)], 0.05)
    frame(trim, shape, flip, RUBBER, 0.026, 0.009, 0.001)
    pane(glass, grown(shape, -0.024), flip, (2.1, 0.97, 1.33), 0.002, False)
    place, length = plane_place((car.length - 0.045, 0.44), (car.length - 0.07, car.shoulder - 0.035))
    flip = lambda p, out: place((-p[0], p[1]), -out)
    plate(hull, [(-wide, 0.0), (-0.56, 0.0), (-0.56, length), (-wide, length)], flip, WHITE, 0.03, 0.01)
    plate(hull, [(0.56, 0.0), (wide, 0.0), (wide, length), (0.56, length)], flip, WHITE, 0.03, 0.01)
    plate(hull, rounded([(-0.553, 0.0), (0.553, 0.0), (0.553, length), (-0.553, length)], (0.03, 0.03, 0, 0)), flip, WHITE, 0.03, 0.01)
    for sign in (-1, 1):
        for low, high, color in ((0.1, 0.2, (0.42, 0.012, 0.01)), (0.203, 0.27, (0.72, 0.22, 0.02)), (0.273, 0.32, (0.6, 0.6, 0.6))):
            a0, a1 = sorted((sign * 0.59, sign * 0.7))
            plate(glass, [(a0, low), (a1, low), (a1, high), (a0, high)], flip, color, 0.012, 0.005, 0.016)
    # A blank plate at each end, and the tailgate's handle.
    plate(trim, rounded([(-0.215, 0.13), (0.215, 0.13), (0.215, 0.24), (-0.215, 0.24)], 0.008), flip, BLANK, 0.008, 0.003, 0.01)
    plate(trim, rounded([(-0.09, 0.285), (0.09, 0.285), (0.09, 0.32), (-0.09, 0.32)], 0.01), flip, BLACK, 0.01, 0.005, 0.014)
    # The bumpers wrap round both ends.
    for u, z in ((0.035, 0.405), (car.length - 0.03, 0.405)):
        block(trim, 0.0, u, z, (2 * car.half + 0.03, 0.15, 0.135), PLASTIC, 0.03)
        for sign in (-1, 1):
            block(trim, sign * (car.half - 0.005), u + (0.14 if u < 1 else -0.14), z, (0.06, 0.24, 0.13), PLASTIC, 0.025)
    block(trim, 0.0, -0.045, 0.405, (0.43, 0.012, 0.11), BLANK, 0.003)
    turned(trim, (-0.42, car.length - 0.02, 0.24), (0, 1, 0), [(-0.25, 0.022), (0.03, 0.022), (0.03, 0.017), (-0.05, 0.016)], 12, lambda r, k: STEEL if r < 3 else CORE)


def core(car, parts):
    """The dark body under the plates, which shows in their gaps and closes the wheels' wells."""
    trim = parts['trim']
    for a, u, z, size in (
        (0.0, 1.77, 0.555, (2 * car.half - 0.045, 1.38, 0.62)),
        (0.0, 0.58, 0.72, (2 * car.half - 0.06, 0.9, 0.12)),
        (0.0, 2.27, 0.8, (2 * car.half - 0.05, car.length - 1.24, 0.15)),
        (0.0, 0.2, 0.58, (2 * car.half - 0.09, 0.17, 0.4)),
        (0.0, car.length - 0.21, 0.56, (2 * car.half - 0.09, 0.2, 0.42)),
        (0.0, car.front_axle, 0.5, (0.86, 0.75, 0.5)),
        (0.0, car.rear_axle, 0.5, (0.86, 0.75, 0.5)),
        (0.0, 2.3, 1.12, (1.02, 1.2, 0.5)),
    ):
        block(trim, a, u, z, size, CORE, 0.01)


def wheel(car, part, sign):
    """A wheel about its own axle: a tire with ribs, a pressed steel rim with slots, and a hub cap."""
    r, w = car.wheel_radius, car.wheel_width / 2
    sides = 36
    # The rim and the tire's side keep their shares of the wheel.
    k = r / CAR.wheel_radius
    rubber = [(-w, 0.18 * k), (-w * 1.04, 0.225 * k), (-w * 0.98, 0.262 * k), (-w * 0.8, r - 0.006)]
    for x in (-0.5, -0.17, 0.17, 0.5):
        rubber += [(w * (x - 0.13), r), (w * (x + 0.13), r), (w * (x + 0.15), r - 0.008), (w * (x + 0.19), r - 0.008)]
    rubber += [(w * 0.82, r - 0.006), (w * 0.98, 0.262 * k), (w * 1.05, 0.225 * k), (w * 0.99, 0.192 * k)]
    dusty = (0.05, 0.047, 0.042)
    turned(part, (0, 0, 0), (sign, 0, 0), rubber, sides, lambda row, spoke: RUBBER if 3 < row < len(rubber) - 3 else dusty)
    rim = [(w * 0.99, 0.192 * k), (w * 1.02, 0.187 * k), (w * 0.86, 0.176 * k), (w * 0.5, 0.168 * k), (w * 0.42, 0.15 * k),
           (w * 0.5, 0.145 * k), (w * 0.56, 0.115 * k), (w * 0.62, 0.108 * k), (w * 0.8, 0.07 * k), (w * 0.82, 0.0 * k)]

    def tone(row, spoke):
        # The dirt lies in the rim's hollow and round the hub, and the outer edge stays cleaner.
        if row in (5, 6) and spoke % 6 in (1, 2, 3):
            return CORE
        grime = (0.1, 0.05, 0.3, 0.6, 0.75, 0.5, 0.45, 0.4, 0.7, 0.8)[row]
        return tuple(c + (g - c) * grime for c, g in zip(STEEL, GRIME))

    turned(part, (0, 0, 0), (sign, 0, 0), rim, sides, tone)
    turned(part, (0, 0, 0), (sign, 0, 0), [(w * 0.7, 0.052 * k), (w * 1.0, 0.047 * k), (w * 1.06, 0.036 * k), (w * 1.08, 0.0 * k)], 24, lambda row, spoke: CHROME)
    turned(part, (0, 0, 0), (-sign, 0, 0), [(w * 0.9, 0.185 * k), (w * 0.4, 0.17 * k), (w * 0.4, 0.0 * k)], 24, lambda row, spoke: CORE)


def finished(car, part, name, mat, bend=CUT, painted=False):
    """The part as an object: bent to the car's shape at cuts `bend` apart, with its hard edges kept."""
    bm = part.bm
    glass = name.endswith('-glass')
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    if bend:
        for axis, low, high in ((0, -car.half, car.half), (1, 0.0, car.length), (2, car.sill, car.roof)):
            for k in range(1, round((high - low) / bend)):
                spot, way = [0.0] * 3, [0.0] * 3
                spot[axis], way[axis] = low + bend * k, 1.0
                bmesh.ops.bisect_plane(bm, geom=[*bm.verts, *bm.edges, *bm.faces], dist=1e-4, plane_co=spot, plane_no=way)
    for v in bm.verts:
        if painted:
            v[part.uv] = (dusted(car, v.co), 0.0, 0.0, 1.0)
        elif not glass:
            run = (0.6 * v.co.x + 0.6 * v.co.y + 0.8 * v.co.z + 1.0) / 5.0
            v[part.uv] = (v[part.uv][0], run, 0.0, 1.0)
        if bend:
            v.co = bent(car, v.co)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
    bm.normal_update()
    for edge in bm.edges:
        edge.smooth = len(edge.link_faces) == 2 and edge.calc_face_angle(4.0) < math.radians(42)
    for face in bm.faces:
        face.smooth = True
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    places = mesh.color_attributes['Place'].data
    layer = mesh.uv_layers.new(name='UVMap')
    for loop in mesh.loops:
        layer.data[loop.index].uv = places[loop.vertex_index].color[:2]
    mesh.color_attributes.remove(mesh.color_attributes['Place'])
    if painted:
        mesh.color_attributes.remove(mesh.color_attributes['Color'])
    else:
        mesh.color_attributes.active_color = mesh.color_attributes['Color']
    mesh.materials.append(mat)
    made = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(made)
    return made


def bus_side(car, parts, sign):
    """One side of the bus: its lower plates with the arches, and the wall of windows over them."""
    hull, band, trim, glass = parts['hull'], parts['band'], parts['trim'], parts['glass']
    place = side_place(car, sign)
    top = car.shoulder - 0.004
    door, tail = 1.52, 2.78
    dip = math.degrees(math.asin((car.sill - car.wheel_radius) / car.arch))
    front = [(0.066, car.sill + 0.16)] + arch(car, car.front_axle, 180, dip) + [
        (door - GAP / 2, car.sill), (door - GAP / 2, top), (0.152, top)]
    middle = rounded([(door + GAP / 2, car.sill), (tail - GAP / 2, car.sill), (tail - GAP / 2, top), (door + GAP / 2, top)], (0.05, 0.05, 0, 0))
    back = [(tail + GAP / 2, car.sill)] + arch(car, car.rear_axle, 180 - dip, 0) + [
        (car.length - 0.052, car.sill + 0.16), (car.length - 0.08, top), (tail + GAP / 2, top)]
    for shape in (front, middle, back):
        plate(hull, shape, place, WHITE)
    arch_lips(car, hull, place, dip)
    # The cab door's gap, the rubbing strips, the two handles, the sliding door's rail and the filler's cap.
    plate(trim, [(0.5, 0.79), (0.506, 0.79), (0.506, top), (0.5, top)], place, CORE, 0.004, 0.001, 0.0008)
    for u0, u1 in ((0.2, 1.505), (1.535, 2.765), (2.795, 4.62)):
        plate(trim, [(u0, 1.01), (u1, 1.01), (u1, 1.05), (u0, 1.05)], place, PLASTIC, 0.01, 0.006, 0.01)
    for u in (1.3, 1.6):
        plate(trim, rounded([(u, 1.105), (u + 0.15, 1.105), (u + 0.15, 1.145), (u, 1.145)], 0.012), place, BLACK, 0.01, 0.005, 0.018)
    plate(trim, [(tail + 0.02, 1.165), (4.05, 1.165), (4.05, 1.18), (tail + 0.02, 1.18)], place, CORE, 0.006, 0.002, 0.003)
    turned(hull, place((3.05, 0.8), 0.001), (sign, 0, 0), [(-0.004, 0.075), (0.002, 0.073), (0.004, 0.066), (0.004, 0.0)], 24, lambda row, k: WHITE)
    lean = side_place(car, sign, True)
    wall = [(0.135, car.shoulder), (car.length - 0.075, car.shoulder), (4.655, car.roof - 0.05), (0.475, car.roof - 0.05)]
    plate(band, wall, lean, WHITE, 0.03, 0.02)
    low, high = car.shoulder + 0.055, car.roof - 0.17
    for shape, radii in (
        ([(0.4, low), (1.44, low), (1.44, high), (0.655, high)], (0.03, 0.05, 0.06, 0.06)),
        ([(1.6, low), (2.7, low), (2.7, high), (1.6, high)], 0.06),
        ([(2.86, low), (3.72, low), (3.72, high), (2.86, high)], 0.06),
        ([(3.84, low), (4.6, low), (4.5, high), (3.84, high)], (0.06, 0.05, 0.07, 0.06)),
    ):
        shape = rounded(shape, radii)
        frame(trim, shape, lean, RUBBER, 0.03, 0.01, 0.001)
        pane(glass, grown(shape, -0.028), lean, (2 * car.half - 0.3, low, high), 0.002)
    # Sliding panes split the long windows, and the doors' gaps run on up the wall.
    for u in (2.15, 3.29):
        plate(trim, [(u, low + 0.02), (u + 0.022, low + 0.02), (u + 0.022, high - 0.02), (u, high - 0.02)], lean, STEEL, 0.004, 0.002, 0.007)
    for u in (door, tail):
        plate(trim, [(u - 0.003, car.shoulder + 0.01), (u + 0.003, car.shoulder + 0.01), (u + 0.003, car.roof - 0.1), (u - 0.003, car.roof - 0.1)], lean, CORE, 0.004, 0.001, 0.0008)
    plate(trim, [(0.5, car.roof - 0.078), (4.64, car.roof - 0.078), (4.635, car.roof - 0.064), (0.505, car.roof - 0.064)], lean, BLACK, 0.01, 0.004, 0.014)
    # A tall mirror on two arms.
    for z in (1.33, 1.52):
        block(trim, sign * (car.half + 0.07), 0.36, z, (0.17, 0.018, 0.018), BLACK, 0.004)
    block(trim, sign * (car.half + 0.15), 0.35, 1.43, (0.15, 0.045, 0.25), PLASTIC, 0.02)
    block(glass, sign * (car.half + 0.15), 0.374, 1.43, (0.125, 0.006, 0.22), (0.3, 0.33, 0.35), 0.002)


def bus_ends(car, parts):
    """The bus's flat nose, its tail, its roof and its screens."""
    hull, band, trim, glass = parts['hull'], parts['band'], parts['trim'], parts['glass']
    wide = car.half - 0.022
    # The nose, with a dark grille between the lamps and a pressed line over them.
    place, length = plane_place((0.055, 0.45), (0.135, car.shoulder - 0.004))
    plate(hull, rounded([(-wide, 0.0), (wide, 0.0), (wide, length), (-wide, length)], 0.02), place, WHITE, 0.03, 0.018)
    plate(hull, rounded([(-0.8, 0.52), (0.8, 0.52), (0.8, 0.56), (-0.8, 0.56)], 0.018), place, WHITE, 0.004, 0.008, 0.009)
    plate(trim, rounded([(-0.47, 0.22), (0.47, 0.22), (0.47, 0.44), (-0.47, 0.44)], 0.04), place, BLACK, 0.012, 0.006, 0.006)
    for k in range(5):
        s = 0.247 + 0.036 * k
        plate(trim, [(-0.44, s), (0.44, s), (0.44, s + 0.017), (-0.44, s + 0.017)], place, PLASTIC, 0.006, 0.004, 0.018)
    for sign in (-1, 1):
        a = sign * 0.66
        lamp(parts, a, place((a, 0.33), 0.012)[1], place((a, 0.33), 0)[2], 0.105)
        plate(glass, rounded([(a - 0.075, 0.135), (a + 0.075, 0.135), (a + 0.075, 0.185), (a - 0.075, 0.185)], 0.015), place, (0.75, 0.24, 0.03), 0.01, 0.006, 0.02)
    # The windscreen in two halves, with a wiper at rest under each.
    place, length = plane_place((0.142, car.shoulder), (0.49, car.roof - 0.045))
    half0, half1 = car.half - 0.016, car.half - 0.108
    plate(band, [(-half0, 0.0), (half0, 0.0), (half1, length), (-half1, length)], place, WHITE, 0.03, 0.016, -0.004)
    shape = rounded([(-half0 + 0.07, 0.055), (half0 - 0.07, 0.055), (half1 - 0.06, length - 0.12), (-half1 + 0.06, length - 0.12)], 0.07)
    frame(trim, shape, place, RUBBER, 0.034, 0.011, 0.001)
    pane(glass, grown(shape, -0.032), place, (3.9, 1.31, 1.96), 0.002, False)
    plate(trim, [(-0.012, 0.07), (0.012, 0.07), (0.012, length - 0.13), (-0.012, length - 0.13)], place, RUBBER, 0.004, 0.004, 0.01)
    for a in (-0.72, 0.1):
        plate(trim, [(a, 0.085), (a + 0.56, 0.1), (a + 0.56, 0.113), (a, 0.1)], place, BLACK, 0.004, 0.003, 0.018)
        plate(trim, [(a, 0.03), (a + 0.022, 0.03), (a + 0.3, 0.11), (a + 0.278, 0.11)], place, BLACK, 0.004, 0.003, 0.024)
    # The roof, with ribs across it and a vent.
    place, length = plane_place((0.47, car.roof - 0.047), (4.67, car.roof - 0.035))
    half = car.half - 0.11
    plate(band, rounded([(-half, 0.0), (half, 0.0), (half, length), (-half, length)], 0.05), place, WHITE, 0.03, 0.028)
    for k in range(6):
        s = 0.45 + 0.65 * k
        plate(band, rounded([(-half + 0.1, s), (half - 0.1, s), (half - 0.1, s + 0.06), (-half + 0.1, s + 0.06)], 0.025), place, WHITE, 0.004, 0.006, 0.007)
    plate(band, rounded([(-0.24, 1.83), (0.24, 1.83), (0.24, 2.27), (-0.24, 2.27)], 0.05), place, WHITE, 0.01, 0.02, 0.04)
    # The tail: the rear window over a gate with the lamps on each side.
    place, length = plane_place((car.length - 0.075, car.shoulder), (4.67, car.roof - 0.045))
    flip = lambda p, out: place((-p[0], p[1]), -out)
    plate(band, [(-half0, 0.0), (half0, 0.0), (half1, length), (-half1, length)], flip, WHITE, 0.03, 0.016)
    shape = rounded([(-half0 + 0.17, 0.07), (half0 - 0.17, 0.07), (half1 - 0.12, length - 0.15), (-half1 + 0.12, length - 0.15)], 0.07)
    frame(trim, shape, flip, RUBBER, 0.032, 0.01, 0.001)
    pane(glass, grown(shape, -0.03), flip, (3.9, 1.31, 1.96), 0.002, False)
    place, length = plane_place((car.length - 0.045, 0.45), (car.length - 0.075, car.shoulder - 0.004))
    flip = lambda p, out: place((-p[0], p[1]), -out)
    for a0, a1 in ((-wide, -0.7), (0.7, wide)):
        plate(hull, [(a0, 0.0), (a1, 0.0), (a1, length), (a0, length)], flip, WHITE, 0.03, 0.01)
    plate(hull, rounded([(-0.693, 0.0), (0.693, 0.0), (0.693, length), (-0.693, length)], (0.03, 0.03, 0, 0)), flip, WHITE, 0.03, 0.01)
    for sign in (-1, 1):
        a0, a1 = sorted((sign * 0.735, sign * 0.85))
        for low, high, color in ((0.17, 0.3, (0.42, 0.012, 0.01)), (0.303, 0.39, (0.72, 0.22, 0.02)), (0.393, 0.46, (0.6, 0.6, 0.6))):
            plate(glass, [(a0, low), (a1, low), (a1, high), (a0, high)], flip, color, 0.012, 0.005, 0.016)
    plate(trim, rounded([(-0.23, 0.2), (0.23, 0.2), (0.23, 0.32), (-0.23, 0.32)], 0.008), flip, BLANK, 0.008, 0.003, 0.01)
    plate(trim, rounded([(-0.1, 0.38), (0.1, 0.38), (0.1, 0.42), (-0.1, 0.42)], 0.01), flip, BLACK, 0.01, 0.005, 0.014)
    for u in (0.03, car.length - 0.03):
        block(trim, 0.0, u, 0.42, (2 * car.half + 0.03, 0.15, 0.15), PLASTIC, 0.03)
        for sign in (-1, 1):
            block(trim, sign * (car.half - 0.005), u + (0.14 if u < 1 else -0.14), 0.42, (0.06, 0.24, 0.145), PLASTIC, 0.025)
    block(trim, 0.0, -0.05, 0.42, (0.46, 0.012, 0.115), BLANK, 0.003)
    turned(trim, (-0.55, car.length - 0.02, 0.27), (0, 1, 0), [(-0.25, 0.025), (0.03, 0.025), (0.03, 0.02), (-0.05, 0.019)], 12, lambda row, k: STEEL if row < 3 else CORE)


def bus_core(car, parts):
    """The dark body under the bus's plates."""
    trim = parts['trim']
    inside = 2 * car.half - 0.06
    for a, u, z, size in (
        (0.0, 2.35, 0.75, (inside, 1.86, 0.78)),
        (0.0, car.length / 2, 1.0, (inside, car.length - 0.5, 0.36)),
        (0.0, 0.33, 0.68, (inside - 0.08, 0.36, 0.5)),
        (0.0, 4.46, 0.68, (inside - 0.08, 0.56, 0.5)),
        (0.0, car.front_axle, 0.6, (1.1, 0.9, 0.6)),
        (0.0, car.rear_axle, 0.6, (1.1, 0.9, 0.6)),
        (0.0, 2.6, 1.58, (1.5, 3.8, 0.84)),
    ):
        block(trim, a, u, z, size, CORE, 0.01)


def built(car, prefix, material_of, painted, draw, cut):
    """A vehicle's objects by part name, and its wheels' places, with `material_of` a part's material.

    `draw` adds the faces to the parts, `painted` names the ones that wear paint, and `cut` is the
    spacing of the cuts that let them bend.
    """
    parts = {name: Part() for name in (*painted, 'glass', 'trim')}
    draw(car, parts)
    pieces = {}
    for name, part in parts.items():
        spacing = TRIM_CUT if name == 'trim' else cut
        pieces[name] = finished(car, part, f'{prefix}-{name}', material_of(name), spacing, name in painted)
    wheels = []
    for name, sign, axle in (
        ('wheel-fl', 1, car.front_axle),
        ('wheel-fr', -1, car.front_axle),
        ('wheel-bl', 1, car.rear_axle),
        ('wheel-br', -1, car.rear_axle),
    ):
        front = pieces.get(name.replace('-b', '-f'))
        if front:
            # A rear wheel draws the mesh of the front wheel on its side.
            piece = bpy.data.objects.new(f'{prefix}-{name}', front.data)
            bpy.context.scene.collection.objects.link(piece)
        else:
            part = Part()
            wheel(car, part, sign)
            piece = finished(car, part, f'{prefix}-{name}', material_of(name), bend=None)
        centre = (sign * car.track, axle - car.length / 2, car.wheel_radius)
        piece.location = centre
        pieces[name] = piece
        wheels.append(dict(name=name, radius=car.wheel_radius, cx=centre[0], cy=centre[1], cz=centre[2]))
    bpy.context.view_layer.update()
    return pieces, wheels


def small_car(prefix, material_of):
    """The hatchback, as `built` gives it."""

    def draw(car, parts):
        for sign in (-1, 1):
            flank(car, parts, sign)
        ends(car, parts)
        core(car, parts)

    return built(CAR, prefix, material_of, ('hull',), draw, CUT)


def minibus(prefix, material_of):
    """The minibus, as `built` gives it. Its hull is the lower body, and its band the upper one."""

    def draw(car, parts):
        for sign in (-1, 1):
            bus_side(car, parts, sign)
        bus_ends(car, parts)
        bus_core(car, parts)

    return built(BUS, prefix, material_of, ('hull', 'band'), draw, BUS_CUT)
