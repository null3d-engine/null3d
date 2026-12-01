// The hulls of the traffic lanes' vehicles: a low road car, and a smooth flying car lofted from its
// sections. Each has its nose along local +Z and its belly just above y = 0, the space in which the
// lanes' surface finds the lights.
//
// From the null3D engine's example add-on traffic-lanes (examples/addons/traffic-lanes), MIT OR
// Apache-2.0, the engine's licences.
import type { MeshGeometry, SketchContext } from '@null3d/engine';

/** The size of a vehicle that `createVehicleHull` builds. */
export interface VehicleSize {
	/** Half the hull's width, in meters. */
	halfWidth: number;
	/** The hull's height, from its belly to its canopy, in meters. */
	height: number;
	/** Half the hull's length, in meters. */
	halfLength: number;
}

/** The hull that a lane's vehicles draw, in the size it was built at. */
export const DEFAULT_VEHICLE: VehicleSize = { halfWidth: 0.96, height: 1.1, halfLength: 2.0 };

/**
 * The detail of a vehicle's hull. `full` gives every face its own vertices, so the hull reads as
 * faceted panels. `light` shares each vertex between the faces that meet at it, so the same
 * silhouette takes a third of the vertex work and lights as one smooth body.
 */
export type HullDetail = 'full' | 'light';

/**
 * The canopy's eight places in the hull's own space, from the windshield at the nose to the rear
 * deck: a ridge that rises from the body, left and right at each of four stations.
 */
const CANOPY = [
	[-0.42, 0.84, 1.0],
	[0.42, 0.84, 1.0],
	[-0.34, 1.1, 0.1],
	[0.34, 1.1, 0.1],
	[-0.36, 1.05, -0.9],
	[0.36, 1.05, -0.9],
	[-0.44, 0.8, -1.0],
	[0.44, 0.8, -1.0],
] as const;

/**
 * Builds a low hover vehicle: a hull lofted through four sections with a low canopy. Its nose
 * points along local +Z, its belly sits just above y = 0, and its canopy rises to `height`. The
 * add-on's surface paints its lights from that space, and `VehicleLook.size` takes the same three
 * numbers.
 */
export function createVehicleHull(
	ctx: SketchContext,
	size: VehicleSize = DEFAULT_VEHICLE,
	detail: HullDetail = 'full',
): MeshGeometry {
	const { geometry } = ctx;
	const sx = size.halfWidth / DEFAULT_VEHICLE.halfWidth;
	const sy = size.height / DEFAULT_VEHICLE.height;
	const sz = size.halfLength / DEFAULT_VEHICLE.halfLength;
	const positions: number[] = [];
	const indices: number[] = [];
	/** Adds a quad as two triangles from four corners, wound from the outside. */
	const quad = (
		a: readonly number[],
		b: readonly number[],
		c: readonly number[],
		d: readonly number[],
	) => {
		const first = positions.length / 3;
		positions.push(...a, ...b, ...c, ...d);
		indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
	};
	/** Adds a quad as two triangles from four places already in the vertices. */
	const quadAt = (a: number, b: number, c: number, d: number) => {
		indices.push(a, b, c, a, c, d);
	};
	// The hull is a loft through four sections: a narrow tail, a wide middle, a wide front and a
	// narrow nose. Each section is a rectangle from the belly to its own roofline.
	const sections = [
		{ z: -2.0, half: 0.74, top: 0.54 },
		{ z: -1.2, half: 0.96, top: 0.84 },
		{ z: 1.2, half: 0.9, top: 0.74 },
		{ z: 2.0, half: 0.52, top: 0.38 },
	];
	const belly = 0.12;
	const corners = (s: (typeof sections)[number]): number[][] => [
		[-s.half, belly, s.z],
		[s.half, belly, s.z],
		[s.half, s.top, s.z],
		[-s.half, s.top, s.z],
	];
	// The canopy: a low ridge from the windshield back to the rear deck, in its eight places.
	const canopy = CANOPY;
	if (detail === 'full') {
		for (let k = 0; k < sections.length - 1; k++) {
			const a = corners(sections[k] as (typeof sections)[number]);
			const b = corners(sections[k + 1] as (typeof sections)[number]);
			quad(a[0] as number[], a[1] as number[], b[1] as number[], b[0] as number[]);
			quad(a[3] as number[], b[3] as number[], b[2] as number[], a[2] as number[]);
			quad(a[0] as number[], b[0] as number[], b[3] as number[], a[3] as number[]);
			quad(a[1] as number[], a[2] as number[], b[2] as number[], b[1] as number[]);
		}
		const tail = corners(sections[0] as (typeof sections)[number]);
		const nose = corners(sections[sections.length - 1] as (typeof sections)[number]);
		quad(tail[0] as number[], tail[3] as number[], tail[2] as number[], tail[1] as number[]);
		quad(nose[0] as number[], nose[1] as number[], nose[2] as number[], nose[3] as number[]);
		quad(canopy[0], canopy[1], canopy[3], canopy[2]);
		quad(canopy[2], canopy[3], canopy[5], canopy[4]);
		quad(canopy[0], canopy[2], canopy[4], canopy[6]);
		quad(canopy[1], canopy[7], canopy[5], canopy[3]);
	} else {
		// The sections hold one ring of four vertices each, which the faces between them share.
		for (const section of sections) {
			for (const corner of corners(section)) positions.push(...corner);
		}
		for (let k = 0; k < sections.length - 1; k++) {
			const a = k * 4;
			const b = (k + 1) * 4;
			quadAt(a, a + 1, b + 1, b);
			quadAt(a + 3, b + 3, b + 2, a + 2);
			quadAt(a, b, b + 3, a + 3);
			quadAt(a + 1, a + 2, b + 2, b + 1);
		}
		const last = (sections.length - 1) * 4;
		quadAt(0, 3, 2, 1);
		quadAt(last, last + 1, last + 2, last + 3);
		const base = positions.length / 3;
		for (const place of canopy) positions.push(...place);
		quadAt(base, base + 1, base + 3, base + 2);
		quadAt(base + 2, base + 3, base + 5, base + 4);
		quadAt(base, base + 2, base + 4, base + 6);
		quadAt(base + 1, base + 7, base + 5, base + 3);
	}
	// A material with a surface function draws only a mesh that has texture coordinates, whatever
	// the function reads, so the hull carries a simple pair along its side and its height.
	const uvs = new Float32Array((positions.length / 3) * 2);
	for (let k = 0; k < positions.length; k += 3) {
		positions[k] = (positions[k] as number) * sx;
		positions[k + 1] = (positions[k + 1] as number) * sy;
		positions[k + 2] = (positions[k + 2] as number) * sz;
		uvs[(k / 3) * 2] = ((positions[k] as number) + 1) * 0.5;
		uvs[(k / 3) * 2 + 1] = positions[k + 1] as number;
	}
	// The hull keeps the automatic levels for a still copy. The lanes' material moves each copy in
	// its shader, and the engine plans no levels for a mesh that such a material draws.
	return geometry.fromArrays({
		positions: new Float32Array(positions),
		uvs,
		indices: new Uint32Array(indices),
		computeNormals: true,
	});
}

