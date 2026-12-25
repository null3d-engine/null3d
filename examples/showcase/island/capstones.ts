// The loose stones that finish the island's dry stone walls: a row of uneven cap stones along the top,
// and corner stones where a wall turns into its bank. A corner's stones lie one way and then the other
// from course to course and end at their own lengths, as a mason lays them, so no corner is one line.
import { type Build, build, type Color } from './kit';
import { placeShare } from './objects';

/** A point of a wall's middle line, with the height of its top over it. */
export interface WallTop {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly high: number;
}

/** A stone where it lies: its middle, its turn about y, its lean and its sides, in meters. */
export interface WallStone {
	readonly x: number;
	readonly y: number;
	readonly z: number;
	readonly yaw: number;
	readonly lean: number;
	readonly sides: readonly [long: number, high: number, deep: number];
	/** Which of the hewn forms it is. */
	readonly form: number;
	/** The side of its depth that lies in the wall: 1 or -1 for a corner stone, 0 for a cap. */
	readonly inward: number;
}

/** A stone in the rubble's scan: its left and top edges and its sides, as shares of the picture. */
type Cut = readonly [left: number, top: number, wide: number, high: number];

/** Five broad stones of the scan, each without the mortar round it. */
const BROAD: readonly [Cut, Cut, Cut, Cut, Cut] = [
	[0.07, 0.515, 0.175, 0.095],
	[0.435, 0.51, 0.18, 0.115],
	[0.66, 0.865, 0.175, 0.105],
	[0.45, 0.865, 0.17, 0.11],
	[0.255, 0.69, 0.135, 0.13],
];
/** The part of a broad stone that a low cap stone shows on its side. */
const low = ([left, top, wide, high]: Cut): Cut => [left, top, wide, high / 2];

/** The scanned stones on each hewn form's ends, on its top and on its two long sides. */
const FORMS: readonly (readonly [ends: Cut, top: Cut, sides: Cut])[] = [
	[BROAD[1], BROAD[4], BROAD[0]],
	[BROAD[3], BROAD[0], BROAD[2]],
	[BROAD[0], BROAD[2], BROAD[1]],
	[low(BROAD[3]), BROAD[4], low(BROAD[0])],
	[low(BROAD[2]), BROAD[1], low(BROAD[3])],
	[low(BROAD[0]), BROAD[3], low(BROAD[1])],
];
/** How many hewn forms there are: the first half for corners, the rest for caps. */
export const STONE_FORMS = FORMS.length;
const HALF_FORMS = STONE_FORMS / 2;

/** Half a wall's thickness, in meters. */
const HALF = 0.3;
/** A cap stone's least length, height and depth, and how much each varies, in meters. */
const CAP = { long: [0.38, 0.2], high: [0.15, 0.05], deep: [0.68, 0.08] } as const;
/** How deep a cap stone beds in the wall's top, in meters. */
const BEDDED = 0.05;
/** The least height of a wall that gets its stones, in meters. */
const LOW = 0.35;
/** A corner stone's least height, long side and short side, and how much each varies, in meters. */
const CORNER = { high: [0.46, 0.14], long: [0.92, 0.22], short: [0.4, 0.1] } as const;
/** How far a corner stone's face stands before the wall's, in meters: all but flush with it. */
const STANDS_OUT = 0.018;
/** How far a corner's mortar stands before the wall's face, so that it covers the wall's own stones. */
const MORTAR_OUT = 0.004;
/** How far a corner's mortar reaches past its stone into the wall, in meters. */
const MORTAR_PAST = 0.08;
/** How wide the mortar between two stones is, and how far it lies behind a cap's faces, in meters. */
const JOINT = 0.02;
const JOINT_DEEP = 0.05;
/** How sharp a turn counts as a corner, as the cosine between its two ways. */
const TURN = 0.75;

const between = ([least, more]: readonly [number, number], share: number) => least + more * share;

/** The cap stones along a run of wall, and the corner stones at its sharp turns. */
export function wallStones(run: readonly WallTop[]): WallStone[] {
	const stones: WallStone[] = [];
	for (let k = 0; k + 1 < run.length; k++) {
		const [a, c] = [run[k], run[k + 1]] as [WallTop, WallTop];
		const length = Math.hypot(c.x - a.x, c.z - a.z);
		if (length < 0.01) continue;
		const [ux, uz] = [(c.x - a.x) / length, (c.z - a.z) / length];
		const rise = (c.y + c.high - a.y - a.high) / length;
		for (let at = 0, n = 0; at < length; n++) {
			const share = (salt: number) => placeShare(a.x + n * 1.7, a.z + k * 0.31, salt);
			const long = Math.min(between(CAP.long, share(221)), Math.max(0.2, length - at));
			const t = (at + long / 2) / length;
			at += long;
			if (a.high + (c.high - a.high) * t < LOW) continue;
			const high = between(CAP.high, share(222));
			const aside = 0.08 * (share(223) - 0.5);
			stones.push({
				x: a.x + (c.x - a.x) * t - uz * aside,
				y: a.y + a.high + rise * t * length + high / 2 - BEDDED,
				z: a.z + (c.z - a.z) * t + ux * aside,
				yaw: Math.atan2(-uz, ux) + 0.14 * (share(224) - 0.5),
				lean: Math.atan(rise) + 0.08 * (share(225) - 0.5),
				sides: [long - JOINT, high, between(CAP.deep, share(226))],
				form: HALF_FORMS + Math.floor(share(227) * HALF_FORMS),
				inward: 0,
			});
		}
		const next = run[k + 2];
		if (next) stones.push(...cornerStones(a, c, next));
	}
	return stones;
}

