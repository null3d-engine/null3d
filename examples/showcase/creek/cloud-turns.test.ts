// The kept sea marches one pixel in some in each frame, so these tests hold what keeps the picture
// whole: a round marches every pixel once, fewer frames share a round as the picture changes faster,
// a cut keeps nothing, a kept pixel shows the cloud that its ray meets now, the material shows what
// the pass kept, and the pass's march is the material's own, with the same numbers.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { runWgsl, type Value } from '../../lib/run-wgsl';
import { type Change, keenOf, keepSea, TURNS, turnsOf } from './cloud-turns';
import { CLOUD_TOP } from './land';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const pass = read('./cloud-turns.ts');
const material = read('./clouds.ts');
/** The text from `// name {` to `// } name`. */
const part = (text: string, name: string) => {
	const from = text.indexOf(`// ${name} {`);
	const to = text.indexOf(`// } ${name}`);
	expect(from).toBeGreaterThan(-1);
	expect(to).toBeGreaterThan(from);
	return text.slice(from, to);
};

/** The shader that a file holds under a name. */
const shader = (text: string, name: string) => {
	const from = text.indexOf(`const ${name} = /* wgsl */ \``);
	expect(from).toBeGreaterThan(-1);
	return text.slice(text.indexOf('`', from) + 1, text.indexOf('\n`;', from)).replace(/\\`/g, '`');
};

/** The shader's own rules for which pixel marches when, which hold whole numbers alone. */
const order = (() => {
	const script = part(pass, 'order')
		.replace(/\\`/g, '`')
		.replace(/\blet\b/g, 'const')
		.replace(/(\d)u\b/g, '$1')
		.replace(/: (u32|bool)\b/g, '')
		.replace(/ -> (u32|bool)\b/g, '')
		.replace(/\bfn\b/g, 'function');
	const hash = (x: number, y: number) => Math.imul(x * 73 + y * 151 + 7, 2654435761) >>> 9;
	return new Function('square_hash', `${script}\nreturn { rank_of, place_of, due };`)(hash) as {
		rank_of(x: number, y: number): number;
		place_of(x: number, y: number, rank: number): number;
		due(rank: number, frame: number, turns: number): boolean;
	};
})();

describe('the pixels that march in a frame', () => {
	test.each([1, 4, 8, 16])('a round of %d frames marches every pixel once', (turns) => {
		const marched = new Uint8Array(64 * 64);
		for (let frame = 5; frame < 5 + turns; frame++) {
			let now = 0;
			for (let y = 0; y < 64; y++)
				for (let x = 0; x < 64; x++) {
					if (!order.due(order.rank_of(x, y), frame % 16, turns)) continue;
					marched[y * 64 + x] = (marched[y * 64 + x] as number) + 1;
					now += 1;
				}
			expect(now).toBe((64 * 64) / turns);
		}
		expect(marched.every((times) => times === 1)).toBe(true);
	});

	test('each square of 4 x 4 pixels holds one pixel for each turn, where the group looks for it', () => {
		for (let square = 0; square < 64; square++) {
			const [x, y] = [square % 8, square >> 3];
			const found = new Set<number>();
			for (let rank = 0; rank < 16; rank++) {
				const place = order.place_of(x, y, rank);
				expect(order.rank_of(x * 4 + (place & 3), y * 4 + (place >> 2))).toBe(rank);
				found.add(place);
			}
			expect(found.size).toBe(16);
		}
	});
});

describe('the frames of a round', () => {
	const still: Change = { travel: 0, height: 20, seconds: 1 / 60, light: 0 };

	test('a slow view shares its march over the most frames, and a faster one over fewer', () => {
		expect(turnsOf(16, still)).toBe(16);
		// Over one round the camera moves a small share of its height over the clouds, whatever the speed.
		for (const height of [5, 10, 40])
			for (let travel = 0; travel < 0.06 * height; travel += 0.002 * height) {
				const turns = turnsOf(16, { ...still, height, travel });
				expect([1, 4, 8, 16]).toContain(turns);
				if (turns > 4) expect(turns * travel).toBeLessThanOrEqual(0.08 * height + 1e-9);
			}
		expect(turnsOf(16, { ...still, travel: 0.15 })).toBe(8);
		expect(turnsOf(16, { ...still, travel: 0.3 })).toBe(4);
	});

	test('a low camera takes fewer frames than a high one at the same speed', () => {
		const travel = 0.1;
		expect(turnsOf(16, { ...still, travel, height: 40 })).toBe(16);
		expect(turnsOf(16, { ...still, travel, height: 5 })).toBe(4);
	});

	test('a round takes the same time on a slow display, so it takes fewer frames there', () => {
		for (const rate of [120, 60, 30, 20, 10]) {
			const turns = turnsOf(16, { ...still, seconds: 1 / rate });
			expect(turns).toBeGreaterThanOrEqual(4);
			expect(turns / rate).toBeLessThanOrEqual(0.5);
		}
		expect(turnsOf(16, { ...still, seconds: 1 / 15 })).toBe(4);
		// The slowest displays take the shortest round, whatever moves.
		for (const rate of [7, 6, 5, 4])
			expect(turnsOf(16, { ...still, seconds: 1 / rate, travel: 0.5 })).toBe(2);
	});

	test('a turning light takes fewer frames', () => {
		expect(turnsOf(16, { ...still, light: 0.002 })).toBe(8);
	});

	test('a cut, a jump of the light and a set clock keep nothing', () => {
		expect(turnsOf(16, { ...still, travel: 5 })).toBe(1);
		expect(turnsOf(16, { ...still, light: 0.5 })).toBe(1);
		expect(turnsOf(16, { ...still, seconds: 4 })).toBe(1);
		expect(turnsOf(16, { ...still, seconds: -1 })).toBe(1);
		expect(turnsOf(16, { ...still, travel: Number.NaN })).toBe(1);
	});

	test('one preset keeps the sea', () => {
		expect(TURNS).toEqual({ low: 1, medium: 1, high: 16, ultra: 1 });
	});
});

test('the material sharpens a moving picture alone, and more the longer its round', () => {
	expect(keenOf(16, 0)).toBe(0);
	expect(keenOf(1, 5)).toBe(0);
	expect(keenOf(16, 0.25)).toBeCloseTo(keenOf(16, 9) / 2, 6);
	expect(keenOf(16, 9)).toBeGreaterThan(keenOf(4, 9));
	expect(keenOf(4, 9)).toBeGreaterThan(0);
});

/** A stand-in for the engine's passes that notes what the pass is told. */
function sea(most = 16, held?: number) {
	const told = { on: true, values: [] as number[], sets: 0, removed: 0 };
	const added = {} as { textures?: readonly unknown[]; history?: boolean; scale?: number };
	const render = {
		addPass(options: object) {
			Object.assign(added, options);
			return {};
		},
		setPassEnabled(_pass: unknown, on: boolean) {
			told.on = on;
		},
		setPassUniforms(_pass: unknown, values: readonly number[]) {
			told.values = [...values];
			told.sets += 1;
		},
		removePass() {
			told.removed += 1;
		},
	};
	const textures = { fromPass: () => ({}) };
	const shape = { drift: [0.5, 0.25], falls: [1, 2, 3, 4], top: -10 } as const;
	const maps = ['billows', 'walls'] as never;
	const kept = keepSea({ render, textures } as never, maps, shape, most, held);
	const eye = { place: [0, 10, 0], turn: [0, 0, 0, 1] };
	const camera = {
		getPosition: (out: number[]) => out.splice(0, 3, ...eye.place),
		getRotation: (out: number[]) => out.splice(0, 4, ...eye.turn),
	};
	let clock = 100;
	const step = (seconds = 1 / 60, shown = true) => {
		clock += seconds;
		return kept.step(camera as never, [0, 1, 0], 1, clock, shown, 1000);
	};
	kept.fit(48, 512);
	return { kept, told, added, eye, step };
}

describe('the pass', () => {
	test('reads the billows and the walls, and keeps its last picture at the full size', () => {
		const { added } = sea();
		expect(added).toMatchObject({
			textures: ['billows', 'walls'],
			history: true,
			scale: 1,
			format: 'rgba8unorm',
		});
		// The shader reads the maps in the order in which the pass gets them.
		const wgsl = shader(pass, 'seaWgsl');
		expect(wgsl).toMatch(/@group\(1\) @binding\(0\) var billows:/);
		expect(wgsl).toMatch(/@group\(1\) @binding\(1\) var walls:/);
		expect(wgsl).toContain('texture_storage_2d_array<rgba8unorm, write>');
	});

	test('runs from the first frame on, which marches every pixel, so play waits for no shader', () => {
		const { told, step } = sea();
		expect(step()).toBe(1);
		expect(told.on).toBe(true);
		expect(told.values.slice(20, 28)).toEqual([48, 512, 1, 0, 1, 2, 3, 4]);
		expect(step()).toBe(1);
		expect(told.values[22]).toBe(16);
	});

	test('takes the steps and the map of another preset', () => {
		const { kept, told, step } = sea();
		step();
		kept.fit(80, 256);
		step();
		expect(told.values.slice(20, 22)).toEqual([80, 256]);
	});

	test('gives the shader the way over the drifting clouds, and the turn of the frame before', () => {
		const { told, eye, step } = sea();
		step();
		step();
		const frame = told.values[15] as number;
		eye.place = [0.1, 10.2, -0.1];
		eye.turn = [0, 0.6, 0, 0.8];
		step(0.02);
		expect(told.values.slice(0, 8)).toEqual([0, 0.6, 0, 0.8, 0, 0, 0, 1]);
		expect(told.values.slice(8, 11)).toEqual([0.1, 10.2, -0.1]);
		const way = [0.1 + 0.5 * 0.02, 0.2, -0.1 + 0.25 * 0.02];
		for (let c = 0; c < 3; c++) expect(told.values[12 + c]).toBeCloseTo(way[c] as number, 6);
		expect(told.values[15]).toBe((frame + 1) % 16);
	});

	test('a cut marches every pixel in the same frame, and so does a second cut after it', () => {
		const { told, eye, step } = sea();
		for (let k = 0; k < 5; k++) step();
		expect(told.values[22]).toBe(16);
		for (const x of [60, 120]) {
			eye.place = [x, 12, 5];
			expect(step()).toBeGreaterThanOrEqual(1);
			expect(told.on).toBe(true);
			expect(told.values[22]).toBe(1);
		}
		step();
		expect(told.values[22]).toBe(16);
	});

	test('rests while the sheet stands in, and marches every pixel when it comes back', () => {
		const { told, step } = sea();
		for (let k = 0; k < 3; k++) step();
		const { sets } = told;
		expect(step(1 / 60, false)).toBe(0);
		expect(step(1 / 60, false)).toBe(0);
		expect(told).toMatchObject({ on: false, sets });
		expect(step()).toBe(1);
		expect(told.on).toBe(true);
		expect(told.values[22]).toBe(1);
	});

	test('sharpens the sea while the camera moves or turns, and eases it out once it stops', () => {
		const { eye, step } = sea();
		const settle = (move: () => void) => {
			let last = 0;
			for (let k = 0; k < 200; k++) {
				move();
				last = step() - 1;
			}
			return last;
		};
		expect(settle(() => {})).toBeLessThan(0.02);
		const moving = settle(() => {
			eye.place[0] = (eye.place[0] as number) + 0.05;
		});
		expect(moving).toBeCloseTo(keenOf(16, 9), 3);
		const after = step() - 1;
		expect(after).toBeLessThan(moving);
		expect(after).toBeGreaterThan(moving / 2);
		expect(settle(() => {})).toBeLessThan(0.02);
		let bearing = 0;
		const turning = settle(() => {
			bearing += 0.005;
			eye.turn = [0, Math.sin(bearing), 0, Math.cos(bearing)];
		});
		expect(turning).toBeCloseTo(keenOf(16, 9), 3);
	});

	test('a measurement holds every round at its own turns, and a cut still marches every pixel', () => {
		const { told, eye, step } = sea(16, 4);
		step();
		expect(told.values[22]).toBe(1);
		step();
		expect(told.values[22]).toBe(4);
		step(0.2);
		expect(told.values[22]).toBe(4);
		eye.place = [60, 12, 5];
		step();
		expect(told.values[22]).toBe(1);
	});

	test('goes with its memory when the scene lets it go', () => {
		const { kept, told } = sea();
		kept.remove();
		expect(told.removed).toBe(1);
	});
});

/**
 * The pass's shader over a level sea of cloud 10 m under the camera, whose tone changes from place to
 * place. The picture of the last frame is what the shader itself keeps of that sea.
 */
function level(way: number[], now: number[], then: number[]) {
	const [WIDTH, HEIGHT] = [96, 64];
	const globals: { [name: string]: Value } = {
		history: 'history',
		output: 'output',
		billows_sampler: 'sampler',
		nearness: 0,
		material: { tone: [1, 0, 0], reach: 1500 },
		block: {
			drawn: [WIDTH, HEIGHT, 0, 0],
			clock: [3, 0, 0, 0],
			inverseProjection: [
				[0.75, 0, 0, 0],
				[0, 0.5, 0, 0],
			],
			turn: now,
			turnThen: then,
			eye: [0, 0, 0, 0],
			way: [...way, 0],
		},
	};
	let last: number[][] = [];
	let stored: number[] = [];
	let marched = 0;
	const at = (x: number, y: number) =>
		last[
			Math.min(HEIGHT - 1, Math.max(0, y)) * WIDTH + Math.min(WIDTH - 1, Math.max(0, x))
		] as number[];
	const cloud = (from: number[], dir: number[]) => {
		const far = (-10 - (from[1] as number)) / (dir[1] as number);
		const x = (from[0] as number) + far * (dir[0] as number);
		const z = (from[2] as number) + far * (dir[2] as number);
		return {
			near: 1 / far,
			tone: 1 + 0.5 * Math.sin(x * 0.25),
			warm: 0.6 + 0.3 * Math.cos(z * 0.2),
		};
	};
	const run = runWgsl(shader(pass, 'seaWgsl'), globals, {
		textureLoad: (_map: string, [x, y]: number[]) => at(x as number, y as number),
		textureSampleLevel: (_map: string, _sampler: string, [u, v]: number[]) => {
			const [x, y] = [(u as number) * WIDTH - 0.5, (v as number) * HEIGHT - 0.5];
			const [i, j] = [Math.floor(x), Math.floor(y)];
			const mix = (a: number[], b: number[], f: number) =>
				a.map((value, c) => value + ((b[c] as number) - value) * f);
			const row = (y: number) => mix(at(i, y), at(i + 1, y), x - i);
			return mix(row(j), row(j + 1), y - j);
		},
		textureStore: (_map: string, _pixel: number[], _layer: number, value: number[]) => {
			stored = value;
			return undefined;
		},
		// The middle of the random numbers, so the grain is 0.
		pcg3d: () => [4294967295 / 2, 4294967295 / 2, 0],
		march: (eye: number[], dir: number[]) => {
			marched += 1;
			const { near, tone, warm } = cloud(eye, dir);
			globals.nearness = near;
			return [tone, warm, 0, 0.8];
		},
	});
	const picture = (turn: number[], place: number[]) =>
		Array.from({ length: WIDTH * HEIGHT }, (_, k) => {
			const block = globals.block as Record<string, Value>;
			Object.assign(block, { turn, eye: [...place, 0] });
			run('march_pixel', [k % WIDTH, Math.floor(k / WIDTH)]);
			return stored;
		});
	const wanted = picture(now, way);
	last = picture(then, [0, 0, 0]);
	Object.assign(globals.block as object, { turn: now, eye: [...way, 0] });
	marched = 0;
	return {
		run,
		wanted,
		empty: () => {
			last = last.map(() => [0, 0, 0, 0]);
		},
		keep(x: number, y: number) {
			const before = marched;
			run('keep_pixel', [x, y]);
			return { stored, marched: marched - before };
		},
		wantedAt: (x: number, y: number) => wanted[y * WIDTH + x] as number[],
		/** What the shader stored last. */
		last: () => stored,
	};
}

/** A turn of the camera that looks down by `down` and round by `round`, in radians. */
const looking = (down: number, round: number) => {
	const [sx, cx, sy, cy] = [
		Math.sin(-down / 2),
		Math.cos(-down / 2),
		Math.sin(round / 2),
		Math.cos(round / 2),
	];
	return [cy * sx, sy * cx, -sy * sx, cy * cx];
};

describe('a kept pixel', () => {
	const ahead = looking(0.9, 0);

	test.each([
		['ahead', [0, 0, -0.4], ahead, ahead],
		['aside', [0.4, 0, 0], ahead, ahead],
		['up', [0, 0.35, 0], ahead, ahead],
		['round', [0, 0, 0], looking(0.9, 0.06), ahead],
		['down', [0, 0, 0], looking(0.96, 0), ahead],
		['every way at once', [0.25, 0.1, 0.25], looking(0.93, 0.04), ahead],
	])(
		'shows the cloud that its ray meets now, with the camera going %s',
		(_name, way, now, then) => {
			const { keep, wantedAt } = level(way, now, then);
			const { wantedAt: old } = level([0, 0, 0], then, then);
			let [wrong, moved] = [0, 0];
			for (let y = 20; y < 48; y += 4)
				for (let x = 24; x < 72; x += 4) {
					const { stored, marched } = keep(x, y);
					expect(marched, 'the last frame saw this cloud').toBe(0);
					for (let c = 0; c < 3; c++) {
						const wanted = wantedAt(x, y)[c] as number;
						wrong += Math.abs((stored[c] as number) - wanted);
						moved += Math.abs((old(x, y)[c] as number) - wanted);
					}
				}
			// A pixel that stayed in its place would be off by the whole move.
			expect(wrong).toBeLessThan(moved * 0.15);
		},
	);

	test('marches where the last frame saw nothing of it', () => {
		const { keep, wantedAt } = level([0, 0, 0], looking(0.9, -0.2), ahead);
		const side = keep(94, 32);
		expect(side.marched).toBe(1);
		expect(side.stored).toEqual(wantedAt(94, 32));
		expect(keep(30, 32).marched).toBe(0);
	});

	test('marches where the last picture holds nothing yet', () => {
		const { empty, keep, wantedAt } = level([0, 0, 0], ahead, ahead);
		empty();
		const first = keep(40, 30);
		expect(first.marched).toBe(1);
		expect(first.stored).toEqual(wantedAt(40, 30));
	});

	test('holds the shares as they add to the picture, and never counts as empty', () => {
		const { run, keep, last } = level([0, 0, 0], ahead, ahead);
		const [tone, warm, opacity, far] = keep(48, 32).stored as [number, number, number, number];
		expect(opacity).toBeCloseTo(0.8, 6);
		// The straight ray down the middle meets the cloud 10 m under the camera at this place.
		const z = -10 / Math.tan(0.9);
		expect(tone * tone * 2.5).toBeCloseTo(1 * 0.8, 1);
		expect(warm * warm * 1.5).toBeCloseTo((0.6 + 0.3 * Math.cos(z * 0.2)) * 0.8, 1);
		expect(run('near_of', far)).toBeCloseTo(Math.sin(0.9) / 10, 2);
		run('keep', [1, 1], [0.2, 0.2, 0, 0]);
		expect(last()[3]).toBe(1 / 255);
		for (const near of [0, 1e-9, 0.001, 0.02, 0.5]) {
			const back = run('near_of', (run('packed', [0, 0, 0, near]) as number[])[3] as number);
			expect(back).toBeCloseTo(Math.max(near, 1 / 2048), 6);
		}
	});
});

describe('the material', () => {
	/** The cloud's color at a pixel, with rock at a distance along the view, or 0 for none. */
	const shown = (held: number[], { kept = 1, rock = 0, beside = held } = {}) => {
		const globals: { [name: string]: Value } = {
			keptSea: 'keptSea',
			frame: { resolution: [64, 64], index: 1, time: 0 },
			camera: { position: [0, 0, 0], view: 'view', projection: [0, [0, 2]] },
			material: { fine: 1, kept, top: -10, reach: 1500, warm: [0, 0, 0.5] },
		};
		const text = shader(material, 'cloudWgsl').replace(
			'(camera.view * vec4f(dir, 0.0)).z',
			'dir.z',
		);
		return runWgsl(text, globals, {
			pcg3d: () => [0, 0, 0],
			dpdx: () => [0, 0, 0],
			dpdy: () => [0, 0, 0],
			tone_at: () => [0.25, 0.5, 0],
			sceneDistance: () => rock,
			rock_fade: () => [0, 0, 0],
			textureLoad: (_map: string, [x, y]: number[]) => (x === 32 && y === 32 ? held : beside),
			march: () => 'marched',
		})('unlit', { fragCoord: [32.5, 32.5, 0, 1], relativePosition: [0, 0, -1] });
	};
	/** A pixel as the pass holds it: the two shares, the opacity and the distance's number. */
	const pixel = (tone: number, warm: number, opacity: number, far = 0.5) => [
		Math.sqrt((tone * opacity) / 2.5),
		Math.sqrt((warm * opacity) / 1.5),
		opacity,
		far,
	];

	test('shows the kept sea under its own air and light, divided by its opacity', () => {
		const color = shown(pixel(1.2, 0.8, 0.5)) as number[];
		for (const [c, level] of [0.3, 0.6, 0.4, 0.5].entries()) expect(color[c]).toBeCloseTo(level, 6);
		expect(shown(pixel(0, 0, 0))).toEqual([0, 0, 0, 0]);
	});

	test('marches itself without a kept sea, where rock ends the ray, and where nothing is kept', () => {
		expect(shown(pixel(1, 1, 1), { kept: 0 })).toBe('marched');
		expect(shown(pixel(1, 1, 1), { rock: 5 })).toBe('marched');
		expect(shown([0, 0, 0, 0])).toBe('marched');
	});

	test('sharpens the kept sea on request, and never past its neighbours', () => {
		const [here, beside] = [pixel(1, 1, 0.5), pixel(1, 1, 0.4)];
		const opacity = (kept: number, held = here, round = beside) =>
			(shown(held, { kept, beside: round }) as number[])[3] as number;
		expect(opacity(1)).toBe(0.5);
		// A peak stays as high as it is, since nothing beside it is higher.
		expect(opacity(1.5)).toBe(0.5);
		expect(opacity(1.5, beside, here)).toBe(0.4);
	});

	test('steepens an edge between its two sides', () => {
		const side = (x: number) => pixel(1, 1, x < 32 ? 0.2 : x > 32 ? 0.8 : 0.6);
		const run = runWgsl(
			shader(material, 'cloudWgsl'),
			{ keptSea: 'keptSea', frame: { resolution: [64, 64] } },
			{ textureLoad: (_map: string, [x]: number[]) => side(x as number) },
		);
		const sharp = (keen: number) => (run('kept_sea', [32, 32], keen) as number[])[2] as number;
		// The mean of the four neighbours is 0.55, so the pixel goes a share of 0.05 further up.
		expect(sharp(0.4)).toBeCloseTo(0.6 + 0.4 * 0.05, 6);
		expect(sharp(100)).toBe(0.8);
	});
});

describe("the pass's march", () => {
	test("is the material's own", () => {
		expect(part(pass, 'march')).toBe(part(material, 'march'));
	});

	test('keeps its shares in the ranges that the material reads them in', () => {
		const most = /^const MOST: .*$/m;
		expect(most.exec(pass)?.[0]).toBe(most.exec(material)?.[0] as string);
	});

	test("takes the material's numbers", () => {
		const cloud = /const CLOUD = \{([^}]*)\}/.exec(material)?.[1] ?? '';
		const of = (name: string) => {
			const text = new RegExp(`\\b${name}: ([^,\\n]+)`).exec(cloud)?.[1] ?? '';
			return text === 'CLOUD_TOP' ? CLOUD_TOP : Number(text);
		};
		const has = (name: string) =>
			Number(new RegExp(`sea\\.${name} = ([^;]+);`).exec(pass)?.[1] ?? Number.NaN);
		for (const name of ['top', 'depth', 'heap', 'tower', 'reach']) expect(has(name)).toBe(of(name));
		const drift = /const DRIFT = \[([^\]]+)\]/.exec(material)?.[1];
		expect(pass).toContain(`sea.drift = vec2f(${drift});`);
	});
});
