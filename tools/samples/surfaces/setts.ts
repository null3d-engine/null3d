// Gives the stones of a scanned paving colors of their own, from pale sand to honey, and leaves a few
// of them gray. It finds each stone by the scan's height and shade, which fall at the joints, and keeps
// the scan's own grain, stains and wear on every stone.
import { spawnSync } from 'node:child_process';

type Color = readonly [number, number, number];

/** The stones' linear colors, and each one's share of them. */
const STONES: readonly (readonly [share: number, color: Color])[] = [
	[0.34, [0.5, 0.392, 0.258]],
	[0.24, [0.47, 0.343, 0.2]],
	[0.2, [0.55, 0.452, 0.318]],
	[0.14, [0.42, 0.318, 0.202]],
	[0.08, [0.4, 0.272, 0.145]],
];
/** The gray of a stray stone, which a shader tells from the others by its hue. */
const GRAY: Color = [0.34, 0.302, 0.245];
/** What the sand in the joints multiplies by, which was the brown soil of a damp street. */
const JOINT: Color = [2.7, 2.6, 2.7];
/**
 * The squares across one repeat that hold at most one gray stone each, whole and clear of the square's
 * sides. A shader can then keep or hide each one by its square.
 */
const SQUARES = 4;
/**
 * The arcs that the rows of stones follow: the middle and the radius of one, by the map's side. Their
 * bands from pale to dark, each a few rows wide, keep the fans in sight from afar, where a joint is
 * finer than a pixel.
 */
const ARC = { middle: 0.51, radius: 0.54, bands: 4, contrast: 0.13 };
/** The fewest texels of a stone, and how far a stone's grain and hue keep the scan's own. */
const SMALLEST = 260;
const GRAIN = 0.85;
const HUE = 0.45;

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encoded = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const luma = (r: number, g: number, b: number) => 0.3 * r + 0.59 * g + 0.11 * b;

/** Runs ffmpeg and gives what it writes. */
function ffmpeg(args: readonly string[], input?: Uint8Array): Uint8Array {
	const run = spawnSync('ffmpeg', ['-v', 'error', ...args, '-'], { input, maxBuffer: 2 ** 28 });
	if (run.status !== 0) throw new Error(`ffmpeg: ${run.stderr}`);
	return new Uint8Array(run.stdout);
}

/** A map's planes from 0 to 1, `size` texels square. */
const read = (file: string, size: number, format: 'gray' | 'rgb24'): Float32Array =>
	Float32Array.from(
		ffmpeg([
			'-i',
			file,
			'-vf',
			`scale=${size}:${size}:flags=area,format=${format}`,
			'-f',
			'rawvideo',
		]),
		(v) => v / 255,
	);

/** The mean over a square of `reach` texels each way, on a map that repeats. */
function blurred(map: Float32Array, size: number, reach: number): Float32Array {
	let from = map;
	for (const [step, line] of [
		[1, size],
		[size, 1],
	] as const) {
		const to = new Float32Array(from.length);
		for (let l = 0; l < size; l++) {
			const at = (k: number) => l * line + (((k % size) + size) % size) * step;
			let sum = 0;
			for (let k = -reach; k <= reach; k++) sum += from[at(k)] as number;
			for (let k = 0; k < size; k++) {
				to[at(k)] = sum / (2 * reach + 1);
				sum += (from[at(k + reach + 1)] as number) - (from[at(k - reach)] as number);
			}
		}
		from = to;
	}
	return from;
}

