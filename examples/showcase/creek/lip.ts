// The rock at each lip, where the creek leaves the cliff: a fine mesh of broken stone that takes the
// place of the ground's coarse edge there. Its top runs on from the bed in small worn steps and
// hollows, its edge is notched, and under each notch a lower step stands out before the face drops
// away behind the falling water. It stays under the sheet of water all over, so the creek passes it
// whole, and it buries its back in the bed, its sides in the banks and its foot in the cliff's wall.
import { type MeshArrays, math, type SketchContext } from '@null3d/engine';
import type { WaterLip } from '@null3d/water';
import { Noise } from '../../lib/procedural';
import { groundHeight, LIP_SEAT, LIPS, streamHalf, streamSlope, streamZ, WATER } from './land';
import { mossyRock, type Scans, standRock } from './surfaces';

const { lerp, smoothstep } = math;

/**
 * The lip's rock, in meters: the least and the most that it reaches up the creek, so
 * its back runs in no line across the bed; how far into its sides it sinks away, in
 * half widths; how deep its back and its sides lie in the ground; how far under the water its highest
 * stone lies; the height of one step and how far the steps swing from the bed; how far back from the
 * edge the rock begins to rise to a sill and where it reaches it, how far under the water the sill
 * lies and how much of that is uneven; the deepest notch in its edge; the least and the most that the
 * face drops to the step under a notch; how far that step stands out past the edge, and how far
 * it falls on the way; how far under the water the groove below a notch starts to run out and ends; the least and the most that its foot lies down, how far back, and how long the face stays
 * upright on the way. The step lies high, so a slanting view through the last of the water meets rock
 * and not the open air past the cliff. The face stays out past the top of the cliff's wall, so that
 * edge draws no level line behind the water.
 */
const LEDGE = {
	from: [1.2, 2.05],
	sides: 0.14,
	buried: 0.14,
	under: 0.07,
	step: 0.07,
	swing: 0.38,
	sill: { from: 0.75, to: 0.25, under: 0.056, uneven: 0.012 },
	notch: 0.16,
	riser: [0.045, 0.075],
	tread: { out: 0.045, fall: 0.015 },
	groove: [0.4, 1.4],
	foot: [1.5, 2.9],
	back: 1.1,
	upright: 5,
} as const;
/** The points of the water's line over a lip: the space between them, and how far they stand out past the rock, in meters. */
const WATER_LINE = { step: 0.18, past: 0.008 } as const;
/** The rows over the top, down the notch, over the step under it and down the face. */
const ROWS = { top: 14, riser: 2, tread: 2, face: 9 } as const;
/** The space between the mesh's columns, in meters. */
const COLUMN = 0.08;
/**
 * The coarser rows and columns of a lip that a page starting in the lowest quality tier builds: about
 * a tenth of the triangles, and the same rock's surface sampled more coarsely (D-590).
 */
const TIER_ROWS = { top: 5, riser: 1, tread: 1, face: 3 } as const;
const TIER_COLUMN = 0.32;
/** Linear colors of the lip's rock: wet and near black in the hollows, a dark warm grey on the ribs. */
const WET = { deep: [0.02, 0.02, 0.0185], proud: [0.062, 0.06, 0.053] } as const;

const noise = new Noise(97);
/** Rounds a height to steps, with a short slope between two of them, so their edges look worn. */
function stepped(height: number, step: number): number {
	const level = height / step;
	const whole = Math.floor(level);
	return step * (whole + smoothstep(level - whole, 0.55, 0.95));
}

/** Where a lip lies: its middle, the way out of the creek, the water's half width and the rock's. */
function lipFrame(lip: number) {
	const slope = streamSlope(lip);
	const away = Math.sign(lip) / Math.hypot(1, slope);
	const half = streamHalf(lip);
	return { ox: away, oz: away * slope, middle: streamZ(lip), half, wide: half * LIP_SEAT.wide };
}

/**
 * How far the rock's edge stands out at a place along a lip, below 0 in a notch. The water has cut the
 * notches, so the banks above it have none, and their outline stays round.
 */
