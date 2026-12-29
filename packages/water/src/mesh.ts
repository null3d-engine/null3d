// The surface's mesh: a strip along a river's middle line, or a grid over a lake's bounds with the
// cells outside its shore left out. Both carry the current in their texture coordinates, so the
// surface shader drifts its ripples and its foam the way the water runs at each point, and the body
// that each vertex belongs to, so the shader knows which pixels of a junction the mesh draws.
import type { MeshArrays } from '@null3d/engine';
import { error } from './error';
import { checkLipForm, lipOut, type WaterLip } from './lip';
import {
	fromShore,
	type LakeShape,
	type RiverShape,
	type WaterBody,
	type WaterShape,
} from './shape';

/** The most meters between two cross sections of a river's mesh. */
const STEP = 2;
/** The cross sections that a river's mesh takes across its width, fine enough for the short waves. */
const ACROSS = 16;
/** The meters between two lines of a lake's mesh grid. */
const CELL = 2;
/**
 * How far past a lake's shore its mesh reaches, in grid cells. A scene's own ground seldom meets the
 * water exactly on the outline, so the surface fades against the bed there rather than ending on
 * the grid's stepped edge.
 */
const SHORE_CELLS = 2;
/** How far past a river's half width its mesh reaches, as a factor, which covers the shore band. */
const REACH = 1.36;
/** How much of the way to a neighbor's line a cut section goes, so its triangles keep some area. */
const CUT = 0.999;

/**
 * How fine a mesh is: the meters along a river, the sections across it, and a lake's grid cell.
 *
 * @category api/water
 */
export interface MeshDetail {
	/** The most meters between two cross sections along a river. It is 2 by default. */
	step?: number;
	/** The sections across a river's width. It is 16 by default. */
	across?: number;
	/** The meters between two lines of a lake's grid. It is 2 by default. */
	cell?: number;
	/**
	 * How far past a river's half width its mesh reaches, as a factor, from 1. It is 1.36 by
	 * default, which covers the band where the shore fades. A bed that the water reads itself ends
	 * the surface, so a sheet of exactly the half width takes 1.
	 */
	reach?: number;
}

/** A mesh's vertices and indices, built into arrays that the add-on fills once. */
interface Builder {
	positions: number[];
	normals: number[];
	uvs: number[];
	uvs1: number[];
	/** White with the bed's depth in its alpha, or undefined when the surface reads the scene's depth. */
	colors?: number[];
	indices: number[];
}

/** A builder with nothing in it. */
function builder(bed: boolean): Builder {
	return {
		positions: [],
		normals: [],
		uvs: [],
		uvs1: [],
		...(bed && { colors: [] }),
		indices: [],
	};
}

/**
 * Adds one vertex and returns its index. The first texture coordinate holds the current's speed and
 * the body's number, counted from 1, which the junction map names as the owner of its texels. With
 * `bed`, the vertex color holds the bed's depth, in its alpha, for the surface to read.
 */
function vertex(
	b: Builder,
	x: number,
	y: number,
	z: number,
	speed: number,
	dx: number,
	dz: number,
	body: number,
	depth = 0,
): number {
	const index = b.positions.length / 3;
	b.positions.push(x, y, z);
	b.normals.push(0, 1, 0);
	b.uvs.push(speed, body + 1);
	// The current's direction, which the surface function reads from 0 to 1 in each axis.
	b.uvs1.push(dx * 0.5 + 0.5, dz * 0.5 + 0.5);
	b.colors?.push(1, 1, 1, depth);
	return index;
}

/** The mesh arrays that a builder holds. */
function arrays(b: Builder): MeshArrays {
	return {
		positions: new Float32Array(b.positions),
		normals: new Float32Array(b.normals),
		uvs: new Float32Array(b.uvs),
		uvs1: new Float32Array(b.uvs1),
		...(b.colors && { colors: new Float32Array(b.colors) }),
		indices: new Uint32Array(b.indices),
	};
}

