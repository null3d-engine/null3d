// The far sea of cloud melts into a dome that stands for it past the rays' reach. These tests march
// that sea with the scene's own shader on the CPU and hold the dome's color to its mean, in the light
// of four moods and of the morning, and at both sizes of the billow map, so no line shows where the
// one takes over from the other. The lowest quality tier's sheet has to melt in the same way.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runWgsl, type Value } from '../../lib/run-wgsl';
import { cloudSheetWgsl } from './cloud-sheet';
import { billowData, CLOUD, fallFoot, RIM_RANGE, RIM_TEXELS, wallData } from './clouds';
import { LIPS } from './land';
import { WIDE } from './route';

const source = readFileSync(new URL('./clouds.ts', import.meta.url), 'utf8');
/** The shader that the module holds under a name. */
const shader = (name: string) => {
	const from = source.indexOf(`const ${name} = /* wgsl */ \``);
	expect(from).toBeGreaterThan(-1);
	return source.slice(source.indexOf('`', from) + 1, source.indexOf('\n`;', from));
};
/** The numbers that the module holds for a preset, or in a list. */
const held = (name: string, preset: string) =>
	Number(new RegExp(`const ${name}\\b[^\\n]*\\b${preset}: (\\d+)`).exec(source)?.[1]);
const DRIFT = (/const DRIFT = \[([^\]]+)\]/.exec(source)?.[1] ?? '').split(',').map(Number);
const PRESETS = ['low', 'high'].map((preset) => ({
	preset,
	size: held('MAP_SIZE', preset),
	steps: held('STEPS', preset),
}));

type Vector = [number, number, number];
type Mood = { mood: string; tone: Vector; warm: Vector; toward: Vector; lit: number };
/** The cloud's light in four moods, as the Creek's stage gives it. */
const MOODS: Mood[] = [
	{
		mood: 'Midday',
		tone: [0.167, 0.177, 0.248],
		warm: [2.25, 2.05, 2.2],
		toward: [0.06, 0.866, 0.496],
		lit: 1,
	},
	{
		mood: 'Golden',
		tone: [0.0331, 0.0255, 0.0271],
		warm: [1.32, 0.625, 0.223],
		toward: [0.994, 0.091, -0.067],
		lit: 1,
	},
	{
		mood: 'Dusk',
		tone: [0.0437, 0.0379, 0.0717],
		warm: [0, 0, 0],
		toward: [-0.981, 0.091, 0.171],
		lit: 0,
	},
	{
		mood: 'Night',
		tone: [0.00695, 0.00945, 0.0148],
		warm: [0.12, 0.148, 0.271],
		toward: [-0.199, 0.837, 0.51],
		lit: 1,
	},
];

/** The light a quarter of an hour after sunrise, when the sun shines along the sea's tops. */
const MORNING: Mood = {
	mood: 'the morning',
	tone: [0.0266, 0.0175, 0.0177],
	warm: [1.05, 0.372, 0.0747],
	toward: [-0.987, 0.057, 0.152],
	lit: 1,
};

/** The levels of a square map, the whole one first, as bytes and then their means. */
const levelsOf = (size: number) => {
	const levels: ArrayLike<number>[] = [billowData(size)];
	for (let side = size / 2; side >= 1; side /= 2) {
		const from = levels.at(-1) as ArrayLike<number>;
		const at = (x: number, y: number, c: number) => from[(y * side * 2 + x) * 4 + c] as number;
		levels.push(
			Float32Array.from({ length: side * side * 4 }, (_, k) => {
				const [x, y, c] = [((k >> 2) % side) * 2, Math.floor((k >> 2) / side) * 2, k & 3];
				return (at(x, y, c) + at(x + 1, y, c) + at(x, y + 1, c) + at(x + 1, y + 1, c)) / 4;
			}),
		);
	}
	return levels;
};
const billows = new Map(PRESETS.map(({ size }) => [size, levelsOf(size)]));
const walls = wallData();