/** One section of a lofted hull: where it stands along the length, its half width, its belly and its top. */
export interface HullSection {
	z: number;
	half: number;
	bottom: number;
	top: number;
}

/** One lofted part of a hull: its sections from the tail to the nose, and where it sits across. */
export interface HullPart {
	sections: readonly HullSection[];
	/** How far the part sits from the hull's middle across, in its own units. The default is 0. */
	x?: number;
	/** The points round each section: more give a rounder part. */
	ring: number;
	/** How square each section is: 2 is an ellipse, and higher values square it off. */
	squareness: number;
	/** True closes the tail with a flat face, where tail lights sit; false closes it to a point. */
	flatTail: boolean;
}

/** The places and the triangles of lofted parts, and each place's own coordinates. */
export interface Loft {
	positions: number[];
	indices: number[];
}

/**
 * Lofts `parts` into one list of places and triangles. Each section is a rounded rectangle from
 * its belly to its top, and the rings between sections share their places, so the skin shades
 * smoothly. A flat tail has places of its own, so it shades as a flat face; the nose closes to a
 * point.
 */
export function loftHull(parts: readonly HullPart[]): Loft {
	const positions: number[] = [];
	const indices: number[] = [];
	for (const part of parts) {
		const { sections, ring, squareness } = part;
		const across = part.x ?? 0;
		const power = 2 / squareness;
		const shape = (v: number) => Math.sign(v) * Math.abs(v) ** power;
		const point = (section: HullSection, k: number): [number, number, number] => {
			const angle = (k / ring) * Math.PI * 2;
			const middle = (section.top + section.bottom) / 2;
			const rise = (section.top - section.bottom) / 2;
			return [
				across + section.half * shape(Math.cos(angle)),
				middle + rise * shape(Math.sin(angle)),
				section.z,
			];
		};
		const first = positions.length / 3;
		for (const section of sections) {
			for (let k = 0; k < ring; k++) positions.push(...point(section, k));
		}
		for (let r = 0; r < sections.length - 1; r++) {
			for (let k = 0; k < ring; k++) {
				const a = first + r * ring + k;
				const b = first + r * ring + ((k + 1) % ring);
				const c = b + ring;
				const d = a + ring;
				// Each ring runs anticlockwise seen from the nose, so this winding faces out.
				indices.push(a, b, c, a, c, d);
			}
		}
		// The tail: a flat face with places of its own, or a point.
		const tail = sections[0] as HullSection;
		const tailMiddle = positions.length / 3;
		positions.push(across, (tail.top + tail.bottom) / 2, tail.z - (part.flatTail ? 0 : 0.05));
		const tailRing = positions.length / 3;
		if (part.flatTail) for (let k = 0; k < ring; k++) positions.push(...point(tail, k));
		for (let k = 0; k < ring; k++) {
			const a = part.flatTail ? tailRing + k : first + k;
			const b = part.flatTail ? tailRing + ((k + 1) % ring) : first + ((k + 1) % ring);
			indices.push(tailMiddle, b, a);
		}
		// The nose closes to a point just ahead of its last section.
		const nose = sections[sections.length - 1] as HullSection;
		const tip = positions.length / 3;
		positions.push(across, (nose.top + nose.bottom) / 2, nose.z + 0.08);
		const last = first + (sections.length - 1) * ring;
		for (let k = 0; k < ring; k++) indices.push(tip, last + k, last + ((k + 1) % ring));
	}
	return { positions, indices };
}