/** One cross section of a river's strip. */
interface Section {
	readonly x: number;
	readonly z: number;
	/** The current's direction, as a unit vector. */
	readonly dx: number;
	readonly dz: number;
	/** The direction across the river along which the section lies, as a unit vector. */
	nx: number;
	nz: number;
	/** How far it reaches against that direction, and along it, in meters. */
	before: number;
	after: number;
}

/** Cuts the side of a section that reaches `at` meters along its direction, or further. */
function cut(section: Section, at: number): void {
	if (at >= 0) section.after = Math.min(section.after, at * CUT);
	else section.before = Math.min(section.before, -at * CUT);
}

/**
 * Where the lines of two neighboring sections meet, as the meters along each one's direction from the
 * middle line, written into `out`. False where neither section reaches the other's line.
 */
function meet(a: Section, b: Section, out: [number, number]): boolean {
	const turn = a.nx * b.nz - a.nz * b.nx;
	if (Math.abs(turn) < 1e-9) return false;
	const ex = b.x - a.x;
	const ez = b.z - a.z;
	out[0] = (ex * b.nz - ez * b.nx) / turn;
	out[1] = (ex * a.nz - ez * a.nx) / turn;
	const reaches = (s: Section, at: number) => at < s.after && at > -s.before;
	return reaches(a, out[0]) || reaches(b, out[1]);
}

/**
 * Ends each section where it meets its neighbor's line, so the triangles between two sections do not
 * turn over. On the inside of a bend tighter than the river is wide, the sections would cross, and the
 * surface would fold over its own back. The water past such a cut lies nearer to another part of the
 * river, whose own sections draw it. At a corner of the middle line, a section that meets another
 * lies halfway through the turn first. A single corner sharper than a right angle can still fold where
 * the sections lie about half the river's width apart, or further, so a sharp hairpin needs more than
 * one point. A river without such a bend keeps every section.
 */
function trim(list: Section[]): void {
	const at: [number, number] = [0, 0];
	const meets = list.map(
		(section, i) => i + 1 < list.length && meet(section, list[i + 1] as Section, at),
	);
	if (!meets.includes(true)) return;
	const across = list.map(({ nx, nz }) => [nx, nz] as const);
	for (let i = 1; i + 1 < list.length; i++) {
		if (!meets[i - 1] && !meets[i]) continue;
		const [ax, az] = across[i - 1] as readonly [number, number];
		const [bx, bz] = across[i] as readonly [number, number];
		const length = Math.hypot(ax + bx, az + bz);
		if (length < 1e-6) continue;
		const section = list[i] as Section;
		section.nx = (ax + bx) / length;
		section.nz = (az + bz) / length;
	}
	for (let i = 0; i + 1 < list.length; i++) {
		const [a, b] = [list[i] as Section, list[i + 1] as Section];
		if (!meet(a, b, at)) continue;
		cut(a, at[0]);
		cut(b, at[1]);
	}
}

/**
 * The cross sections of a river, subdivided so that no two lie more than `step` meters apart. Each
 * lies square to the middle line, and ends where the next one would cross it.
 */