/** A map's texels at a place, from 0 to 1, between the four nearest ones, over an edge that repeats. */
const texels = (map: ArrayLike<number>, [wide, high]: [number, number], u: number, v: number) => {
	const [x, y] = [u * wide - 0.5, v * high - 0.5];
	const [left, up] = [Math.floor(x), Math.floor(y)];
	const at = (i: number, j: number, c: number) =>
		map[((((j % high) + high) % high) * wide + (((i % wide) + wide) % wide)) * 4 + c] as number;
	return [0, 1, 2, 3].map((c) => {
		const row = (j: number) => at(left, j, c) + (at(left + 1, j, c) - at(left, j, c)) * (x - left);
		return (row(up) + (row(up + 1) - row(up)) * (y - up)) / 255;
	});
};

const lifted =
	(make: (...v: number[]) => number) =>
	(...values: (number | number[])[]): Value => {
		const many = values.find(Array.isArray) as number[] | undefined;
		const of = (c: number) => make(...values.map((v) => (Array.isArray(v) ? v[c] : v) as number));
		return many ? many.map((_, c) => of(c)) : of(0);
	};
/** What the shaders take from the GPU, with the billow map at a size. */
const natives = (size: number) => ({
	mix: lifted((a, b, share) => a + (b - a) * share),
	exp: lifted(Math.exp),
	pow: lifted(Math.pow),
	smoothstep: lifted((a, b, v) => {
		const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
		return t * t * (3 - 2 * t);
	}),
	atan2: Math.atan2,
	length: (v: number[]) => Math.hypot(...v),
	textureSampleLevel: (map: string, _sampler: string, [u = 0, v = 0]: number[], lod: number) => {
		if (map === 'walls') return texels(walls, [RIM_TEXELS, 1], u, 0.5);
		const levels = billows.get(size) as ArrayLike<number>[];
		const level = Math.min(Math.max(lod, 0), levels.length - 1);
		const read = (k: number) =>
			texels(levels[k] as ArrayLike<number>, [size >> k, size >> k], u, v);
		const [near, far] = [read(Math.floor(level)), read(Math.ceil(level))];
		return near.map((c, k) => c + ((far[k] as number) - c) * (level % 1));
	},
});

/** The values that every shader of the clouds takes, under white air and with the sun's color apart. */
const shape = (size: number, clock: number) => ({
	...CLOUD,
	tone: [1, 0, 0],
	warm: [0, 1, 0],
	rest: [0, 1, 0],
	toward: [0, 1, 0] as number[],
	falls: [...fallFoot(LIPS.west), ...fallFoot(LIPS.east)],
	drift: DRIFT,
	texels: size,
	lit: 1,
	clock,
	fine: 1,
});
/** The dome's own values under a whole overcast, with no glow of a low sun. */
const OVERCAST = { clear: 0, twilight: 0, glow: 0, sunk: 0, dim: 1, bright: 0 };
/** The names that the shaders read the maps by. */
const MAPS = { billows: 'billows', walls: 'walls', billowsSampler: 0, wallsSampler: 0 };
const luminance = (c: readonly number[]) =>
	0.2126 * (c[0] as number) + 0.7152 * (c[1] as number) + 0.0722 * (c[2] as number);
/** A direction at a turn round the camera, whose slope meets the sea's tops at a distance. */
const toSea = (turn: number, eye: Vector, distance: number): Vector => {
	const y = -(eye[1] - CLOUD.top + 5) / distance;
	const flat = Math.sqrt(1 - y * y);
	return [Math.cos(turn) * flat, y, Math.sin(turn) * flat];
};

/** The dome's color toward a direction. */
function domeAt(dome: ReturnType<typeof runWgsl>, dir: readonly number[]): number[] {
	return dome('unlit', { relativePosition: dir.map((v) => v * CLOUD.dome) }) as number[];
}

/** Where the sea has almost melted away: its light from there on is what the dome takes over. */
const FAR = 1150;

/**
 * The sea from the widest view in every mood, from low over it and from high over it, with the shares
 * of its light by which the dome may stand under it and over it. The dome takes the sea's mean from
 * the widest view's height, so it is a little bright under a sun along the tops and dark from high up.
 */
const VIEWS = [
	...MOODS.map((mood) => ({ ...mood, height: WIDE[1], off: [-0.02, 0.02] })),
	{ ...MORNING, height: WIDE[1], off: [0, 0.07] },
	{ ...MORNING, height: 3, off: [0, 0.09] },
	...MOODS.filter(({ lit }) => lit).map((mood) => ({ ...mood, height: 3, off: [-0.02, 0.02] })),
	...MOODS.map((mood) => ({ ...mood, height: 100, off: [-0.09, 0] })),
];