/**
 * The sections of a flying car's body in the lane hull's units: a cut-off tail, where the tail
 * lights sit, a long waist and a nose that tapers to a point. The beltline sits at 0.66.
 */
export const FLYING_CAR_BODY: readonly HullSection[] = [
	{ z: -2.0, half: 0.62, bottom: 0.22, top: 0.5 },
	{ z: -1.75, half: 0.86, bottom: 0.14, top: 0.62 },
	{ z: -1.1, half: 0.97, bottom: 0.1, top: 0.66 },
	{ z: -0.2, half: 0.97, bottom: 0.1, top: 0.66 },
	{ z: 0.8, half: 0.9, bottom: 0.12, top: 0.6 },
	{ z: 1.5, half: 0.7, bottom: 0.16, top: 0.48 },
	{ z: 1.85, half: 0.45, bottom: 0.2, top: 0.38 },
	{ z: 2.0, half: 0.2, bottom: 0.25, top: 0.31 },
];

/** The sections of a flying car's canopy: a bubble on the beltline, from behind the waist to the bonnet. */
export const FLYING_CAR_CANOPY: readonly HullSection[] = [
	{ z: -1.05, half: 0.25, bottom: 0.6, top: 0.68 },
	{ z: -0.75, half: 0.48, bottom: 0.6, top: 0.94 },
	{ z: -0.2, half: 0.55, bottom: 0.6, top: 1.08 },
	{ z: 0.35, half: 0.52, bottom: 0.6, top: 1.04 },
	{ z: 0.8, half: 0.4, bottom: 0.6, top: 0.86 },
	{ z: 1.05, half: 0.22, bottom: 0.6, top: 0.66 },
];

/** The sections of one of a flying car's hover pods, slim and long, along each flank. */
export const FLYING_CAR_POD: readonly HullSection[] = [
	{ z: -1.95, half: 0.1, bottom: 0.2, top: 0.36 },
	{ z: -1.6, half: 0.16, bottom: 0.14, top: 0.42 },
	{ z: 0.2, half: 0.15, bottom: 0.15, top: 0.41 },
	{ z: 0.75, half: 0.06, bottom: 0.24, top: 0.32 },
];
/** How far each hover pod sits from the middle, in the lane hull's units. */
export const FLYING_CAR_POD_X = 0.9;

/**
 * Builds a flying car for the lanes: a smooth body with a cut-off tail and a pointed nose, a
 * bubble canopy and, at `full` detail, two hover pods along its flanks. It keeps the lane hull's
 * space and size, so the add-on's surface finds its tail lights, its nose lamps, its canopy and
 * its lower edge where it finds the lane hull's. `light` takes fewer points round each section and
 * leaves out the pods, for the preset that phones run.
 */
export function createFlyingCarHull(
	ctx: SketchContext,
	size: VehicleSize = DEFAULT_VEHICLE,
	detail: HullDetail = 'full',
): MeshGeometry {
	const full = detail === 'full';
	const parts: HullPart[] = [
		{ sections: FLYING_CAR_BODY, ring: full ? 14 : 8, squareness: 2.6, flatTail: true },
		{ sections: FLYING_CAR_CANOPY, ring: full ? 10 : 6, squareness: 2.2, flatTail: false },
	];
	if (full) {
		for (const side of [-1, 1])
			parts.push({
				sections: FLYING_CAR_POD,
				x: side * FLYING_CAR_POD_X,
				ring: 8,
				squareness: 2,
				flatTail: false,
			});
	}
	const { positions, indices } = loftHull(parts);
	const sx = size.halfWidth / DEFAULT_VEHICLE.halfWidth;
	const sy = size.height / DEFAULT_VEHICLE.height;
	const sz = size.halfLength / DEFAULT_VEHICLE.halfLength;
	const uvs = new Float32Array((positions.length / 3) * 2);
	for (let k = 0; k < positions.length; k += 3) {
		positions[k] = (positions[k] as number) * sx;
		positions[k + 1] = (positions[k + 1] as number) * sy;
		positions[k + 2] = (positions[k + 2] as number) * sz;
		uvs[(k / 3) * 2] = ((positions[k] as number) + 1) * 0.5;
		uvs[(k / 3) * 2 + 1] = positions[k + 1] as number;
	}
	// The hull keeps the automatic levels for a still copy. The lanes' material moves each copy in
	// its shader, and the engine plans no levels for a mesh that such a material draws.
	return ctx.geometry.fromArrays({
		positions: new Float32Array(positions),
		uvs,
		indices: new Uint32Array(indices),
		computeNormals: true,
	});
}
