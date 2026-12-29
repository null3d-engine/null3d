// The kept sea marches one pixel in some in each frame, so these tests hold what keeps the picture
// whole: a round marches every pixel once, fewer frames share a round as the picture changes faster,
// a cut keeps nothing, and the pass's march is the material's own, with the same numbers.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { type Change, keepSea, TURNS, turnsOf } from './cloud-turns';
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
			if (turns > 4) expect(turns / rate).toBeLessThanOrEqual(0.5);
		}
		expect(turnsOf(16, { ...still, seconds: 1 / 15 })).toBe(4);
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

/** A stand-in for the engine's passes that notes what the pass is told. */
function sea() {
	const told = { on: true, values: [] as number[], sets: 0 };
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
	};
	const textures = { fromPass: () => ({}) };
	const kept = keepSea({ render, textures } as never, ['billows', 'walls'] as never, {
		drift: [0.5, 0.25],
		falls: [1, 2, 3, 4],
		top: -10,
	});
	const eye = { place: [0, 10, 0], turn: [0, 0, 0, 1] };
	const camera = {
		getPosition: (out: number[]) => out.splice(0, 3, ...eye.place),
		getRotation: (out: number[]) => out.splice(0, 4, ...eye.turn),
	};
	let clock = 100;
	const step = (seconds = 1 / 60, shown = true) => {
		clock += seconds;
		return kept.step(camera as never, [0, 1, 0], 1, clock, shown);
	};
	return { kept, told, added, eye, step };
}

describe('the pass', () => {
	test('reads the billows and the walls, and keeps its last picture at the full size', () => {
		const { added, told } = sea();
		expect(added).toMatchObject({ textures: ['billows', 'walls'], history: true, scale: 1 });
		expect(told.on).toBe(false);
	});

	test('starts once two frames are known, and marches every pixel in its first frame', () => {
		const { kept, told, step } = sea();
		kept.fit('high', 48, 512);
		expect(step()).toBe(false);
		expect(told.on).toBe(false);
		expect(step()).toBe(true);
		expect(told.on).toBe(true);
		expect(told.values.slice(20, 28)).toEqual([48, 512, 1, 0, 1, 2, 3, 4]);
		expect(step()).toBe(true);
		expect(told.values[22]).toBe(16);
	});

	test('gives the shader the way over the drifting clouds, and the turn of the frame before', () => {
		const { kept, told, eye, step } = sea();
		kept.fit('high', 48, 512);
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

	test('a cut leaves the frame to the material, and the next frame marches every pixel anew', () => {
		const { kept, told, eye, step } = sea();
		kept.fit('high', 48, 512);
		for (let k = 0; k < 5; k++) step();
		expect(told.values[22]).toBe(16);
		eye.place = [60, 12, 5];
		expect(step()).toBe(false);
		expect(told.on).toBe(false);
		expect(step()).toBe(true);
		expect(told.values[22]).toBe(1);
		expect(step()).toBe(true);
		expect(told.values[22]).toBe(16);
	});

	test('rests for the presets that march every pixel, and while the sheet stands in', () => {
		const { kept, told, step } = sea();
		for (const preset of ['low', 'medium', 'ultra'] as const) {
			kept.fit(preset, 48, 256);
			for (let k = 0; k < 3; k++) expect(step()).toBe(false);
		}
		expect(told.sets).toBe(0);
		kept.fit('high', 48, 512);
		expect(step()).toBe(true);
		expect(step(1 / 60, false)).toBe(false);
		expect(told.on).toBe(false);
	});
});

describe("the pass's march", () => {
	test("is the material's own", () => {
		expect(part(pass, 'march')).toBe(part(material, 'march'));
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
