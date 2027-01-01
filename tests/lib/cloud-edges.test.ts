// The history of the sky's clouds, at the picture's edges and over a round of turns, by the shader's
// own functions, run on the CPU. A camera turns and climbs under a sheet of cloud, and each frame marches one block of pixels in
// sixteen. Clouds that come into view must stand at once where a march of every pixel has them. A strip
// that waits for its turn would repeat the edge: notches as wide as a block where the clouds come in by
// a part of a pixel, and a comb of thin lines where they come in by a few.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWgsl, type Value } from '../../examples/lib/run-wgsl';
import { REPO_ROOT } from './server';

type Three = [number, number, number];

const [WIDTH, HEIGHT] = [32, 24];
/** The canvas-sized target around the drawn corner, whose other texels hold no cloud's value. */
const [TARGET_WIDTH, TARGET_HEIGHT] = [48, 32];
const NOTHING = 50;
/** The picture's focal length in pixels: that of a view 45 degrees high at 1720 pixels. */
const FOCAL = 2076;
const TURNS = 16;

const WGSL = readFileSync(
	join(REPO_ROOT, 'crates/null3d-shaders/wgsl/lib/cloud_volume.wgsl'),
	'utf8',
)
	.replace(/^#ifdef WEBGL2\n[^#]*#else\n/gm, '')
	.replace(/^#.*\n/gm, '')
	.replaceAll('null3d::noise::', '');

/** A camera at the height `up` under the sheet of cloud at 1, turned by `heading` and `pitch`. */
function cameraAt(heading: number, pitch: number, place: Three) {
	const [s, c, t, u] = [Math.sin(heading), Math.cos(heading), Math.sin(pitch), Math.cos(pitch)];
	const right: Three = [c, 0, -s];
	const top: Three = [-t * s, u, -t * c];
	const ahead: Three = [u * s, t, u * c];
	const direction = (x: number, y: number): Three => {
		const [a, b] = [(x - WIDTH / 2) / FOCAL, (HEIGHT / 2 - y) / FOCAL];
		const d = ahead.map((v, k) => v + a * (right[k] as number) + b * (top[k] as number));
		const long = Math.hypot(...d);
		return d.map((v) => v / long) as Three;
	};
	// The clip space of a direction, by columns: x and y from -1 to 1 over the picture, and w ahead.
	const [wide, high] = [(2 * FOCAL) / WIDTH, (2 * FOCAL) / HEIGHT];
	const clip = ([0, 1, 2] as const).map((k) => [right[k] * wide, top[k] * high, 0, ahead[k]]);
	return { place, direction, clip: [...clip, [0, 0, 0, 0]] };
}
type Camera = ReturnType<typeof cameraAt>;

/** The cloud toward `d`: spots and streaks in the sheet at the height 1, a few pixels to each. */
function cloud(camera: Camera, d: Three): number {
	const far = (1 - camera.place[1]) / d[1];
	const [x, z] = [camera.place[0] + d[0] * far, camera.place[2] + d[2] * far];
	const fine = FOCAL / 10;
	return 0.5 + 0.25 * Math.sin(x * fine) + 0.25 * Math.sin(z * fine * 0.3 + x * fine * 0.4);
}

/**
 * The largest error in the last frame of a flight, and the share of its pixels that marched. The
 * camera turns by `turn` pixels in each frame, looks up by `tilt` pixels and moves by `step`, in
 * heights of the sheet.
 */
function fly(turn: number, tilt: number, step: Three) {
	const frames = TURNS + 4;
	const cameras = Array.from({ length: frames }, (_, n) =>
		cameraAt((n * turn) / FOCAL, 0.3 + (n * tilt) / FOCAL, step.map((v) => v * n) as Three),
	);
	let kept = new Float64Array(TARGET_WIDTH * TARGET_HEIGHT).fill(NOTHING);
	let frame: Value;
	const texel = (x: number, y: number) =>
		kept[Math.min(y, TARGET_HEIGHT - 1) * TARGET_WIDTH + Math.min(x, TARGET_WIDTH - 1)] as number;
	const run = runWgsl(
		WGSL,
		{},
		{
			cloud_values: () => frame,
			CloudHistoryPlace: (texel: Value, seen: Value) => ({ texel, seen }),
			pixel_hash: ([x = 0, y = 0]: number[]) =>
				(Math.imul(x * 31 + y * 17 + 7, 0x9e3779b1) >>> 0) >>> 9,
			cloud_rounded: (value: Value) => value,
			cloud_history_at: ([u = 0, v = 0]: number[]) => {
				const [x, y] = [u * TARGET_WIDTH - 0.5, v * TARGET_HEIGHT - 0.5];
				const [i, j] = [Math.max(0, Math.floor(x)), Math.max(0, Math.floor(y))];
				const [a, b] = [Math.max(0, x - i), Math.max(0, y - j)];
				const above = texel(i, j) * (1 - a) + texel(i + 1, j) * a;
				const below = texel(i, j + 1) * (1 - a) + texel(i + 1, j + 1) * a;
				const value = above * (1 - b) + below * b;
				return [value, value, value, value];
			},
		},
	);
	let [most, marched] = [0, 0];
	for (const [n, camera] of cameras.entries()) {
		const last = cameras[Math.max(0, n - 1)] as Camera;
		const above = 1 - camera.place[1];
		const back = camera.place.map((v, k) => (v - (last.place[k] as number)) / above) as Three;
		frame = {
			last_view_proj: last.clip,
			size: [WIDTH, HEIGHT, TARGET_WIDTH, TARGET_HEIGHT],
			last: [WIDTH, HEIGHT, back[0], back[2]],
			blend: [1, 0, 0, back[1]],
			sequence: [1, n === 0 ? 1 : TURNS, n % TURNS, n],
		};
		const now = kept.slice().fill(NOTHING);
		[most, marched] = [0, 0];
		for (let y = 0; y < HEIGHT; y++)
			for (let x = 0; x < WIDTH; x++) {
				const [d, at] = [camera.direction(x + 0.5, y + 0.5), [x + 0.5, y + 0.5]];
				const truth = cloud(camera, d);
				const marches = run('cloud_marches', d, at);
				const value = marches ? truth : ((run('cloud_kept', d, at) as number[])[0] as number);
				now[y * TARGET_WIDTH + x] = value;
				most = Math.max(most, Math.abs(value - truth));
				if (marches) marched++;
			}
		kept = now;
	}
	return { most, marched: marched / (WIDTH * HEIGHT) };
}

test('clouds that a turn brings in at a side show no comb', () => {
	// By no whole number of pixels, so that some places fall in the outer half of the last texel.
	const right = fly(3.3, 0, [0, 0, 0]);
	expect(right.most).toBeLessThan(0.005);
	// One block in sixteen, and the strip of new sky.
	expect(right.marched).toBeLessThan(0.05 + 5 / WIDTH);
});

test.each([
	['looks up', 0, 0.2, [0, 0, 0]],
	['turns, looks up, climbs and flies on', 3.3, 0.2, [0, 2e-5, 1e-4]],
	['turns and looks down', -3.3, -0.3, [0, 0, 0]],
] as const)(
	'clouds that come in by a part of a pixel show no notches as the camera %s',
	(...way) => {
		const [, turn, tilt, step] = way;
		expect(fly(turn, tilt, [...step]).most).toBeLessThan(0.05);
	},
);

test('clouds that the camera flies along keep their places on both axes', () => {
	// Straight ahead by over a pixel in each frame, then to the side as well.
	for (const step of [
		[0, 0, 0.008],
		[0.002, 0, 0.008],
	] as Three[])
		expect(fly(0, 0, step).most).toBeLessThan(0.05);
});

test('a still view marches its turn alone, the outermost pixels too', () => {
	const still = fly(0, 0, [0, 0, 0]);
	expect(still.most).toBeLessThan(1e-9);
	expect(still.marched).toBeLessThan(0.07);
});

test.each([2, 4, 8, 16])('a round of %d turns marches every block once, evenly apart', (turns) => {
	const camera = cameraAt(0, 0.3, [0, 0, 0]);
	const large = 8 * 16;
	// A still view: every pixel stands where the last frame had it.
	const marches = (turn: number) =>
		runWgsl(
			WGSL,
			{},
			{
				cloud_values: () => ({ sequence: [1, turns, turn, turn] }),
				cloud_history_place: () => ({ texel: [0, 0], seen: true }),
				pixel_hash: ([x = 0, y = 0]: number[]) => (x * 31 + y * 17 + 7) >>> 0,
			},
		);
	const times = new Map<string, number>();
	for (let turn = 0; turn < turns; turn++) {
		const run = marches(turn);
		const inSquare = new Map<string, number>();
		for (let y = 4; y < large; y += 8)
			for (let x = 4; x < large; x += 8) {
				if (!run('cloud_marches', camera.direction(0, 0), [x, y])) continue;
				times.set(`${x},${y}`, (times.get(`${x},${y}`) ?? 0) + 1);
				const square = `${x >> 5},${y >> 5}`;
				inSquare.set(square, (inSquare.get(square) ?? 0) + 1);
			}
		// Each square of four blocks a side holds the same number of them in every turn.
		expect([...inSquare.values()]).toEqual(Array(16).fill(16 / turns));
	}
	expect(times.size).toBe(256);
	expect([...times.values()].every((n) => n === 1)).toBe(true);
});

test('a march that stands alone passes through the middle of its pixel in every frame', () => {
	const place = (share: number, sequence: number, turns = 1) => {
		const run = runWgsl(
			WGSL,
			{},
			{
				cloud_values: () => ({ blend: [share, 0, 0, 0], sequence: [sequence, turns, 0, sequence] }),
				CloudRay: (direction: Value) => direction,
				cloud_pixel_direction: (at: Value) => at,
				cloud_footprint: () => 1,
				cloud_inside: (_: Value, frame: Value) => [(frame as number) / 16, 0.5],
			},
		);
		return run('cloud_ray', [7.5, 3.5], [0, 0, 0, 0]) as number[];
	};
	const frames = [1, 2, 3, 4, 5, 6, 7, 8];
	for (const turns of [1, 4, 16])
		expect(frames.map((n) => place(1, n, turns))).toEqual(frames.map(() => [7.5, 3.5]));
	// Marches that an average holds spread over the pixel.
	expect(frames.map((n) => place(0.5, n))).toEqual(frames.map((n) => [7 + n / 16, 3.5]));
});

/**
 * The march of the flat keys' clouds with its field from `noise`: the share of the light behind that
 * the clouds hide, toward a ray whose unit direction stands `height` up and points `turn` round.
 */
function marcher(noise: (p: number[], level: number) => number[], cover: number, steps: number) {
	const air = readFileSync(
		join(REPO_ROOT, 'crates/null3d-shaders/wgsl/lib/atmosphere.wgsl'),
		'utf8',
	);
	const edge = [
		'const CLOUD_EDGE_HALF.*;$',
		'const EDGE_PER_VARIANCE.*;$',
		'fn cloud_body[^}]*}',
	].map((part) => new RegExp(`^${part}`, 'm').exec(air)?.[0] ?? '');
	const run = runWgsl(
		`${edge.join('\n')}\n${WGSL}`,
		{},
		{
			ceil: (v: Value) => Math.ceil(v as number),
			exp: (v: Value) => Math.exp(v as number),
			smoothstep: (a: Value, b: Value, v: Value) => {
				const [low, high] = [a as number, b as number];
				const t = Math.min(1, Math.max(0, ((v as number) - low) / (high - low)));
				return t * t * (3 - 2 * t);
			},
			cloud_noise_at: (p: Value, level: Value) => noise(p as number[], level as number),
			cloud_lost_variance: () => 0,
			mix: (a: Value, b: Value, t: Value) =>
				(a as number) + ((b as number) - (a as number)) * (t as number),
			cloud_horizon_fade: () => 1,
			cloud_phase: () => 1,
			length: (v: Value) => Math.hypot(...(v as number[])),
			CloudWay: (...[d, drift, texels, bottom, thickness, spread, lumps]: Value[]) => ({
				d,
				drift,
				texels,
				bottom,
				thickness,
				spread,
				lumps,
			}),
			CloudPoint: (...[p, height, level, excess, body, amount]: Value[]) => ({
				p,
				height,
				level,
				excess,
				body,
				amount,
			}),
		},
	);
	const light = {
		sun_direction: [0, 1, 0],
		moon_direction: [0, -1, 0],
		sun_light: [1, 1, 1],
		moon_light: [0, 0, 0],
		ambient: [1, 1, 1],
		opaque: 0,
	};
	const field = { settings: [2e-4, 2e-5, cover, 0.4], place: [0.5, 0] };
	return (height: number, turn = 0) => {
		const across = Math.sqrt(1 - height * height);
		const d = [across * Math.cos(turn), height, across * Math.sin(turn)];
		return (run('cloud_march', d, light, field, steps, 0.5, 0) as number[])[3] as number;
	};
}

test("a cloud's edge shows a step of the coverage about as much as the renderer counts", () => {
	const rules = readFileSync(join(REPO_ROOT, 'crates/null3d-render/src/cloud_history.rs'), 'utf8');
	const counted = Number(/COVER_SHOWS: f32 = ([\d.]+)/.exec(rules)?.[1]);
	const opacity = (height: number, noise: number, cover: number) =>
		marcher(() => [noise, noise, 0.5, 0.5], cover, 48)(height);
	// Rays from 20 degrees up to the zenith, through every part of the edge.
	let most = 0;
	for (const height of [0.34, 0.5, 0.7, 1])
		for (let noise = 0.55; noise < 1; noise += 0.02)
			most = Math.max(most, (opacity(height, noise, 0.405) - opacity(height, noise, 0.4)) / 0.005);
	expect(most).toBeGreaterThan(counted * 0.6);
	expect(most).toBeLessThan(counted * 1.1);
});

test("a pixel's footprint is its width across the ray, also near the horizon", () => {
	// Neighbouring pixels look a thousandth of a radian apart, whichever way the screen goes.
	const step = 1e-3;
	const height = Math.sin((4 * Math.PI) / 180);
	const d = [Math.sqrt(1 - height * height), height, 0] as [number, number, number];
	const beside = (axis: number[]) => (v: Value) => {
		const f = Array.isArray(v) ? v : [v as number];
		// The derivative of a value that the shader made from `d`: of `d` itself, or of the plane's place.
		return f.length === 3
			? axis.map((a) => a * step)
			: [0, 2].map((k) => {
					const moved = d.map((c, i) => c + (axis[i] as number) * step);
					return (moved[k] as number) / (moved[1] as number) - (d[k] as number) / d[1];
				});
	};
	const run = runWgsl(
		WGSL,
		{},
		{
			dpdx: beside([0, 0, 1]),
			dpdy: beside([-d[1], d[0], 0]),
			length: (v: Value) => Math.hypot(...(v as number[])),
		},
	);
	// The plane stands one over the height away along the ray.
	expect(run('cloud_footprint', d) as number).toBeCloseTo(step / height, 5);
});

test('the march steps over no small cloud near the horizon', () => {
	// Waves that cross every axis, as fine as the field's own noise: the body's, the lumps' and the banks'.
	const wave = (p: number[], cells: number, seed: number) => {
		const k = (2 * Math.PI * cells) / 64;
		const [x = 0, y = 0, z = 0] = p;
		return (
			(Math.sin(k * (x + 0.31 * z) + seed) +
				Math.sin(k * (y - 0.27 * x) + 2 * seed) +
				Math.sin(k * (z + 0.23 * y) + 3 * seed)) /
			3
		);
	};
	const noise = (p: number[]) => [
		0.5 + 0.35 * wave(p, 5, 1),
		0.5 + 0.35 * wave(p, 11, 2),
		0.67 + 0.3 * wave(p, 8, 3),
		0.45 + 0.4 * wave(p, 4, 4),
	];
	const [few, many] = [32, 256].map((steps) => marcher(noise, 0.28, steps)) as [
		ReturnType<typeof marcher>,
		ReturnType<typeof marcher>,
	];
	let [clouded, lost, off] = [0, 0, 0];
	const rays = 200;
	for (let ray = 0; ray < rays; ray++) {
		const height = Math.sin(((3 + (7 * ray) / rays) * Math.PI) / 180);
		const turn = ray * 2.399963;
		const [found, whole] = [few(height, turn), many(height, turn)];
		off += Math.abs(found - whole);
		if (whole < 0.5) continue;
		clouded++;
		if (found < whole / 2) lost++;
	}
	expect(clouded).toBeGreaterThan(rays / 10);
	// Each part of the rule that keeps these clouds moves one of the two past its limit when it goes.
	expect(lost / clouded).toBeLessThan(0.01);
	expect(off / rays).toBeLessThan(0.017);
});

test('a ray near the horizon takes up to 128 full steps, and more only for the reference', () => {
	const run = runWgsl(WGSL, {}, { ceil: Math.ceil });
	const steps = (degrees: number, setting: number) =>
		run('cloud_step_count', Math.sin((degrees * Math.PI) / 180), setting) as number;
	for (const setting of [1, 8, 16, 32, 48, 64, 256]) expect(steps(30, setting)).toBe(setting);
	expect(steps(2, 8)).toBe(32);
	expect(steps(2, 16)).toBe(64);
	for (const setting of [32, 48, 64]) expect(steps(2, setting)).toBe(128);
	expect(steps(2, 256)).toBe(512);
	// Half as high up, the ray crosses twice as much of the slab.
	expect(steps(10, 32)).toBe(64);
});

test('only a step too long to follow the noise blurs it', () => {
	const run = runWgsl(WGSL, {}, { ceil: Math.ceil });
	// The clouds of the default size and height, whose slab is about five texels deep.
	const slab = 4.7;
	const blur = (height: number, setting: number, size = 1) => {
		const count = run('cloud_step_count', height, setting) as number;
		return run('cloud_step_blur', (size * slab) / height / count, size * slab, setting) as number;
	};
	for (const degrees of [3, 8, 20, 60])
		for (const setting of [32, 48, 64, 256])
			expect(blur(Math.sin((degrees * Math.PI) / 180), setting)).toBe(0);
	// Few steps, or small clouds, leave long steps near the horizon, which draw a soft bank.
	expect(blur(0.05, 4)).toBeGreaterThan(1);
	expect(blur(0.05, 32, 10)).toBeGreaterThan(1);
	expect(blur(0.03, 4)).toBeGreaterThan(blur(0.05, 4));
	// The march itself reads the noise at that width, here for a pixel of no width.
	const levels = (setting: number) => {
		const read: number[] = [];
		const noise = (_: number[], level: number) => {
			read.push(level);
			return [0.5, 0.5, 0.67, 0.45];
		};
		marcher(noise, 0.4, setting)(0.06);
		return read;
	};
	expect(Math.max(...levels(32))).toBe(0);
	expect(Math.min(...levels(4))).toBeGreaterThan(0);
});

/** The renderer's rules for the step, which counts the instances of the march's draw. */
const RULES = readFileSync(join(REPO_ROOT, 'crates/null3d-render/src/cloud_history.rs'), 'utf8');
/** The side in pixels of the squares that the march's draw runs through. */
const SQUARE = Number(RULES.match(/const SQUARE: u32 = (\d+);/)?.[1]);

/** The light's height angles: with its ring over the picture, over the whole picture, and far off. */
const LIGHTS = { 'a light at the edge': 0.567, 'a light ahead': 0.45, 'no light near': -1.5 };
test.each(
	[16, 8, 4].flatMap((turns) =>
		(Object.keys(LIGHTS) as (keyof typeof LIGHTS)[]).flatMap((light) => [
			{ turns, light, turn: 0, tilt: 0 },
			{ turns, light, turn: 5.3, tilt: -2.2 },
		]),
	),
)(
	'the march draws over every pixel of its turn: $turns turns, $light, a turn of $turn pixels',
	({ turns, light, turn, tilt }) => {
		// A drawn corner that is no whole number of squares, and a picture as fine as a large one.
		const [wide, high] = [150, 101];
		const pose = (n: number) => cameraAt((n * turn) / FOCAL, 0.4 + (n * tilt) / FOCAL, [0, 0, 0]);
		const look = (n: number) => {
			const camera = pose(n);
			const at = (x: number, y: number) =>
				camera.direction(x - wide / 2 + WIDTH / 2, y - high / 2 + HEIGHT / 2);
			const scale = [WIDTH / wide, HEIGHT / high, 1, 1];
			const clip = camera.clip.map((column) => column.map((v, k) => v * (scale[k] as number)));
			return { at, clip };
		};
		const [sun, moon] = [
			[0, Math.sin(LIGHTS[light]), Math.cos(LIGHTS[light])],
			[0, -1, 0],
		];
		let [marched, drawn] = [0, 0];
		for (let n = 1; n <= turns; n++) {
			const [now, last] = [look(n), look(n - 1)];
			const frame = {
				last_view_proj: last.clip,
				size: [wide, high, 170, 118],
				last: [wide, high, 0.0004, -0.0003],
				blend: [1, 0, 0, 0],
				sequence: [1, turns, n - 1, n],
			};
			const run = runWgsl(
				WGSL,
				{ CLOUD_GLOW_NEAR: 0.985, CLOUD_GLOW_INSIDE: 0.987 },
				{
					cloud_values: () => frame,
					CloudHistoryPlace: (texel: Value, seen: Value) => ({ texel, seen }),
					pixel_hash: ([x = 0, y = 0]: number[]) =>
						(Math.imul(x * 31 + y * 17 + 7, 0x9e3779b1) >>> 0) >>> 9,
					cloud_pixel_direction: ([x = 0, y = 0]: number[]) => now.at(x, y),
					mix: (a: number[], b: number[], t: number[]) =>
						a.map((v, k) => v + ((b[k] as number) - v) * (t[k] as number)),
					ceil: Math.ceil,
					acos: Math.acos,
				},
			);
			const over = new Uint8Array(wide * high);
			const each = 16 / turns;
			const count = Math.ceil(wide / SQUARE) * (Math.ceil(high / SQUARE) + 1) * each;
			const place = (value: Value) => {
				const [x = 0, y = 0] = value as number[];
				return [((x + 1) / 2) * wide, ((1 - y) / 2) * high] as const;
			};
			for (let k = 0; k < count; k++) {
				// The six vertices are two triangles of one rectangle, from its first corner to its last.
				const [a, b] = [0, 5].map((v) =>
					place(run('cloud_march_corner', v, k, [0, 0, 0, 1], sun, moon)),
				);
				const [[left, top], [right, bottom]] = [a!, b!];
				for (let y = Math.max(0, Math.ceil(top - 0.5)); y + 0.5 < Math.min(bottom, high); y++)
					for (let x = Math.max(0, Math.ceil(left - 0.5)); x + 0.5 < Math.min(right, wide); x++)
						over[y * wide + x]!++;
			}
			for (let y = 0; y < high; y++)
				for (let x = 0; x < wide; x++) {
					const [d, at] = [now.at(x + 0.5, y + 0.5), [x + 0.5, y + 0.5]];
					const marches = run('cloud_marches', d, at) || run('cloud_nears_light', d, sun, moon);
					const times = over[y * wide + x] as number;
					if (marches && times !== 1) throw new Error(`pixel ${x}, ${y} is drawn ${times} times`);
					if (times > 1) throw new Error(`pixel ${x}, ${y} is drawn twice`);
					if (marches) marched++;
					if (times) drawn++;
				}
		}
		const pixels = wide * high * turns;
		expect(marched / pixels).toBeGreaterThan(0.9 / turns);
		// With no light near, few squares hold a pixel that marches out of its turn.
		if (light === 'no light near') {
			expect(marched / pixels).toBeLessThan(1 / turns + 0.08);
			expect(drawn / pixels).toBeLessThan(0.6);
		}
	},
);