describe.each(PRESETS)("the marched sea's far edge at $preset", ({ size, steps }) => {
	test.each(VIEWS)('has the color of the dome at $mood from $height m', (view) => {
		const { height, off, tone, warm, toward, lit } = view;
		const eye: Vector = [WIDE[0], height, WIDE[2]];
		const camera = { position: eye };
		const dome = runWgsl(
			shader('domeWgsl'),
			{
				camera,
				material: {
					...shape(size, 0),
					...OVERCAST,
					tone,
					warm,
					toward,
				},
			},
			natives(size),
		);
		const sea = [0, 0, 0];
		const sky = [0, 0, 0];
		for (const clock of [30, 170, 400, 900]) {
			const run = runWgsl(
				shader('cloudWgsl').replace(/\\`/g, '`'),
				{
					...MAPS,
					frame: { time: clock },
					nearness: 0,
					towering: 0,
					material: { ...shape(size, clock), toward, lit, steps },
				},
				{
					...natives(size),
					// The light of the cloud past the distance alone, and how much of it there is.
					lost_at: () => 0,
					aerial: (air: number[], color: number[], distance: number) => {
						if (distance < FAR) return [0, 0, 0];
						const share = 0.8 * (1 - Math.exp(-((distance / 1000) ** 2)));
						const [a = 0, b = 0] = color;
						return [a + ((air[0] as number) * 1.75 - a) * share, b * (1 - share), 1];
					},
				},
			);
			for (let k = 0; k < 72; k++) {
				const dir = toSea(((k + clock / 100) / 72) * Math.PI * 2, eye, 1200 + (k % 3) * 70);
				const pixel = (2 * Math.tan(0.4)) / 1080;
				const end = CLOUD.reach;
				const ray = [eye, dir, [1, 0, 0], pixel, 0.5, 0, false, end, end, [0, 0, 0]];
				const [air = 0, main = 0, much = 0, opacity = 0] = run('march', ...ray) as number[];
				const shown = domeAt(dome, dir);
				for (let c = 0; c < 3; c++) {
					const light = air * (tone[c] as number) + main * (warm[c] as number);
					sea[c] = (sea[c] as number) + light * opacity;
					sky[c] = (sky[c] as number) + (shown[c] as number) * much * opacity;
				}
			}
		}
		expect(luminance(sea)).toBeGreaterThan(0);
		const share = luminance(sky) / luminance(sea) - 1;
		expect(share).toBeGreaterThan(off[0] as number);
		expect(share).toBeLessThan(off[1] as number);
	});
});

test("an open sky's blue starts where the sea has melted away, from every height", () => {
	for (const height of [1.6, 17.2, 40]) {
		const eye: Vector = [0, height, 0];
		const look = (clear: number, slope: number) =>
			domeAt(
				runWgsl(
					shader('domeWgsl'),
					{
						camera: { position: eye },
						material: {
							...shape(256, 0),
							...OVERCAST,
							tone: [0.2, 0.2, 0.2],
							warm: [1, 1, 1],
							bright: 0.2,
							clear,
						},
					},
					natives(256),
				),
				[Math.sqrt(1 - slope * slope), slope, 0],
			);
		const edge = -(height - CLOUD.top) / (0.9 * CLOUD.reach);
		expect(look(1, edge - 0.001)).toEqual(look(0, edge - 0.001));
		expect(look(1, edge + 0.03)[2]).not.toBeCloseTo(look(0, edge + 0.03)[2] as number, 2);
	}
});

test("a low sun's glow lies before the far sea too, so no dark band ends the sea under it", () => {
	const eye: Vector = [0, 12, 0];
	const [x, , z] = MORNING.toward;
	const flat = Math.hypot(x, z);
	/** The dome's brightness on the sun's side at a slope, with a share of the glow. */
	const look = (glow: number, slope: number) => {
		const level = Math.sqrt(1 - slope * slope) / flat;
		const dome = runWgsl(
			shader('domeWgsl'),
			{
				camera: { position: eye },
				material: {
					...shape(256, 0),
					...OVERCAST,
					tone: MORNING.tone,
					warm: MORNING.warm,
					toward: MORNING.toward,
					rest: [x / flat, z / flat, 0],
					glow,
				},
			},
			natives(256),
		);
		return luminance(domeAt(dome, [x * level, slope, z * level]));
	};
	const added = (slope: number) => look(0.3, slope) / look(0, slope) - 1;
	// Where the sea has melted away the glow shows, weaker than at the horizon.
	const melted = -(eye[1] - CLOUD.top) / (0.9 * CLOUD.reach);
	expect(added(melted)).toBeGreaterThan(0.08);
	expect(added(melted)).toBeLessThan(added(0));
	// It is gone where the sea still covers most of the dome.
	expect(added(-0.045)).toBe(0);
});

describe('the sheet of the lowest quality tier', () => {
	/** The sheet's color and opacity toward a direction, in the light of a mood where one is given. */
	const sheet = (eye: Vector, light: Partial<Mood> & { tower?: number } = {}) => {
		const run = runWgsl(
			cloudSheetWgsl.replace('(camera.view * vec4f(dir, 0.0)).z', '(0.0 - 1.0)'),
			{
				...MAPS,
				frame: { time: 30, resolution: [1920, 1080] },
				camera: { position: eye, projection: [0, [0, 1 / Math.tan(0.4)]] },
				material: { ...shape(256, 30), rim: RIM_RANGE.low, rims: RIM_RANGE.span, ...light },
			},
			{ ...natives(256), sceneDistance: () => 0 },
		);
		return (dir: number[]) =>
			run('unlit', { relativePosition: dir, fragCoord: [1, 1, 0, 1] }) as number[];
	};

	test.each([1.6, 9, 17.2])('melts into the dome with no line, seen from %d m', (height) => {
		const look = sheet([6, height, 8]);
		// A thousandth of a turn's radian is about a pixel of a picture 1080 lines high.
		for (let turn = 0; turn < 6; turn += 0.5) {
			let last: number | undefined;
			for (let slope = -0.06; slope < 0.02; slope += 0.001) {
				const flat = Math.sqrt(1 - slope * slope);
				const opacity = look([Math.cos(turn) * flat, slope, Math.sin(turn) * flat])[3] as number;
				expect(opacity).toBeLessThanOrEqual(1);
				if (last !== undefined) expect(Math.abs(opacity - last)).toBeLessThan(0.12);
				last = opacity;
			}
		}
	});

	test.each(
		[...MOODS, MORNING].flatMap((mood) => [3, WIDE[1], 100].map((height) => ({ ...mood, height }))),
	)('takes the color of the dome before it has melted, at $mood from $height m', (view) => {
		const { height, tone, warm, toward, lit } = view;
		const eye: Vector = [WIDE[0], height, WIDE[2]];
		const light = { tone, warm, toward, lit };
		const shade = { rest: [0, 0, 0] };
		// No tower stands before the sea here, so the sheet's own light shows alone.
		const look = sheet(eye, { ...light, ...shade, tower: -100 });
		const material = { ...shape(256, 0), ...OVERCAST, ...light, ...shade };
		const dome = runWgsl(shader('domeWgsl'), { camera: { position: eye }, material }, natives(256));
		// The share of its light by which the dome differs, where the sheet still covers it by half,
		// and where it has nearly gone.
		for (const distance of [900, 1100, 1250])
			for (let turn = 0; turn < 6; turn += 0.5) {
				const dir = toSea(turn, eye, distance);
				const share = luminance(domeAt(dome, dir)) / luminance(look(dir)) - 1;
				expect(Math.abs(share)).toBeLessThan(0.05);
			}
	});

	test('covers the sea near the cliff, and ends before the rays do', () => {
		const eye: Vector = [...WIDE];
		const look = sheet(eye);
		let bare = 0;
		for (let turn = 0; turn < 6; turn += 0.5) {
			expect(look(toSea(turn, eye, 300))[3]).toBeGreaterThan(0.99);
			if ((look(toSea(turn, eye, 1480))[3] as number) < 0.01) bare++;
		}
		expect(bare).toBeGreaterThan(3);
	});
});