/** A steady number from 0 to 1 for a stone. */
function share(id: number, salt: number): number {
	let h = Math.imul(id + 1, 2654435761) ^ Math.imul(salt, 1597334677);
	h = Math.imul(h ^ (h >>> 15), 2246822519);
	return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** The texels beside one, on a map that repeats. */
function beside(at: number, size: number): readonly number[] {
	const [x, y] = [at % size, (at / size) | 0];
	return [
		y * size + ((x + 1) % size),
		y * size + ((x + size - 1) % size),
		((y + 1) % size) * size + x,
		((y + size - 1) % size) * size + x,
	];
}

/**
 * Each texel's stone, from 1, with 0 for a joint, and the texels of each stone. A stone starts from its
 * middle, the large ones first, and grows out to its edge or to the next stone, so two stones that
 * touch stay two.
 */
function findStones(body: Float32Array, size: number): { of: Int32Array; stones: number[][] } {
	const of = new Int32Array(body.length);
	let count = 0;
	for (const reach of [13, 10, 7, 4]) {
		const inner = blurred(body, size, reach);
		const seen = new Uint8Array(body.length);
		for (let start = 0; start < body.length; start++) {
			if (seen[start] || (inner[start] as number) < 0.93) continue;
			const texels = [start];
			seen[start] = 1;
			let known = false;
			for (let k = 0; k < texels.length; k++) {
				known ||= of[texels[k] as number] !== 0;
				for (const to of beside(texels[k] as number, size))
					if (!seen[to] && (inner[to] as number) >= 0.93) {
						seen[to] = 1;
						texels.push(to);
					}
			}
			if (known) continue;
			count++;
			for (const at of texels) of[at] = count;
		}
	}
	let edge = Array.from(of.keys()).filter((at) => of[at]);
	while (edge.length > 0) {
		const next: number[] = [];
		for (const at of edge)
			for (const to of beside(at, size))
				if (!of[to] && body[to]) {
					of[to] = of[at] as number;
					next.push(to);
				}
		edge = next;
	}
	const stones: number[][] = Array.from({ length: count }, () => []);
	of.forEach((id, at) => {
		if (id) (stones[id - 1] as number[]).push(at);
	});
	return { of, stones };
}

/**
 * A PNG of a scanned paving's color with each stone recolored, `size` texels square. `color`, `height`
 * and `shade` are the scan's color, its height and its occlusion, the last in a map's first plane.
 */
export function colorSetts(
	{ color, height, shade }: { color: string; height: string; shade: string },
	size: number,
): Uint8Array {
	const scan = read(color, size, 'rgb24').map(linear);
	const high = read(height, size, 'gray');
	const lit = read(shade, size, 'rgb24').filter((_, k) => k % 3 === 0);
	// A stone stands over the mean height about it and catches the light. The mean spans a few stones, so
	// a sunken stone counts as well.
	const [level, bright] = [blurred(high, size, 40), blurred(lit, size, 40)];
	const [soft, fine] = [blurred(high, size, 1), blurred(lit, size, 1)];
	const open = Float32Array.from(
		soft,
		(h, k) =>
			(h - (level[k] as number)) * 6 + ((fine[k] as number) - (bright[k] as number)) * 2.2 + 0.12,
	);
	// The stones are gray and the soil in the joints is brown, so a chipped edge still counts by its hue.
	const body = Float32Array.from(open, (v, at) => {
		const [r, g, b] = [scan[at * 3], scan[at * 3 + 1], scan[at * 3 + 2]] as unknown as Color;
		return v > 0 || (r / b < 1.45 && luma(r, g, b) > 0.1) ? 1 : 0;
	});
	const { of, stones } = findStones(body, size);
	const square = size / SQUARES;
	const taken = new Set<number>();
	const looks = stones.map((texels, id) => {
		let [r, g, b] = [0, 0, 0];
		const squares = new Set<number>();
		for (const at of texels) {
			r += scan[at * 3] as number;
			g += scan[at * 3 + 1] as number;
			b += scan[at * 3 + 2] as number;
			const [x, y] = [at % size, (at / size) | 0];
			for (const [dx, dy] of [
				[-8, -8],
				[8, 8],
			] as const)
				squares.add(Math.floor((x + dx) / square) + Math.floor((y + dy) / square) * 16);
		}
		const n = texels.length;
		const mean: Color = [r / n, g / n, b / n];
		const [home] = squares;
		// The middle of a stone comes from its angles about the map, since a stone may lie over its sides.
		const about = (part: (at: number) => number): number => {
			let [cos, sin] = [0, 0];
			for (const at of texels) {
				const angle = (part(at) / size) * Math.PI * 2;
				cos += Math.cos(angle);
				sin += Math.sin(angle);
			}
			return Math.atan2(sin, cos) / (Math.PI * 2);
		};
		const off = Math.abs(((about((at) => at % size) - ARC.middle + 2.5) % 1) - 0.5);
		const fall = ARC.radius - Math.sqrt(ARC.radius ** 2 - off ** 2);
		const wave = Math.sin((about((at) => (at / size) | 0) - fall) * ARC.bands * Math.PI * 2);
		const band = 1 + ARC.contrast * Math.tanh(2.5 * wave);
		let gray = false;
		if (
			n > SMALLEST * 3 &&
			squares.size === 1 &&
			!taken.has(home as number) &&
			share(id, 5) < 0.3
		) {
			taken.add(home as number);
			gray = true;
		}
		let pick = share(id, 1);
		const warm =
			STONES.find(([part]) => {
				pick -= part;
				return pick < 0;
			}) ?? (STONES[0] as (typeof STONES)[number]);
		const tone = gray ? 1 : band * (0.93 + 0.14 * share(id, 2));
		return { mean, n, tone, color: gray ? GRAY : warm[1] };
	});
	const out = new Uint8Array(size * size * 3);
	for (let at = 0; at < size * size; at++) {
		const own = [scan[at * 3], scan[at * 3 + 1], scan[at * 3 + 2]] as unknown as Color;
		const id = of[at] as number;
		const look = id ? looks[id - 1] : undefined;
		const stone = look && look.n >= SMALLEST ? look : undefined;
		const light = stone ? luma(...own) / luma(...stone.mean) : 1;
		for (let c = 0; c < 3; c++) {
			const mine = own[c] as number;
			const value = stone
				? (stone.color[c] as number) *
					stone.tone *
					light ** GRAIN *
					(mine / (stone.mean[c] as number) / light) ** HUE
				: mine * (JOINT[c] as number);
			out[at * 3 + c] = Math.round(255 * encoded(Math.min(1, Math.max(0, value))));
		}
	}
	return ffmpeg(
		[
			'-f',
			'rawvideo',
			'-pix_fmt',
			'rgb24',
			'-s',
			`${size}x${size}`,
			'-i',
			'pipe:0',
			'-c:v',
			'png',
			'-f',
			'image2pipe',
		],
		out,
	);
}