function sections(shape: RiverShape, step: number, reach: number): Section[] {
	const sections: Section[] = [];
	const { middle } = shape;
	const width = (index: number) =>
		typeof shape.halfWidth === 'number' ? shape.halfWidth : (shape.halfWidth[index] as number);
	for (let i = 0; i + 1 < middle.length; i++) {
		const [ax, az] = middle[i] as readonly [number, number];
		const [bx, bz] = middle[i + 1] as readonly [number, number];
		const length = Math.hypot(bx - ax, bz - az);
		const dx = (bx - ax) / length;
		const dz = (bz - az) / length;
		const count = Math.max(1, Math.ceil(length / step));
		for (let k = 0; k < count; k++) {
			const share = k / count;
			const span = (width(i) + (width(i + 1) - width(i)) * share) * reach;
			sections.push({
				x: ax + (bx - ax) * share,
				z: az + (bz - az) * share,
				dx,
				dz,
				nx: -dz,
				nz: dx,
				before: span,
				after: span,
			});
		}
	}
	const last = middle.length - 1;
	const [lx, lz] = middle[last] as readonly [number, number];
	const [px, pz] = middle[last - 1] as readonly [number, number];
	const length = Math.hypot(lx - px, lz - pz);
	const dx = (lx - px) / length;
	const dz = (lz - pz) / length;
	const span = width(last) * reach;
	sections.push({ x: lx, z: lz, dx, dz, nx: -dz, nz: dx, before: span, after: span });
	trim(sections);
	return sections;
}

/** The places across a section, from -1 to 1, in even steps. */
function evenPlaces(across: number): number[] {
	return Array.from({ length: across + 1 }, (_, j) => (j / across) * 2 - 1);
}

/**
 * The places across a section that ends on a lip: the even steps, and one for each point of the lip's
 * line. The section and the lip may lie at an angle, so the way along the section is longer than the
 * way across the lip that it covers.
 */
function lipPlaces(across: number, section: Section, lip: WaterLip): number[] {
	const places = evenPlaces(across);
	const [middle] = lipFrame(lip, section.x, section.z);
	const covers = lipFrame(lip, section.x + section.nx, section.z + section.nz)[0] - middle;
	for (const [at] of lip.lipForm ?? []) {
		const offset = (at - middle) / covers;
		const place = offset / (offset < 0 ? section.before : section.after);
		if (Math.abs(place) < 1 && !places.some((other) => Math.abs(other - place) < 1e-4))
			places.push(place);
	}
	return places.sort((a, b) => a - b);
}

/** The point at a place across a section, from -1 to 1. */
function sectionPoint(section: Section, place: number): [number, number] {
	const span = place * (place < 0 ? section.before : section.after);
	return [section.x + section.nx * span, section.z + section.nz * span];
}

/** The point of a lip's line that lies straight along the lip's direction from a point. */
function ontoLip(lip: WaterLip, x: number, z: number): [number, number] {
	const [across, stands] = lipFrame(lip, x, z);
	const [dx, dz] = lip.direction;
	const moved = (lipOut(lip.lipForm, across) - stands) / Math.hypot(dx, dz);
	return [x + dx * moved, z + dz * moved];
}

/** Where a point lies from a lip's middle: how far across, to the water's right, and how far out. */
function lipFrame({ lip, direction }: WaterLip, x: number, z: number): [number, number] {
	const length = Math.hypot(direction[0], direction[1]);
	const [dx, dz] = [direction[0] / length, direction[1] / length];
	const [ox, oz] = [x - lip[0], z - lip[1]];
	return [oz * dx - ox * dz, ox * dx + oz * dz];
}

/** Checks a lip's numbers, and that it points out of the end of a river. */
function checkLip(lip: WaterLip, end: Section, before: Section): void {
	const [x, z] = lip.direction;
	if (![...lip.lip, x, z].every(Number.isFinite) || Math.hypot(x, z) < 1e-6)
		throw error("a river's lip needs a finite place and a direction");
	checkLipForm(lip.lipForm);
	const reach = lipFrame(lip, end.x, end.z)[1] - lipFrame(lip, before.x, before.z)[1];
	if (reach <= 0) throw error("a river's lip must point out of the river's end");
}

/**
 * The straight line behind an uneven lip, as a lip of its own: half way from the lip's deepest notch to
 * the section before it, where the two lie closest. The river's last strip then runs from a straight
 * line to the lip along the lip's own direction, so no notch folds it, however far the lip slants. A
 * lip that reaches back to the section before it throws.
 */