function edgeAt(lip: number, place: number): number {
	const { ox, oz, middle, half, wide } = lipFrame(lip);
	const cut = Math.max(
		0,
		noise.value2(place * 1.9 + lip, 13) + 0.6 * noise.value2(place * 5.7, 23),
	);
	const dry = smoothstep(
		groundHeight(lip - oz * place, middle + ox * place),
		WATER - 0.1,
		WATER + 0.08,
	);
	const side = smoothstep(wide - Math.abs(place), 0, LEDGE.sides * half);
	return -LEDGE.notch * Math.min(1, stepped(1.9 * cut, 0.34)) * side * (1 - dry);
}

/**
 * The line that the water leaves a lip on, which the creek's sheet and its fall share: the rock's
 * edge, a hair past the farthest stone near each point. No rock stands through the falling water, and
 * the sheet shows no strip of open air past the rock.
 */
export function waterLip(lip: number): WaterLip {
	const { ox, oz, middle, half } = lipFrame(lip);
	const { step, past } = WATER_LINE;
	const count = Math.ceil((2 * half) / step);
	return {
		lip: [lip, middle],
		direction: [ox, oz],
		lipForm: Array.from({ length: count + 1 }, (_, k): [number, number] => {
			const place = half * ((2 * k) / count - 1);
			const near = [-0.5, -0.25, 0, 0.25, 0.5].map((share) => edgeAt(lip, place + share * step));
			return [place, past + Math.max(...near)];
		}),
	};
}

/** The arrays of one lip's rock. The lip's edge runs square to the way the creek leaves. */
export function lipLedge(lip: number, coarser = false): MeshArrays {
	const { ox, oz, middle, half, wide } = lipFrame(lip);
	const layout = coarser ? TIER_ROWS : ROWS;
	const columns = Math.ceil((2 * wide) / (coarser ? TIER_COLUMN : COLUMN)) + 1;
	const last = layout.top + layout.riser + layout.tread + layout.face;
	const rows = last + 1;
	const positions = new Float32Array(columns * rows * 3);
	const colors = new Float32Array(columns * rows * 3);
	/** The height of the lip's top at a place along the edge and out from it. */
	const top = (along: number, out: number): number => {
		const ground = groundHeight(lip - oz * along + ox * out, middle + ox * along + oz * out);
		const rough =
			noise.fbm2(along * 1.5 + lip, out * 1.9 + 7, 3) +
			0.35 * noise.value2(along * 5.3 + 3, out * 4.1 + lip);
		const broken =
			stepped(LEDGE.swing * rough, LEDGE.step) + 0.02 * noise.value2(along * 11, out * 11);
		const bed = Math.min(ground + broken, WATER - LEDGE.under);
		// The edge rises close under the water. A low view through the last of the creek then meets rock
		// and not the open air past the cliff.
		const sill =
			WATER - LEDGE.sill.under + LEDGE.sill.uneven * noise.value2(along * 6.1 + 13, out * 5.3);
		const wet = lerp(bed, sill, smoothstep(out, -LEDGE.sill.from, -LEDGE.sill.to));
		// On the banks the rock follows the ground up out of the water.
		return lerp(wet, ground + broken * 0.6, smoothstep(ground, WATER - 0.1, WATER + 0.08));
	};
	for (let column = 0; column < columns; column++) {
		const place = -wide + (2 * wide * column) / (columns - 1);
		// The rock shows in full over the water's width and sinks into the ground at its sides.
		const side = smoothstep(wide - Math.abs(place), 0, LEDGE.sides * half);
		const edge = edgeAt(lip, place);
		const riser = lerp(
			LEDGE.riser[0],
			LEDGE.riser[1],
			smoothstep(noise.value2(place * 2.7, 31), -0.3, 0.4),
		);
		const lipTop = top(place, edge);
		const start = lerp(...LEDGE.from, 0.5 + 0.5 * noise.fbm2(place * 0.9 + lip, 51, 2));
		const foot = lerp(...LEDGE.foot, side * (0.5 + 0.7 * noise.fbm2(place * 1.2 + lip, 61, 2)));
		for (let row = 0; row < rows; row++) {
			let out: number;
			let y: number;
			const wander = noise.value2(place * 4.3 + 17, row * 0.8);
			if (row <= layout.top) {
				const t = row / layout.top;
				out = lerp(-start, edge, 1 - (1 - t) ** 1.4);
				const buried = Math.max(1 - side, 1 - smoothstep(t, 0, 0.2));
				y = top(place, out) - LEDGE.buried * buried;
			} else if (row <= layout.top + layout.riser) {
				const t = (row - layout.top) / layout.riser;
				out = edge + 0.02 * wander * t;
				y = lipTop - riser * t;
			} else if (row <= layout.top + layout.riser + layout.tread) {
				const t = (row - layout.top - layout.riser) / layout.tread;
				out = edge + (LEDGE.tread.out + 0.01 * wander) * t;
				y = lipTop - riser - LEDGE.tread.fall * t * (1 + wander);
			} else {
				const t = (row - last + layout.face) / layout.face;
				// The face breaks into blocks that only ever step back from the water.
				const block = 0.16 * (0.5 + stepped(noise.value2(place * 1.7 + 5, t * 5 + lip), 0.25));
				y = lerp(lipTop - riser - LEDGE.tread.fall, WATER - foot, t) + 0.05 * wander * (1 - t);
				// The water has cut each notch on down the face as a groove, which runs out further down.
				const groove = edge * (1 - smoothstep(WATER - y, ...LEDGE.groove));
				out =
					groove +
					LEDGE.tread.out -
					block * smoothstep(t, 0, 0.3) -
					LEDGE.back * t ** LEDGE.upright;
			}
			if (row > layout.top) y -= LEDGE.buried * (1 - side);
			const v = (row * columns + column) * 3;
			positions[v] = lip - oz * place + ox * out;
			positions[v + 1] = y;
			positions[v + 2] = middle + ox * place + oz * out;
			const light =
				(0.5 + noise.fbm2(place * 2.3 + 41, row * 0.35, 3)) * (row > layout.top ? 0.6 : 1);
			for (let c = 0; c < 3; c++)
				colors[v + c] = lerp(
					WET.deep[c] as number,
					WET.proud[c] as number,
					math.clamp(light, 0, 1),
				);
		}
	}
	const indices = new Uint32Array((columns - 1) * (rows - 1) * 6);
	let i = 0;
	for (let row = 0; row < rows - 1; row++)
		for (let column = 0; column < columns - 1; column++) {
			const a = row * columns + column;
			const b = a + columns;
			indices.set([a, a + 1, b, a + 1, b + 1, b], i);
			i += 6;
		}
	return { positions, normals: gridNormals(positions, columns, rows), colors, indices };
}