/** The stones that a corner is laid of, from the wall's top down to the road, or none on a soft bend. */
function cornerStones(a: WallTop, at: WallTop, c: WallTop): WallStone[] {
	const way = (p: WallTop): readonly [number, number] => {
		const length = Math.hypot(p.x - at.x, p.z - at.z) || 1;
		return [(p.x - at.x) / length, (p.z - at.z) / length];
	};
	const ways = [way(a), way(c)] as const;
	if (-(ways[0][0] * ways[1][0] + ways[0][1] * ways[1][1]) > TURN) return [];
	// The outside of the corner lies away from the way of the other wall.
	const turn = ways[0][0] * ways[1][1] - ways[0][1] * ways[1][0];
	const outside = [-Math.sign(turn), Math.sign(turn)] as const;
	const stones: WallStone[] = [];
	for (let y = at.y + at.high, n = 0; y > at.y - LOW; n++) {
		const share = (salt: number) => placeShare(at.x + n * 1.3, at.z, salt);
		const high = between(CORNER.high, share(231));
		const [long, short] = [between(CORNER.long, share(232)), between(CORNER.short, share(233))];
		// The long side runs along one of the corner's two walls and starts at the other's outer face.
		const [ux, uz] = ways[n % 2] as readonly [number, number];
		const out = long / 2 - HALF - STANDS_OUT;
		const outward = outside[n % 2] as number;
		const aside = (HALF + STANDS_OUT - short / 2) * outward;
		stones.push({
			x: at.x + ux * out - uz * aside,
			y: y - high / 2,
			z: at.z + uz * out + ux * aside,
			yaw: Math.atan2(-uz, ux) + 0.006 * (share(236) - 0.5),
			lean: 0.01 * (share(237) - 0.5),
			sides: [long, high - JOINT, short],
			form: Math.floor(share(238) * HALF_FORMS),
			inward: -outward,
		});
		y -= high;
	}
	return stones;
}

/**
 * The mortar that a stone lies in. A cap's fills the joints of its row, behind the stones' faces. A
 * corner stone's closes its whole course and reaches past the stone into the wall, just over the
 * wall's own face.
 */
export function mortarBed(stone: WallStone): WallStone {
	const { inward, yaw } = stone;
	const [long, high, deep] = stone.sides;
	if (inward === 0)
		return { ...stone, sides: [long + 2 * JOINT, high - 2 * JOINT_DEEP, deep - 2 * JOINT_DEEP] };
	// It gives way at the two outer faces and gains at the two inner ones, so its middle moves inward.
	const back = STANDS_OUT - MORTAR_OUT;
	const move = (MORTAR_PAST + back) / 2;
	const [ux, uz] = [Math.cos(yaw), -Math.sin(yaw)];
	return {
		...stone,
		x: stone.x + (ux - uz * inward) * move,
		z: stone.z + (uz + ux * inward) * move,
		sides: [long + MORTAR_PAST - back, high + JOINT, deep + MORTAR_PAST - back],
	};
}

/**
 * A roughly hewn block, a meter on each side: a box with worn edges and uneven faces, which wear the
 * scanned stones of its form. `parts` is how many squares each of its sides is cut into, and `tone`
 * is its color. Mortar has even faces, and only its upright edges are worn, so that a course of it
 * meets the next without a gap.
 */
export function hewnBlock(parts: number, form: number, tone: Color, mortar = false): Build {
	const cuts = FORMS[form] as (typeof FORMS)[number];
	const b = build();
	const uneven = mortar ? 0 : form < HALF_FORMS ? 0.03 : 0.05;
	for (const axis of [0, 1, 2])
		for (const end of [1, -1]) {
			const first = b.positions.length / 3;
			for (let i = 0; i <= parts; i++)
				for (let j = 0; j <= parts; j++) {
					const at = [0, 0, 0];
					at[axis] = end;
					at[(axis + 1) % 3] = (i / parts) * 2 - 1;
					at[(axis + 2) % 3] = ((j / parts) * 2 - 1) * end;
					const [x, y, z] = at as [number, number, number];
					// The corners wear back the most, and each place of a face stands its own way.
					const worn = (x ** 14 + (mortar ? 0 : y ** 14) + z ** 14) ** (1 / 14);
					const dent = 1 - uneven * placeShare(x * 1.7 + 3, y * 2.3 + z * 5.1, 241 + form);
					b.positions.push(
						...at.map((part, k) => (part * dent) / (mortar && k === 1 ? 1 : worn) / 2),
					);
					// Each face shows its stone upright, seen along the face's own axis.
					const [across, down] = [axis === 0 ? z : x, axis === 1 ? z : -y];
					const [left, top, wide, high] = cuts[axis as 0 | 1 | 2];
					b.uvs.push(left + ((across + 1) / 2) * wide, top + ((down + 1) / 2) * high);
					b.colors.push(...tone);
				}
			for (let i = 0; i < parts; i++)
				for (let j = 0; j < parts; j++) {
					const k = first + i * (parts + 1) + j;
					b.indices.push(k, k + parts + 1, k + parts + 2, k, k + parts + 2, k + 1);
				}
		}
	return b;
}
