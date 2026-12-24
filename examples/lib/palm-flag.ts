// The picture of a flag with a golden palm on deep red. Code draws it, so a scene needs no file.
import type { SketchContext, Texture } from '@null3d/engine';

type Spot = readonly [x: number, y: number];

/** The flag's red and the palm's gold, as sRGB bytes. */
const RED = [98, 11, 19] as const;
const GOLD = [222, 168, 58] as const;
/** The samples along each side of a pixel. */
const FINE = 3;

/** The trunk's foot and the crown that the fronds spread from, with the flag's height as 1. */
const FOOT: Spot = [-0.035, -0.36];
const CROWN: Spot = [0.02, 0.11];
/** How far the trunk bows out between the two. */
const BOW = 0.035;

/** Each frond's way out of the crown as a turn from straight up, its length and how far it falls. */
const FRONDS: readonly (readonly [turn: number, long: number, fall: number])[] = [
	[0.06, 0.23, 0.02],
	[-0.5, 0.29, 0.09],
	[0.58, 0.29, 0.09],
	[-1, 0.33, 0.17],
	[1.06, 0.33, 0.17],
	[-1.5, 0.31, 0.2],
	[1.54, 0.31, 0.2],
	[-2.05, 0.22, 0.13],
	[2.08, 0.22, 0.13],
];
/** The straight pieces that each frond bends in. */
const PIECES = 12;
/** A frond's half width at its widest, its rib's half width, and the gap from leaflet to leaflet. */
const LEAF = 0.036;
const RIB = 0.0055;
const LEAFLET = 0.03;

/** The points of each frond, from the crown to its tip. */
const LINES = FRONDS.map(([turn, long, fall]) =>
	Array.from({ length: PIECES + 1 }, (_, k): Spot => {
		const t = k / PIECES;
		return [
			CROWN[0] + Math.sin(turn) * long * t,
			CROWN[1] + Math.cos(turn) * long * t - fall * t * t,
		];
	}),
);

/** Whether a point lies in a frond: a rib with leaflets that lean to its tip, cut from each other. */
function inFrond(x: number, y: number, line: readonly Spot[]): boolean {
	let [least, side, run, long] = [Number.POSITIVE_INFINITY, 0, 0, 0];
	for (let k = 0; k < PIECES; k++) {
		const [[ax, ay], [bx, by]] = [line[k] as Spot, line[k + 1] as Spot];
		const [dx, dy, px, py] = [bx - ax, by - ay, x - ax, y - ay];
		const piece = Math.hypot(dx, dy);
		const t = Math.min(1, Math.max(0, (px * dx + py * dy) / (piece * piece)));
		const away = Math.hypot(px - dx * t, py - dy * t);
		if (away < least) [least, side, run] = [away, px * dy - py * dx, long + piece * t];
		long += piece;
	}
	const along = run / long;
	if (least < RIB * (1.2 - along)) return true;
	if (along < 0.12 || along >= 1) return false;
	const wide = LEAF * Math.sin(Math.PI * Math.min(1, 0.1 + along * 0.9) ** 0.8) ** 0.7;
	// The leaflets of the two sides stand in turn.
	const row = (run - least * 0.8) / LEAFLET + (side > 0 ? 0.5 : 0) + 8;
	const across = Math.abs((row % 1) - 0.5) * 2;
	return least < wide * (1 - 0.25 * across) && across < 0.74 - 0.35 * (least / LEAF) ** 2;
}

/** Whether a point lies in the palm, with the flag's height as 1, its middle at 0 and y up. */
function inPalm(x: number, y: number): boolean {
	const t = (y - FOOT[1]) / (CROWN[1] - FOOT[1]);
	if (t > -0.02 && t < 1) {
		const middle = FOOT[0] + (CROWN[0] - FOOT[0]) * t - BOW * Math.sin(Math.PI * t);
		// The trunk widens at its foot, and thin rings cross it where old fronds stood.
		const wide = 0.017 + 0.007 * (1 - t) + 0.02 * Math.exp(-t * 14);
		const arch = 0.012 * (1 - ((x - middle) / wide) ** 2);
		if (Math.abs(x - middle) < wide) return ((y - arch - FOOT[1]) / 0.042 + 9) % 1 > 0.2;
	}
	// The base is a low mound under a gap.
	if (Math.hypot((x - FOOT[0]) / 0.2, (y + 0.435) / 0.055) < 1 && y > -0.435) return true;
	if (Math.hypot(x - CROWN[0], y - CROWN[1]) < 0.024) return true;
	return LINES.some((line) => inFrond(x, y, line));
}

/** The flag's pixels, in rows from its top. */
export function palmFlagPixels(width: number, height: number): Uint8Array<ArrayBuffer> {
	const data = new Uint8Array(width * height * 4);
	for (let k = 0; k < width * height; k++) {
		let share = 0;
		for (let part = 0; part < FINE * FINE; part++) {
			const x = ((k % width) + ((part % FINE) + 0.5) / FINE - width / 2) / height;
			const y = 0.5 - (Math.floor(k / width) + (Math.floor(part / FINE) + 0.5) / FINE) / height;
			if (inPalm(x, y)) share += 1 / FINE / FINE;
		}
		data.set([...RED.map((c, i) => Math.round(c + ((GOLD[i] as number) - c) * share)), 255], k * 4);
	}
	return data;
}

/** The picture of the flag as a texture for `cloth.flag`. */
export function palmFlag(
	textures: SketchContext['textures'],
	width: number,
	height: number,
): Texture {
	return textures.fromData({
		width,
		height,
		data: palmFlagPixels(width, height),
		colorSpace: 'srgb',
		mipmaps: true,
		anisotropy: 8,
	});
}
