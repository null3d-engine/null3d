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

/** The pass's shader over a picture, with a stand-in for what a pixel does when it marches or stays. */
function picture(width: number, height: number, turns: number, layers = [0, 0, 1, 2]) {
	const block = {
		drawn: [width, height, 0, 0],
		way: [0, 0, 0, 0],
		march: [48, 512, turns, 0],
		layers,
	};
	const written: { x: number; y: number; group: number; marched: boolean }[] = [];
	let group = 0;
	const note =
		(marched: boolean) =>
		([x = 0, y = 0]: number[]) => {
			written.push({ x, y, group, marched });
			return undefined;
		};
	const run = runWgsl(
		shader(pass, 'seaWgsl'),
		{ block },
		{
			sea_values: () => ({}),
			pixel_hash: ([x = 0, y = 0]: number[]) => Math.imul(x * 73 + y * 151 + 7, 2654435761) >>> 9,
			march_pixel: note(true),
			keep_pixel: note(false),
		},
	);
	const [across, down] = [Math.ceil(width / 8), Math.ceil(height / 8)];
	return (frame: number) => {
		block.way[3] = frame % 16;
		written.length = 0;
		for (group = 0; group < across * down; group++) {
			const at = [group % across, Math.floor(group / across), 0] as const;
			for (let k = 0; k < 64; k++) {
				const local = [k % 8, k >> 3, 0] as const;
				run('main', [...at], [...local], [at[0] * 8 + local[0], at[1] * 8 + local[1], 0]);
			}
		}
		return written;
	};
}

describe('a run of the pass', () => {
	// Two whole tiles of 32 pixels, and tiles that the right and the lower edge cut.
	const [WIDTH, HEIGHT] = [70, 38];

	test.each([1, 4, 16])(
		'writes every pixel once in a frame, with %d frames in a round',
		(turns) => {
			const draw = picture(WIDTH, HEIGHT, turns);
			const marches = new Uint8Array(WIDTH * HEIGHT);
			for (let frame = 3; frame < 3 + turns; frame++) {
				const writes = new Uint8Array(WIDTH * HEIGHT);
				const inGroup = new Map<number, number>();
				for (const { x, y, group, marched } of draw(frame)) {
					if (x >= WIDTH || y >= HEIGHT) throw new Error(`${x}, ${y} lies outside the picture`);
					writes[y * WIDTH + x] = (writes[y * WIDTH + x] as number) + 1;
					if (!marched) continue;
					marches[y * WIDTH + x] = (marches[y * WIDTH + x] as number) + 1;
					// The groups of the whole tiles march with all their threads or with none.
					if (x < 64 && y < 32) inGroup.set(group, (inGroup.get(group) ?? 0) + 1);
				}
				expect(writes.every((times) => times === 1)).toBe(true);
				expect(inGroup.size).toBe(32 / turns);
				for (const threads of inGroup.values()) expect(threads).toBe(64);
			}
			expect(marches.every((times) => times === 1)).toBe(true);
		},
	);

	test('writes nothing before both maps are on the GPU', () => {
		expect(picture(32, 32, 1, [0, 0, 1, -1])(0)).toHaveLength(0);
		expect(picture(32, 32, 1, [0, 0, -1, 2])(0)).toHaveLength(0);
		expect(picture(32, 32, 1, [0, 0, 0, 0])(0)).toHaveLength(32 * 32);
	});

	test('reads each map from its own layer', () => {
		const run = runWgsl(
			shader(pass, 'seaWgsl'),
			{
				billows: 'billows',
				walls: 'walls',
				billows_sampler: 'billows',
				walls_sampler: 'walls',
				block: { layers: [0, 0, 3, 5] },
			},
			{ textureSampleLevel: (...read: Value[]) => read },
		);
		expect(run('billow', [0.2, 0.3], 1.5)).toEqual(['billows', 'billows', [0.2, 0.3], 5, 1.5]);
		expect(run('rim', 0.7)).toEqual(['walls', 'walls', [0.7, 0.5], 3, 0]);
	});
});