function lineBehind(
	lip: WaterLip,
	places: readonly number[],
	end: Section,
	before: Section,
): WaterLip {
	const { direction, lipForm = [] } = lip;
	const deepest = lipForm.length > 0 ? Math.min(...lipForm.map(([, out]) => out)) : 0;
	const notch: WaterLip = { ...lip, lipForm: [[0, deepest]] };
	const [ox, oz] = [end.x - before.x, end.z - before.z];
	const [dx, dz] = direction;
	const steepness = (dx * ox + dz * oz) / Math.hypot(dx, dz);
	// The section before must also lie behind the line along its whole width, past the lip's ends too.
	let room = Infinity;
	for (const side of [-1, 1])
		room = Math.min(room, deepest - lipFrame(lip, ...sectionPoint(before, side))[1]);
	for (const place of places) {
		const [x, z] = ontoLip(notch, ...sectionPoint(end, place));
		room = Math.min(room, ((x - before.x) * ox + (z - before.z) * oz) / steepness);
	}
	if (room <= 0)
		throw error(
			"a river's lip, with its notches, must end before the mesh's next section: give a longer last step",
		);
	return { ...lip, lipForm: [[0, deepest - room / 2]] };
}

/** One row of a river's vertices: its section, its places across, and the lip that it lies on, if any. */
interface Row {
	readonly section: Section;
	readonly places: readonly number[];
	readonly lip?: WaterLip;
}

/** The rows that end a river on a lip, from the lip inward: an uneven one has a straight one behind it. */
function lipRows(lip: WaterLip, { section, places: even }: Row, { section: before }: Row): Row[] {
	checkLip(lip, section, before);
	const places = lipPlaces(even.length - 1, section, lip);
	const behind = lineBehind(lip, places, section, before);
	const edge = { section, places, lip };
	return lip.lipForm?.length ? [edge, { section, places, lip: behind }] : [edge];
}

/** The surface's mesh for a river: a strip that follows its middle line, with the current in
 * it. At a lip the strip ends on the lip's line, with a vertex at each of the line's points. */
function riverMesh(
	shape: RiverShape,
	bodyOf: WaterBody,
	level: number,
	step: number,
	across: number,
	reach: number,
	speed: number,
	body: number,
	bed: boolean,
): MeshArrays {
	const even = evenPlaces(across);
	const list: Row[] = sections(shape, step, reach).map((section) => ({ section, places: even }));
	const b = builder(bed);
	const current = shape.current;
	const last = list.length - 1;
	const { start, end } = shape.lips ?? {};
	// The river's end comes first, so the rows at its start keep their places in the list.
	if (end)
		list.splice(last, 1, ...lipRows(end, list[last] as Row, list[last - 1] as Row).reverse());
	if (start) list.splice(0, 1, ...lipRows(start, list[0] as Row, list[1] as Row));
	const starts: number[] = [];
	for (const { section, places, lip } of list) {
		starts.push(b.positions.length / 3);
		for (const place of places) {
			let [x, z] = sectionPoint(section, place);
			if (lip) [x, z] = ontoLip(lip, x, z);
			// A current of its own is read at each vertex, so a river whose flow does not follow
			// its middle line still carries every part of the surface at its own speed.
			let vx = section.dx * speed;
			let vz = section.dz * speed;
			if (current) [vx, vz] = current(x, z);
			const length = Math.hypot(vx, vz);
			const moving = length > 1e-5;
			vertex(
				b,
				x,
				level,
				z,
				length,
				moving ? vx / length : 1,
				moving ? vz / length : 0,
				body,
				bed ? bodyOf.depthAt(x, z) : 0,
			);
		}
	}
	for (let i = 0; i + 1 < list.length; i++) {
		// The strip between two sections steps across on the side that lags, so a section with more
		// vertices than its neighbor joins it with no gap. Each triangle faces up.
		const [near, far] = [(list[i] as Row).places, (list[i + 1] as Row).places];
		let [n, f] = [0, 0];
		while (n + 1 < near.length || f + 1 < far.length) {
			const a = (starts[i] as number) + n;
			const c = (starts[i + 1] as number) + f;
			if ((near[n + 1] ?? 2) <= (far[f + 1] ?? 2)) {
				b.indices.push(a, a + 1, c);
				n++;
			} else {
				b.indices.push(a, c + 1, c);
				f++;
			}
		}
	}
	return arrays(b);
}

