// The island's cloth: a flag and a line of pennants on the harbor's steps, pennants between the
// square's lamps, and washing over the lane. The cloth add-on moves all of it in the island's one
// wind: it solves what is near the camera and in view, and bends the rest in the vertex shader.
import { createCloth } from '@null3d/cloth';
import { type Camera, math, type SketchContext } from '@null3d/engine';
import type { Wind } from '@null3d/wind';
import { palmFlag } from '../../lib/palm-flag';
import { build, type Color, finish } from './kit';
import { tube } from './mooring';
import { drawnGround, SQUARE } from './plan';
import { QUAY_TOP } from './quayside';
import { streetLampPlaces } from './town';

type Place = readonly [x: number, y: number, z: number];

/** The flagpole's foot and height, and those of the mast that holds the harbor's pennants with it. */
const POLE = { at: [-108.6, QUAY_TOP, 279.6], high: 8.6 } as const;
const MAST = { at: [-99.4, QUAY_TOP, 279.6], high: 4.6 } as const;
/** The height at which the harbor's pennants leave the flagpole, over its foot, in meters. */
const TIED = 4.9;
/** The flag's width and height, in meters, and the size of its picture in texels. */
const FLAG = [2.7, 1.75] as const;
const FLAG_TEXELS = [384, 256] as const;

/** The height at which a pennant line leaves a lamp's post, over the lamp's foot, in meters. */
const LINE_HIGH = 3.4;
/** How far a line of pennants hangs in its middle, as a share of its length. */
const LINE_SAG = 0.05;
/** The pennants' faded colors, in turn. */
const PENNANTS = ['#e9dfc8', '#8e2a26', '#d39a3c', '#4d7286', '#e9dfc8', '#59704f'];

/** One thing on a washing line: where it starts along it, its width, its drop and its colors. */
interface Washing {
	readonly from: number;
	readonly wide: number;
	readonly drop: number;
	readonly colors: readonly string[];
	/** A shirt hangs by its open arms, which add to its width, and trousers hang by their waist. */
	readonly cut?: 'shirt' | 'trousers';
}

/** The lines over the lane, from a hook in a wall to the top of a pole on the other side. */
const LINES: readonly { from: Place; to: Place; washing: readonly Washing[] }[] = [
	{
		from: [-126.55, 12.1, 180.6],
		to: [-119.6, 12, 181.2],
		washing: [
			{ from: 0.6, wide: 1.6, drop: 1.25, colors: ['#e9e4d8'] },
			{ from: 2.65, wide: 0.5, drop: 0.7, colors: ['#6f8fa3'], cut: 'shirt' },
			{ from: 3.75, wide: 0.5, drop: 0.98, colors: ['#5b6470'], cut: 'trousers' },
			{ from: 4.55, wide: 0.45, drop: 0.62, colors: ['#e3d8c0', '#a8584a', '#e3d8c0'] },
			{ from: 5.35, wide: 1, drop: 0.8, colors: ['#cba566'] },
		],
	},
	{
		from: [-127.7, 11.1, 191.2],
		to: [-119.8, 11, 189.4],
		washing: [
			{ from: 1.2, wide: 0.48, drop: 0.68, colors: ['#e6e2d8'], cut: 'shirt' },
			{ from: 2.3, wide: 1.7, drop: 1.2, colors: ['#d9c9c0'] },
			{ from: 4.45, wide: 0.42, drop: 0.6, colors: ['#8ba08a'] },
			{ from: 5.3, wide: 0.5, drop: 0.7, colors: ['#a8705e'], cut: 'shirt' },
		],
	},
];
/** How far a line of washing hangs in its middle, in meters, and how far below it the cloth starts. */
const SAG = 0.24;
const PEGGED = 0.025;
/** The line's radius, a peg's height and half its thickness, and the most that two pegs stand apart. */
const CORD = 0.005;
const PEG = { high: 0.075, half: 0.007, gap: 0.42 } as const;
/** A shirt arm's length, how far it reaches under the body, and its drop at both ends, in meters. */
const ARM = { long: 0.2, under: 0.07, body: 0.23, end: 0.17 } as const;
/** The share of the island's wind that reaches the lane, and the square between its houses. */
const LANE_AIR = 0.6;
const SQUARE_AIR = 0.7;
/** The distance past which a piece's shadow keeps still, in meters: a moving one draws in each frame. */
const SHADOW_SWAY = 12;

/** The gray of weathered wood and of iron, as linear colors. */
const WOOD: Color = [0.27, 0.23, 0.18];
const IRON: Color = [0.06, 0.055, 0.05];
/** The linear colors of the washing line and of its pegs. */
const ROPE: Color = [0.55, 0.52, 0.45];
const PALE_WOOD: Color = [0.5, 0.36, 0.2];
/** The straight pieces that a washing line bends in. */
const CORD_PIECES = 16;
/** The drop of a piece of washing at its two sides, in meters. */
type Drops = readonly [left: number, right: number];

/** The pairs of the square's lamps that a pennant line joins: neighbors round its open sides. */
export function pennantLines(): {
	from: Place;
	to: Place;
}[] {
	const lamps = streetLampPlaces()
		.filter(
			({ x, z }) =>
				Math.abs(x - SQUARE.x) < SQUARE.hx + 2 && Math.abs(z - SQUARE.z) < SQUARE.hz + 2,
		)
		// Round the square from the church's side, so the line leaves the church's front open.
		.map(({ x, y, z }) => ({ x, y, z, way: Math.atan2(x - SQUARE.x, -(z - SQUARE.z)) }))
		.sort((a, b) => a.way - b.way);
	const start = lamps.findIndex(({ way }) => way > 0);
	const round = [...lamps.slice(start), ...lamps.slice(0, start)];
	return round.slice(1).map((lamp, k) => {
		const before = round[k] as (typeof round)[number];
		return {
			from: [before.x, before.y + LINE_HIGH, before.z],
			to: [lamp.x, lamp.y + LINE_HIGH, lamp.z],
		};
	});
}