/** The normals of an open grid of rows, each from its neighbors along its row and down its column. */
function gridNormals(positions: Float32Array, columns: number, rows: number): Float32Array {
	const normals = new Float32Array(positions.length);
	const at = (row: number, column: number, axis: number) =>
		positions[(row * columns + column) * 3 + axis] as number;
	for (let row = 0; row < rows; row++)
		for (let column = 0; column < columns; column++) {
			const [left, right] = [Math.max(0, column - 1), Math.min(columns - 1, column + 1)];
			const [up, down] = [Math.max(0, row - 1), Math.min(rows - 1, row + 1)];
			const ax = at(row, right, 0) - at(row, left, 0);
			const ay = at(row, right, 1) - at(row, left, 1);
			const az = at(row, right, 2) - at(row, left, 2);
			const dx = at(down, column, 0) - at(up, column, 0);
			const dy = at(down, column, 1) - at(up, column, 1);
			const dz = at(down, column, 2) - at(up, column, 2);
			const [nx, ny, nz] = [ay * dz - az * dy, az * dx - ax * dz, ax * dy - ay * dx];
			const size = Math.hypot(nx, ny, nz) || 1;
			normals.set([nx / size, ny / size, nz / size], (row * columns + column) * 3);
		}
	return normals;
}

/** Stands the rock of both lips. It wears the cliff's own rock, wet at the water. */
export function createLips(
	{ scene, geometry, materials }: SketchContext,
	scans: Scans,
	/** True at a page start in the lowest quality tier, which builds the lips coarser (D-590). */
	coarser = false,
): void {
	const material = mossyRock(materials, scans, {
		rockTile: 1.8,
		relief: 1.4,
		cracks: 0.7,
		wet: 0.9,
		growth: 0,
		// The rock leaves the bed at a slant, so the bed's gravel runs up it and thins out toward the edge.
		foot: 0.12,
		drowned: 1,
		splash: 4,
	});
	// The rock lies level with the bed's gravel, so a simpler mesh of it would stand above the gravel in
	// the shadow pass and lay its own shadow there.
	for (const lip of [LIPS.west, LIPS.east])
		standRock(scene, geometry.fromArrays({ ...lipLedge(lip, coarser), levels: false }), material);
}