describe('the filter that reads the last picture', () => {
	const [WIDTH, HEIGHT] = [24, 20];
	/** The filter over a picture of one number a pixel, and the same picture's pixels. */
	const over = (value: (x: number, y: number) => number) => {
		const at = (x: number, y: number) =>
			value(Math.min(WIDTH - 1, Math.max(0, x)), Math.min(HEIGHT - 1, Math.max(0, y)));
		const run = runWgsl(
			shader(pass, 'seaWgsl'),
			{ history: 'history', billows_sampler: 'sampler', block: { drawn: [WIDTH, HEIGHT, 0, 0] } },
			{
				textureSampleLevel: (_map: string, _sampler: string, [u = 0, v = 0]: number[]) => {
					const [x, y] = [u * WIDTH - 0.5, v * HEIGHT - 0.5];
					const [i, j] = [Math.floor(x), Math.floor(y)];
					const row = (y: number) => at(i, y) + (at(i + 1, y) - at(i, y)) * (x - i);
					return [row(j) + (row(j + 1) - row(j)) * (y - j)];
				},
			},
		);
		return {
			at,
			read: (x: number, y: number) => (run('kept_sharp', [x, y]) as number[])[0] as number,
		};
	};
	/** The weights of the Catmull-Rom spline for the pixels at -1, 0, 1 and 2. */
	const weights = (f: number) => [
		-0.5 * f + f * f - 0.5 * f ** 3,
		1 - 2.5 * f * f + 1.5 * f ** 3,
		0.5 * f + 2 * f * f - 1.5 * f ** 3,
		-0.5 * f * f + 0.5 * f ** 3,
	];

	test('is the Catmull-Rom spline through the twelve nearest pixels', () => {
		const { at, read } = over((x, y) => 0.5 + 0.5 * Math.sin(x * 12.9898 + y * 78.233));
		for (let k = 0; k < 40; k++) {
			const [x, y] = [4 + ((k * 7.37) % 15), 4 + ((k * 3.91) % 11)];
			const [i, j] = [Math.floor(x - 0.5), Math.floor(y - 0.5)];
			const [across, down] = [weights(x - 0.5 - i), weights(y - 0.5 - j)];
			let [sum, all] = [0, 0];
			for (const [b, v] of down.entries())
				for (const [a, u] of across.entries()) {
					// The four corners of the sixteen pixels count for almost nothing, and cost four reads.
					if ((a === 0 || a === 3) && (b === 0 || b === 3)) continue;
					sum += at(i + a - 1, j + b - 1) * u * v;
					all += u * v;
				}
			expect(read(x, y)).toBeCloseTo(sum / all, 9);
		}
	});

	test('keeps a curve exactly, where a straight blend of two pixels softens it', () => {
		const { read } = over((x) => (x + 0.5) ** 2);
		for (const x of [6.7, 9, 11.35]) expect(read(x, 8.5)).toBeCloseTo(x * x, 9);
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
	expect(keenOf(16, 9)).toBeCloseTo(0.3, 6);
});

/** A stand-in for the engine's passes that notes what the pass is told. */
function sea(most = 16, held?: number, { steps = false, tall = 1000 } = {}) {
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
	const engine = { held: steps };
	const kept = keepSea({ render, textures, engine } as never, maps, shape, most, held);
	const eye = { place: [0, 10, 0], turn: [0, 0, 0, 1] };
	const camera = {
		getPosition: (out: number[]) => out.splice(0, 3, ...eye.place),
		getRotation: (out: number[]) => out.splice(0, 4, ...eye.turn),
	};
	let clock = 100;
	const step = (seconds = 1 / 60, shown = true) => {
		clock += seconds;
		return kept.step(camera as never, [0, 1, 0], 1, clock, shown, tall);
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

	test('a still camera sharpens nothing, whatever its turn', () => {
		// The engine gives a turn in 32 bits, so its length is seldom exactly 1.
		for (let pose = 0; pose < 200; pose++) {
			const { eye, step } = sea(16, undefined, { tall: 1720 });
			const [heading, pitch] = [pose * 0.7311, Math.sin(pose) * 0.6];
			const [s, c, t, u] = [heading / 2, heading / 2, pitch / 2, pitch / 2].map((v, k) =>
				k % 2 ? Math.cos(v) : Math.sin(v),
			) as [number, number, number, number];
			eye.turn = [c * t, s * u, -s * t, c * u].map(Math.fround);
			for (let k = 0; k < 3; k++) expect(step()).toBe(1);
			// A turn and its opposite are the same.
			eye.turn = eye.turn.map((v) => -v);
			expect(step()).toBe(1);
		}
	});

	test('sharpens a taller picture sooner, as it moves by more pixels', () => {
		const strength = (tall: number) => {
			const { eye, step } = sea(16, undefined, { tall });
			let bearing = 0;
			for (let k = 0; k < 300; k++) {
				bearing += 0.0002;
				eye.turn = [0, Math.sin(bearing / 2), 0, Math.cos(bearing / 2)];
				step();
			}
			return step() - 1;
		};
		// 0.0002 radians are a fortieth of a pixel for each 100 pixels of the height.
		const pixels = (tall: number) => (0.0002 * tall) / (2 * Math.tan(Math.PI / 8));
		for (const tall of [400, 1600]) {
			const wanted = keenOf(16, pixels(tall));
			// The last frame stood still, so a sixteenth of the strength went.
			expect(strength(tall)).toBeCloseTo((wanted * 15) / 16, 4);
		}
	});

	test('takes no more frames in a round than the preset gives', () => {
		const { told, step } = sea(8);
		for (let k = 0; k < 4; k++) step();
		expect(told.values[22]).toBe(8);
	});

	test('marches every pixel and sharpens nothing where the engine steps the scene', () => {
		for (const held of [undefined, 4]) {
			const { told, eye, step } = sea(16, held, { steps: true });
			for (let k = 0; k < 20; k++) {
				eye.place = [k * 0.1, 10, 0];
				eye.turn = [0, Math.sin(k * 0.01), 0, Math.cos(k * 0.01)];
				expect(step()).toBe(1);
				expect(told.values[22]).toBe(1);
			}
			// A second frame at the same time draws the same.
			expect(step(0)).toBe(1);
			expect(told.values[22]).toBe(1);
		}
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
function level(
	way: number[],
	now: number[],
	then: number[],
	stand: Parameters<typeof runWgsl>[2] = {},
) {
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
		...stand,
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
		/** The unit direction in the scene of a pixel's ray. */
		rayOf: (x: number, y: number) =>
			run('normalize', run('turned', run('ray_of', [x + 0.5, y + 0.5]), now)) as number[],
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

	test('marches at the edge where the sea comes into view by a part of a pixel', () => {
		// A third of a pixel to the right in each frame: the last column's place lies past the middle of
		// the last frame's outermost pixel, and a read there would repeat that pixel.
		const { keep, wantedAt } = level([0, 0, 0], looking(0.9, -0.0035), ahead);
		for (const y of [8, 32, 56]) {
			const edge = keep(95, y);
			expect(edge.marched).toBe(1);
			expect(edge.stored).toEqual(wantedAt(95, y));
			expect(keep(94, y).marched).toBe(0);
			expect(keep(0, y).marched).toBe(0);
		}
		// A picture that stands still reads its outermost pixels in their middles, and marches none.
		const { keep: still } = level([0, 0, 0], ahead, ahead);
		for (const [x, y] of [
			[0, 0],
			[95, 0],
			[0, 63],
			[95, 63],
		] as const)
			expect(still(x, y).marched).toBe(0);
	});

	test('finds its place by the distance of the cloud there, in two looks', () => {
		// A camera that comes down fast, so the distance at the place is not the one at the pixel.
		const way = [0, -0.9, -1.8];
		const { run, keep, rayOf } = level(way, ahead, ahead, {
			kept_sharp: (place: number[]) => [...place, 0, 1],
		});
		let apart = 0;
		for (let y = 14; y < 44; y += 3)
			for (let x = 20; x < 76; x += 5) {
				const place = keep(x, y).stored.slice(0, 2) as [number, number];
				const there = run('near_of', (run('kept_at', place) as number[])[3] as number);
				const again = run('place_then', rayOf(x, y), there) as [number, number];
				apart = Math.max(apart, Math.hypot(again[0] - place[0], again[1] - place[1]));
			}
		// One look leaves a hundredth of a pixel here, and none a quarter of one.
		expect(apart).toBeLessThan(0.002);
	});

	test('has no place behind the last camera', () => {
		const { run } = level([0, 0, 0], ahead, ahead);
		expect(run('place_then', [0, Math.sin(0.9), Math.cos(0.9)], 0.1)).toEqual([-1, -1]);
	});

	test('marches with its own width, random start and grain', () => {
		const top = 4294967295;
		const cells: number[][] = [];
		const marches: unknown[][] = [];
		const { run, last } = level([0, 0, 0], ahead, ahead, {
			pcg3d: (cell: number[]) => {
				cells.push(cell);
				return [top * 0.25, top, 0];
			},
			march: (...values: unknown[]) => {
				marches.push(values);
				return [1, 0.6, 0, 0.8];
			},
		});
		cells.length = 0;
		marches.length = 0;
		run('march_pixel', [40, 20]);
		// The clock stands at 3 seconds, and each sixtieth of one takes other numbers.
		expect(cells).toEqual([[40, 20, 180]]);
		const [, , , width, start] = marches[0] as number[];
		expect(width).toBeCloseTo((2 * 0.5) / 64, 9);
		expect(start).toBe(0.25);
		// Half a step of the eight bits on each number but the opacity.
		const [tone, warm, opacity, far] = last() as [number, number, number, number];
		const bare = run('packed', [0.8, 0.48, 0.8, 0]) as number[];
		expect(tone - (bare[0] as number)).toBeCloseTo(0.5 / 255, 9);
		expect(warm - (bare[1] as number)).toBeCloseTo(0.5 / 255, 9);
		expect(opacity).toBe(0.8);
		expect(far).toBeGreaterThan(0.5 / 255 - 1e-9);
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
	const shown = (
		held: number[],
		{
			kept = 1,
			rock = 0,
			beside = held,
			at = (x: number, y: number) => (x === 32 && y === 32 ? held : beside),
		} = {},
	) => {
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
			textureLoad: (_map: string, [x = 0, y = 0]: number[]) => at(x, y),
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

	test('shows the kept sea as it is where nothing moves, and reads the four pixels beside it alone', () => {
		// The pixel in the middle of a slope that gets steeper to the west.
		const opacity = (kept: number, off: number) => {
			const step = (x: number, y: number) =>
				Math.abs(x - 32) + Math.abs(y - 32) > 1 ? off : x < 32 ? 0.9 : x > 32 ? 0.4 : 0.5;
			return (
				shown(pixel(1, 1, 0.5), { kept, at: (x, y) => pixel(1, 1, step(x, y)) }) as number[]
			)[3];
		};
		expect(opacity(1, 0.9)).toBe(0.5);
		// The mean of the four is 0.575, so the pixel goes a share of 0.075 down.
		for (const off of [0.1, 0.9]) expect(opacity(1.3, off)).toBeCloseTo(0.5 - 0.3 * 0.075, 6);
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