/** A place on a washing line, `along` it in meters and `below` it. */
function onLine(from: Place, to: Place, along: number, below: number): [number, number, number] {
	const t = along / Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
	const y = math.lerp(from[1], to[1], t) - 4 * SAG * t * (1 - t);
	return [math.lerp(from[0], to[0], t), y - below, math.lerp(from[2], to[2], t)];
}

/** Hangs the island's cloth. Call the step it returns once a frame, after the wind's own. */
export function createIslandCloth(
	ctx: SketchContext,
	camera: Camera,
	wind: Wind,
): { update(): void } {
	const { scene, geometry, materials } = ctx;
	const cloth = createCloth(ctx, { camera, wind });
	// Every pole, post and hook is one mesh.
	const stands = build();
	const post = ([x, y, z]: Place, high: number, half: number): void =>
		tube(
			stands,
			[
				[x, y, z],
				[x, y + high * 0.5, z],
				[x, y + high, z],
				[x, y + high + half, z],
			],
			half,
			8,
			WOOD,
		);

	post(POLE.at, POLE.high, 0.045);
	post(MAST.at, MAST.high, 0.035);
	const [px, py, pz] = POLE.at;
	const [mx, my, mz] = MAST.at;
	cloth.flag({
		at: [px, py + POLE.high - 0.15, pz],
		size: [...FLAG],
		map: palmFlag(ctx.textures, ...FLAG_TEXELS),
		through: 0.3,
		swayDistance: SHADOW_SWAY,
	});

	const pennants = (from: Place, to: Place, exposure: number): void => {
		cloth.bunting({
			from: [...from],
			to: [...to],
			sag: LINE_SAG * Math.hypot(to[0] - from[0], to[2] - from[2]),
			colors: PENNANTS,
			exposure,
			swayDistance: SHADOW_SWAY,
		});
	};
	pennants([px, py + TIED, pz], [mx, my + MAST.high - 0.1, mz], 1);
	for (const { from, to } of pennantLines()) pennants(from, to, SQUARE_AIR);

	for (const { from, to, washing } of LINES) {
		const ground = drawnGround(to[0], to[2]);
		post([to[0], ground, to[2]], to[1] - ground + 0.12, 0.035);
		// The hook runs from inside the wall to the line's end.
		const [ax, ay, az] = from;
		tube(stands, [[ax - 0.25, ay, az], from, [ax + 0.04, ay + 0.04, az]], 0.01, 5, IRON);
		const long = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
		const cord = Array.from({ length: CORD_PIECES + 1 }, (_, k) =>
			onLine(from, to, (long * k) / CORD_PIECES, 0),
		);
		tube(stands, cord, CORD, 4, ROPE);
		const peg = (along: number): void =>
			tube(
				stands,
				[onLine(from, to, along, PEG.high * 0.7), onLine(from, to, along, -PEG.high * 0.3)],
				PEG.half,
				4,
				PALE_WOOD,
			);
		// The line, its pegs and its poles hold still, so the cloth alone is moving cloth.
		const hang = (start: number, wide: number, drops: Drops, colors: readonly string[]): void => {
			const [left, right] = drops;
			cloth.sheet({
				corners: [
					onLine(from, to, start, PEGGED),
					onLine(from, to, start + wide, PEGGED),
					onLine(from, to, start + wide, right),
					onLine(from, to, start, left),
				],
				colors: [...colors],
				exposure: LANE_AIR,
				swayDistance: SHADOW_SWAY,
				pegs: false,
			});
			const gaps = Math.max(1, Math.round(wide / PEG.gap));
			for (let k = 0; k <= gaps; k++) peg(start + math.clamp((wide * k) / gaps, 0.01, wide - 0.01));
		};
		for (const { from: start, wide, drop, colors, cut } of washing) {
			if (cut === 'trousers') {
				hang(start, wide * 0.54, [drop, drop], colors);
				hang(start + wide * 0.46, wide * 0.54, [drop, drop], colors);
				continue;
			}
			hang(start, wide, [drop, drop], colors);
			if (cut !== 'shirt') continue;
			// The body covers the arms' inner ends, so no gap opens between them.
			hang(start - ARM.long, ARM.long + ARM.under, [ARM.end, ARM.body], colors);
			hang(start + wide - ARM.under, ARM.long + ARM.under, [ARM.body, ARM.end], colors);
		}
	}
	scene.createMesh({
		mesh: geometry.fromArrays(finish(stands)),
		material: materials.standard({ vertexColors: true, roughness: 0.75 }),
		castShadows: true,
		receiveShadows: true,
	});
	return cloth;
}

/** The least height of the washing over the lane, in meters, for a check that people pass under it. */
export function washingClearance(): number {
	let least = Number.POSITIVE_INFINITY;
	for (const { from, to, washing } of LINES)
		for (const { from: start, wide, drop } of washing)
			for (const along of [start, start + wide / 2, start + wide]) {
				const [x, y, z] = onLine(from, to, along, drop);
				least = Math.min(least, y - drawnGround(x, z));
			}
	return least;
}