/**
 * The surface's mesh for a lake: a grid over its bounds and a band past them, with the cells that lie
 * outside the band past its shore left out.
 */
function lakeMesh(
	shape: LakeShape,
	body: WaterBody,
	level: number,
	cell: number,
	index: number,
	bed: boolean,
): MeshArrays {
	const reach = SHORE_CELLS * cell;
	const minX = body.minX - reach;
	const minZ = body.minZ - reach;
	const nx = Math.max(1, Math.ceil((body.maxX + reach - minX) / cell));
	const nz = Math.max(1, Math.ceil((body.maxZ + reach - minZ) / cell));
	const dx = (body.maxX + reach - minX) / nx;
	const dz = (body.maxZ + reach - minZ) / nz;
	const b = builder(bed);
	const row = nx + 1;
	// Each grid point that lies over the water, or within the band past the shore.
	const near = new Uint8Array(row * (nz + 1));
	for (let j = 0; j <= nz; j++)
		for (let i = 0; i <= nx; i++) {
			const x = minX + i * dx;
			const z = minZ + j * dz;
			// A lake stills its water, so the surface holds no direction, and the shader ignores both.
			vertex(b, x, level, z, 0, 1, 0, index, bed ? body.depthAt(x, z) : 0);
			near[j * row + i] = body.contains(x, z) || fromShore(shape.shore, x, z) < reach ? 1 : 0;
		}
	for (let j = 0; j < nz; j++)
		for (let i = 0; i < nx; i++) {
			// A cell draws when any of its corners lies in the band, so the surface fades against the
			// scene's own bed instead of ending on the grid's line.
			const a = j * row + i;
			if (!near[a] && !near[a + 1] && !near[a + row] && !near[a + row + 1]) continue;
			b.indices.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
		}
	return arrays(b);
}

/** The bytes of one array that a water mesh was made from: a typed array's bytes, or four a number. */
function arrayBytes(values: unknown): number {
	if (values === undefined) return 0;
	const array = values as { readonly byteLength?: number; readonly length?: number };
	return array.byteLength ?? (array.length ?? 0) * 4;
}

/** The bytes of the arrays of one mesh that the add-on made. */
export function meshArrayBytes(mesh: MeshArrays): number {
	return (
		arrayBytes(mesh.positions) +
		arrayBytes(mesh.normals) +
		arrayBytes(mesh.uvs) +
		arrayBytes(mesh.uvs1) +
		arrayBytes(mesh.colors) +
		arrayBytes(mesh.indices)
	);
}

/**
 * The surface's mesh for one water body, at the height of its surface. A river's mesh follows its
 * middle line and carries the current in its second texture coordinate for the shader to drift
 * with. A lake's mesh is a grid over its bounds, and a still one. `index` is the body's place in
 * the water's list of bodies. With `bed`, each vertex also carries the bed's depth for the surface
 * to read in place of the scene's own.
 */
export function bodyMesh(
	shape: WaterShape,
	body: WaterBody,
	level: number,
	detail: MeshDetail,
	index = 0,
	bed = false,
): MeshArrays {
	const step = detail.step ?? STEP;
	const across = detail.across ?? ACROSS;
	const cell = detail.cell ?? CELL;
	const reach = detail.reach ?? REACH;
	if (shape.kind === 'river')
		return riverMesh(shape, body, level, step, across, reach, shape.speed ?? 0.35, index, bed);
	return lakeMesh(shape, body, level, cell, index, bed);
}
