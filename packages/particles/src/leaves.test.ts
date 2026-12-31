// The settling leaves' page side: the block that it lays out for the module, the leaves' shapes, and
// the module's own answer to such a block.
import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SketchContext } from '@null3d/engine';
import { cameraOnBoat } from '../../../tests/pages/lib/camera-on-boat';
import { type LeafOutline, leafArch, leafMesh, leafRibs } from './leaf-mesh';
import {
	createLeaves,
	type LaidLeaf,
	type LeavesOptions,
	laidPlaces,
	leavesBlock,
	showLeaves,
	writeLeafAir,
} from './leaves';
import * as L from './leaves-layout';
import { type LeavesExports, run } from './leaves-task';

const root = join(import.meta.dir, '../../..');

const options = {
	from: [
		{ at: [0, 5, 0], radius: 3 },
		{ at: [4, 6, 2], radius: 2, colors: [[0.6, 0.02, 0.018]] },
	],
	ground: { size: 30, height: (x) => (x > 12 ? Number.NaN : 0.1 * x) },
	water: {
		level: 0.2,
		ripple: 0.5,
		waveAmplitude: 0.4,
		windLift: 0.014,
		bodies: [
			{
				contains: (x) => x < -5,
				currentAt(_x, _z, out) {
					out[0] = 0.5;
					out[1] = -0.25;
				},
			},
		],
	},
	stones: [
		{ at: [2, 0.8, 1], radius: 0.5 },
		{ at: [-2, 0.6, 1], radius: 0.6, height: (x: number) => 0.6 + x },
	],
	count: 400,
	moving: 64,
} satisfies LeavesOptions;

/** Leaves along two walls that stand 300 meters apart. */
const walls: LaidLeaf[] = Array.from({ length: 60 }, (_, k) => ({
	at: [k < 40 ? 0.1 * k : 300, 2, k < 40 ? 0 : 0.2 * k],
	loose: 0,
}));

describe('the leaves’ block', () => {
	it('keeps each number where the module reads it', () => {
		const rust = readFileSync(join(root, 'crates/null3d-leaves-wasm/src/layout.rs'), 'utf8');
		const there = new Map(
			[...rust.matchAll(/pub const (\w+): usize = (\d+);/g)].map(([, name, at]) => [
				name,
				Number(at),
			]),
		);
		const here = Object.entries(L).filter(([name]) => !/^(RATE|ROUND|MAP|ROW_\w+)$/.test(name));
		expect(here.length).toBeGreaterThan(30);
		const [, map] = /pub const MAP[^=]*= \[([^\]]*)\]/.exec(rust) as unknown as [string, string];
		const names = map.match(/\w+/g) as string[];
		expect(names.map((name) => there.get(name))).toEqual(L.MAP);
		for (const [name, at] of here) expect([name, there.get(name)]).toEqual([name, at as number]);
	});

	it('holds the ground, the water, the stones and the crowns that the page gives', () => {
		const block = leavesBlock(options, 90);
		const at = (place: number, k = 0) => block[(block[place] as number) + k] as number;
		const side = block[L.H_SIDE] as number;
		expect(side).toBe(101);
		expect(block[L.H_FIRST]).toBe(90);
		// The first sample stands at the ground's corner, and the last one where there is no ground.
		expect(at(L.H_HEIGHT_AT)).toBeCloseTo(-1.5, 6);
		expect(at(L.H_HEIGHT_AT, side - 1)).toBeNaN();
		expect([at(L.H_WET_AT), at(L.H_WET_AT, 60)]).toEqual([1, 0]);
		expect([at(L.H_FLOW_AT), at(L.H_FLOW_AT, 1)]).toEqual([0.5, -0.25]);
		expect([0, 1, 2].map((k) => at(L.H_WATER_AT, k))).toEqual(
			[0.2, 0.2, 0.014].map((x) => Math.fround(x)),
		);
		const stone = (k: number) =>
			Array.from({ length: L.STONE }, (_, n) => at(L.H_STONE_AT, k * L.STONE + n));
		expect(stone(0)).toEqual([2, 1, 0.5, 0.8, 0].map(Math.fround));
		// The second stone's surface rises by a meter for each meter along x.
		const cap = stone(1)[4] as number;
		expect(block[cap]).toBeCloseTo(-2, 5);
		expect(block[cap + L.CAP * L.CAP - 1]).toBeCloseTo(-0.8, 5);
		// The second crown's one color follows those that the first one takes by default.
		const first = at(L.H_CROWN_AT, 5) as number;
		expect([4, 5].map((k) => at(L.H_CROWN_AT, L.CROWN + k))).toEqual([first, 1]);
		expect(at(L.H_COLOR_AT, first * L.COLOR)).toBe(Math.fround(0.6));
		expect(block.length).toBe((block[L.H_ACTIVE_AT] as number) + 400);
	});

	it('gives the crowns and each place of laid leaves its own square of the ground', () => {
		const block = leavesBlock({ ...options, laid: walls }, 0);
		const place = (k: number) => {
			const from = (block[L.H_PLACE_AT] as number) + k * L.PLACE;
			return block.slice(from, from + L.PLACE);
		};
		const [falls, near, far] = [place(0), place(1), place(2)];
		expect([block[L.H_PLACES], block[L.H_COUNT], block[L.H_OWN]]).toEqual([3, 460, 400]);
		expect([falls, near, far].map((p) => [p[L.P_FIRST], p[L.P_COUNT], p[L.P_ROWS]])).toEqual([
			[0, 400, 400],
			[400, 40, 0],
			[440, 20, 0],
		]);
		// The map of a place reaches past its leaves on every side, and holds the same ground.
		const [cornerX, cornerZ, cell] = [1, 2, 3].map((k) => near[k] as number) as [
			number,
			number,
			number,
		];
		expect(cornerX).toBeCloseTo(-4, 4);
		expect(cornerX + cell * ((near[0] as number) - 1)).toBeCloseTo(7.9, 4);
		expect(cornerZ).toBeCloseTo(-5.95, 4);
		// These leaves lie fast, so no place of them needs a map.
		expect([block[L.H_POOL], near[L.P_READY], falls[L.P_READY]]).toEqual([0, 0, 1]);
		expect(far[L.P_MIDDLE]).toBe(300);
		expect(far[L.P_RADIUS]).toBeCloseTo(1.9, 4);
	});

	it('hands over each laid leaf as the page gives it', () => {
		const laid: LaidLeaf[] = [
			{ at: [1, 2, 3], normal: [-0.6, 0.8, 0], size: 0.05, color: [0.1, 0.2, 0.3], loose: 0.5 },
		];
		const still = camera([0, 0, 0]);
		const block = leavesBlock({ ground: { height: () => 0 }, laid, camera: still }, 0);
		const from = block[L.H_LAID_AT] as number;
		expect([...block.slice(from, from + L.LAID)].map((x) => x + 0)).toEqual(
			[1, 2, 3, 0.75, 0, 0.05, 0.1, 0.2, 0.3, 0.5, 0].map(Math.fround),
		);
		expect([block[L.H_COUNT], block[L.H_OWN], block[L.H_CROWNS]]).toEqual([1, 0, 0]);
	});
});

/** Air that blows and swirls, and sends no gust. */
const air = {
	base: [2, 0, 0.5, 3],
	gust: [0, 14, 2, 6],
	swirl: [0, 0.08, 1.2],
	surge: [0, 13, 4.5, 1.2],
	sent: [0, 0, 0, 0],
};
const wind = { air } as unknown as NonNullable<LeavesOptions['wind']>;

/** Leaves spread by chance over a square of the ground, `wide` meters on each side. */
function spread(count: number, wide: number): LaidLeaf[] {
	const at = (k: number, share: number) => ((k * share) % 1) * wide;
	return Array.from({ length: count }, (_, k) => ({ at: [at(k, 0.7548777), 0, at(k, 0.5698403)] }));
}

/**
 * A camera with no parent, at a place that a test moves. No frame runs here, so its world getter
 * gives the origin, as the engine's does until the first frame has run.
 */
const camera = (eye: readonly number[]) =>
	({
		getParent: () => null,
		getPosition(out: { [index: number]: number }) {
			for (const [k, at] of eye.entries()) out[k] = at;
		},
		getWorldPosition(out: { [index: number]: number }) {
			for (let k = 0; k < 3; k++) out[k] = 0;
		},
	}) as unknown as NonNullable<LeavesOptions['camera']>;

describe('a wide scene of laid leaves', () => {
	it.each([
		[3_000, 500],
		[16_384, 1_000],
	])(
		'of %i leaves over %i meters needs little memory, and each address is exact',
		(count, wide) => {
			let asked = 0;
			const height = () => {
				asked++;
				return 0;
			};
			const laid = spread(count, wide);
			const block = leavesBlock({ ground: { height }, laid, camera: camera([0, 0, 0]), wind }, 0);
			expect(block[L.H_PLACES]).toBeGreaterThan(1_000);
			expect([block[L.H_POOL], asked]).toEqual([32, 0]);
			expect(block.length * 4).toBeLessThan(12e6);
			// The last list ends where the block ends. A 32-bit float holds each whole number up to there.
			expect((block[L.H_ACTIVE_AT] as number) + count).toBe(block.length);
			expect(block.length).toBeLessThan(2 ** 24);
		},
	);
});

describe('the places of laid leaves', () => {
	it('hold leaves that are close together, in an order that spreads the first ones', () => {
		const places = laidPlaces(walls);
		expect(places.map(({ leaves }) => leaves.length)).toEqual([40, 20]);
		const first = places[0]?.leaves.slice(0, 8).map(({ at }) => at[0]) as number[];
		// The first fifth of the leaves reaches over both halves of the wall, in each quarter of it.
		for (let k = 0; k < 4; k++) expect(first.some((x) => x >= k && x < k + 1)).toBe(true);
	});

	it.each([
		['a disc by the golden angle', (k: number) => [3 * Math.sqrt(k / 2_000), k * 2.399963]],
		['a ring by the golden angle', (k: number) => [2 + ((k * 0.7548777) % 1), k * 2.399963]],
		[
			'a disc by the golden cut',
			(k: number) => [3 * Math.sqrt(k / 2_000), k * 0.618034 * 6.283185],
		],
	] as const)('spread the first leaves of %s over all of it', (_, polar) => {
		const laid = Array.from({ length: 2_000 }, (_, k): LaidLeaf => {
			const [r, turn] = polar(k) as [number, number];
			return { at: [r * Math.cos(turn), 0, r * Math.sin(turn)] };
		});
		const [place] = laidPlaces(laid);
		// Of 150 leaves, each of 12 wedges gets about a dozen.
		const wedges = new Array<number>(12).fill(0);
		for (const { at } of place?.leaves.slice(0, 150) ?? []) {
			const wedge = Math.floor((Math.atan2(at[2], at[0]) / Math.PI + 1) * 6) % 12;
			wedges[wedge] = (wedges[wedge] as number) + 1;
		}
		expect(Math.min(...wedges)).toBeGreaterThanOrEqual(4);
		expect(Math.max(...wedges)).toBeLessThanOrEqual(26);
	});
});

describe('the options of createLeaves', () => {
	const refused = (bad: Partial<LeavesOptions>) =>
		expect(createLeaves({} as SketchContext, { ...options, ...bad })).rejects;
	const { ground, from } = options;
	const camera = {} as NonNullable<LeavesOptions['camera']>;

	it('refuses a crown with an empty list of colors', () =>
		refused({ from: [{ at: [0, 5, 0], radius: 3, colors: [] }, ...from] }).toThrow(/E2700.*color/));

	it('refuses a middle of the ground that is not two numbers', async () => {
		await refused({ ground: { ...ground, center: [Number.NaN, 0] } }).toThrow(/E2700.*center/);
		await refused({ ground: { ...ground, center: [0] as never } }).toThrow(/E2700.*center/);
	});

	it('refuses laid leaves that it cannot lay', async () => {
		const at = [0, 0, 0] as const;
		await refused({ laid: [{ at }] }).toThrow(/E2700.*camera/);
		await refused({ camera, laid: [{ at, normal: [1, 0, 0] }] }).toThrow(/E2700.*normal/);
		await refused({ camera, laid: [{ at, loose: 2 }] }).toThrow(/E2700.*loose/);
		await refused({ from: [] }).toThrow(/E2700.*from.*laid/);
		const laid = new Array(16_000).fill({ at });
		await refused({ camera, laid }).toThrow(/E2700.*16400 leaves/);
	});

	it('refuses an outline that no blade can be made from', async () => {
		const side = (...points: [number, number][]) => ({ shape: { side: points } });
		await refused(side([0, 1], [0.3, 0], [0, -1])).toThrow(/E2700.*shape/);
		await refused(side([0.1, 1], [0.3, 0.5], [0.3, 0], [0, -1])).toThrow(/E2700.*shape/);
		// The notch under the upper lobe hides behind the lobe below it.
		const hook = side(
			[0, 1],
			[0.5, 1],
			[0.5, 0.9],
			[0.05, 0.9],
			[0.05, -0.9],
			[0.5, -0.9],
			[0, -1],
		);
		await refused(hook).toThrow(/E2700.*shape/);
		const plain = side([0, 1], [0.4, 0.4], [0.4, -0.4], [0, -1]);
		await refused({ shape: { ...plain.shape, joint: Number.NaN } }).toThrow(/E2700.*shape/);
	});

	it('refuses leaves that never come down', () => refused({ fall: 0 }).toThrow(/E2700.*fall 0/));
});

/** A birch's blade, as a page would give one of its own. */
const birch: LeafOutline = {
	side: [
		[0, 6],
		[0.8, 3],
		[1.9, 1.2],
		[1.6, 0.2],
		[0, 0],
	],
};
const SHAPES = {
	maple: 'maple',
	oval: 'oval',
	willow: 'willow',
	oak: 'oak',
	chestnut: 'chestnut',
	birch,
} as const;

describe('the leaves’ shapes', () => {
	for (const [name, shape] of Object.entries(SHAPES))
		it(`gives the ${name} leaf one unit of length, few triangles, and faces that look up`, () => {
			for (const level of [0, 1, 2, 3] as const) {
				const { positions, indices, uvs } = leafMesh(shape, level);
				const p = positions as Float32Array;
				const list = indices as Uint16Array;
				expect(list.length / 3).toBeLessThanOrEqual([110, 17, 6, 2][level] as number);
				const blade = [...list].filter((_, k) => level > 1 || k < list.length - 3);
				const along = blade.map((v) => p[v * 3 + 2] as number);
				// A simpler level may lose the lobes that hang below the stem.
				const length = Math.max(...along) - Math.min(...along);
				expect(length).toBeLessThan(1 + 1e-5);
				expect(length).toBeGreaterThan(level === 0 ? 1 - 1e-5 : 0.85);
				for (let t = 0; t < list.length; t += 3) {
					const [a, b, c] = [0, 1, 2].map((k) => (list[t + k] as number) * 3) as [
						number,
						number,
						number,
					];
					const side = (from: number, to: number, axis: number) =>
						(p[to + axis] as number) - (p[from + axis] as number);
					expect(side(a, b, 2) * side(a, c, 0) - side(a, b, 0) * side(a, c, 2)).toBeGreaterThan(0);
				}
				// The coordinates are flat on the leaf, alike at every level, and hold the whole blade.
				const uv = uvs as Float32Array;
				expect(Math.min(...uv)).toBeGreaterThanOrEqual(0);
				expect(Math.max(...uv)).toBeLessThanOrEqual(1);
				// The blade curls up, so its edge stands clear of the ground that its middle lies on.
				for (let v = 1; v < p.length / 3; v++)
					expect(p[v * 3 + 1] as number).toBeGreaterThan(-0.02);
			}
		});

	it('curl: the driest leaf lifts its edge by a fifth to a third of its length', () => {
		for (const shape of Object.values(SHAPES)) {
			expect(leafArch(shape)).toBeGreaterThan(0.2);
			expect(leafArch(shape)).toBeLessThan(0.34);
		}
	});

	it('cover as much ground from far away as from close by', () => {
		const covers = (shape: LeafOutline | 'maple', level: 0 | 2 | 3) => {
			const { positions, indices } = leafMesh(shape, level);
			const p = positions as Float32Array;
			const list = [...(indices as Uint16Array)];
			let sum = 0;
			for (let t = 0; t < list.length; t += 3) {
				const [a, b, c] = list.slice(t, t + 3).map((v) => [p[v * 3], p[v * 3 + 2]]) as [
					number[],
					number[],
					number[],
				];
				const side = (to: number[], k: number) => (to[k] as number) - (a[k] as number);
				sum += Math.abs(side(b, 1) * side(c, 0) - side(b, 0) * side(c, 1)) / 2;
			}
			return sum;
		};
		for (const shape of ['maple', birch] as const)
			for (const level of [2, 3] as const)
				expect(covers(shape, level) / covers(shape, 0)).toBeCloseTo(1, 1);
	});
});

describe('the ribs of a leaf', () => {
	it('run from the stem to the lobes of the outline', () => {
		const { joint, lobes } = leafRibs('maple');
		const uv = leafMesh('maple', 0).uvs as Float32Array;
		const places = Array.from({ length: uv.length / 2 }, (_, k) => [uv[2 * k], uv[2 * k + 1]]);
		for (const at of [0, 2]) {
			const end = [0.5 + (lobes[at] as number), lobes[at + 1] as number];
			const away = places.map(([u, v]) => Math.hypot(Number(u) - end[0]!, Number(v) - end[1]!));
			expect(Math.min(...away)).toBeLessThan(1e-6);
		}
		expect(joint).toBeGreaterThan(0.5);
		// A leaf of one blade has its middle rib alone.
		expect(leafRibs('oval').lobes).toEqual([0, 0, 0, 0]);
	});
});

const file = join(root, 'packages/particles/dist/leaves.wasm');
describe.skipIf(!existsSync(file))('the leaves’ module', () => {
	const module = existsSync(file) ? new WebAssembly.Module(readFileSync(file)) : undefined;
	const start = (first = 0) => {
		const block = leavesBlock(options, first);
		writeLeafAir(block, undefined);
		return run(block, () => module as WebAssembly.Module).output.block;
	};

	it('gives leaves that lie at the first step that the page asks for', () => {
		// The last one is past the whole numbers that a 32-bit float holds.
		for (const first of [0, 900, 2 ** 24 + 1]) {
			const block = start(first);
			expect((block[L.H_PAST] as number) * L.ROUND + (block[L.H_STEP] as number)).toBe(first);
			const leaves = block[L.H_LEAF_AT] as number;
			const states = Array.from({ length: 400 }, (_, k) => block[leaves + k * L.LEAF + 17]);
			expect(states.filter((state) => state === 1).length).toBeGreaterThan(250);
		}
	});

	it('gives the same leaves again', () => {
		// The missing ground is not a number, so the test compares the bits.
		const bits = () => new Uint32Array(start().buffer);
		expect(bits()).toEqual(bits());
	});

	it('shows the leaves whatever the frame rate, and lists each row at rest that changes', () => {
		const block = start();
		const show = (rates: readonly number[]) => {
			const leaves = new WebAssembly.Instance(module as WebAssembly.Module)
				.exports as unknown as LeavesExports;
			const at = leaves.leaves_block(block.length);
			new Float32Array(leaves.memory.buffer, at, block.length).set(block);
			const rows = leaves.leaves_rows();
			const drawTime = new Float64Array(leaves.memory.buffer, leaves.leaves_input(), 1);
			const draw = (time: number) => {
				drawTime[0] = time;
				return leaves.leaves_draw();
			};
			const first = draw(0);
			let frame = 0;
			for (let time = 0; time < 4; frame++) {
				time = Math.min(4, time + 1 / (rates[frame % rates.length] as number));
				leaves.leaves_run(Math.ceil(time * L.RATE - 1e-6));
				draw(time);
			}
			// One more frame shows the rows that took on a leaf in the last one.
			draw(4);
			const resting = new Float32Array(leaves.memory.buffer, rows, 464 * 3).slice(64 * 3);
			return { first, resting };
		};
		const steady = show([60]);
		expect(steady.first).toBeGreaterThan(250);
		expect(show([24, 144, 7]).resting).toEqual(steady.resting);
	});

	/** A sketch that makes at most `most` batches, with the things in use that it made. */
	const sketch = (most = Number.POSITIVE_INFINITY) => {
		const used = new Set<object>();
		const make = (extra: object = {}) => {
			const thing = {
				...extra,
				destroy() {
					if (!used.delete(thing)) throw new Error('a call used a thing after its destroy()');
				},
			};
			used.add(thing);
			return thing;
		};
		/** A mesh that takes its lower levels along when it goes, as the engine's meshes do. */
		const mesh = () => {
			let lower: readonly { mesh: object }[] = [];
			const own = make({
				setLevels(levels: typeof lower) {
					lower = levels;
				},
			});
			const { destroy } = own;
			own.destroy = () => {
				destroy();
				if (lower.every(({ mesh }) => used.has(mesh)))
					for (const { mesh } of lower) used.delete(mesh);
			};
			return own;
		};
		const batches: {
			positions: Float32Array;
			scales: Float32Array;
			range: number;
			active: number;
		}[] = [];
		const handlers = new Set<() => void>();
		const quality = {
			preset: 'high',
			settings: {},
			onChange(handler: () => void) {
				handlers.add(handler);
				return () => handlers.delete(handler);
			},
		};
		const ctx = {
			time: { now: 0 },
			quality,
			engine: { capabilities: { tier: 'webgpu' } },
			page: { post() {}, on() {} },
			geometry: { fromArrays: mesh },
			materials: {
				unlit: () => make(),
				standard: () => make(),
				shader: () => make({ setUniform() {} }),
			},
			scene: {
				createInstances(_mesh: object, rows: number, { colors }: { colors?: boolean }) {
					if (batches.length >= most) throw new Error('no room for a batch');
					const batch = {
						range: 0,
						active: rows,
						positions: new Float32Array(rows * 3),
						rotations: new Float32Array(rows * 4),
						scales: new Float32Array(rows * 3),
						colors: colors ? new Float32Array(rows * 4) : undefined,
						setActiveCount(count: number) {
							batch.active = count;
						},
						setDrawRange(_near: number, far: number) {
							batch.range = far;
						},
						markDirty() {},
					};
					batches.push(batch);
					return Object.assign(batch, make());
				},
			},
		} as unknown as SketchContext;
		return { ctx, used, batches, handlers, quality };
	};
	const show = (
		ctx: SketchContext,
		own: { destroy(): void }[] = [],
		using: LeavesOptions = options,
	) => {
		const block = leavesBlock(using, 0);
		writeLeafAir(block, using.wind);
		const { output } = run(block, () => module as WebAssembly.Module);
		const leaves = new WebAssembly.Instance(module as WebAssembly.Module)
			.exports as unknown as LeavesExports;
		return showLeaves(ctx, using, output.block, leaves, own);
	};

	it('draws the laid leaves near the camera alone, and those far away with no row', () => {
		const { ctx, batches } = sketch();
		const eye = [0, 3, 0];
		const leaves = show(ctx, [], { ground: { height: () => 0 }, laid: walls, camera: camera(eye) });
		const [rest] = batches;
		const shown = () => {
			const xs = [];
			for (let row = 0; row < (rest?.active ?? 0); row++)
				if (rest?.scales[row * 3]) xs.push(rest.positions[row * 3] as number);
			return xs;
		};
		expect([leaves.count, shown().length, Math.max(...shown())]).toEqual([
			60,
			40,
			Math.fround(3.9),
		]);
		eye[0] = 150;
		leaves.update();
		expect(rest?.active).toBe(0);
		eye[0] = 300;
		leaves.update();
		expect(shown()).toEqual(new Array(20).fill(300));
		leaves.destroy();
	});

	it('shows every laid leaf right after a cut, and reads little of the ground in a frame', () => {
		const { ctx, batches } = sketch();
		let asked = 0;
		const height = () => {
			asked++;
			return 0;
		};
		const eye = [100, 2, 100];
		const laid = spread(16_384, 1_000);
		const leaves = show(ctx, [], { ground: { height }, laid, camera: camera(eye), wind });
		const [rest] = batches;
		const shown = () => {
			const places = [];
			for (let row = 0; row < (rest?.active ?? 0); row++)
				if (rest?.scales[row * 3]) places.push(rest.positions.slice(row * 3, row * 3 + 3).join());
			return places.sort();
		};
		const reach = batches[0]?.range as number;
		const near = ([x, , z]: readonly number[], [a, , b]: readonly number[]) =>
			Math.hypot((x as number) - (a as number), 2, (z as number) - (b as number)) < reach;
		const here = shown();
		// The setup fills the maps of the pool, and then one frame more.
		expect(asked).toBeGreaterThan(20_000);
		asked = 0;
		let filled = 0;
		for (const at of [900, 500, 200]) {
			eye[0] = at;
			leaves.update();
			const wanted = laid.filter((leaf) => near(leaf.at, eye)).length;
			expect(shown().length).toBeGreaterThanOrEqual(wanted);
			expect(asked - filled).toBeLessThan(700);
			filled = asked;
		}
		for (let frame = 0; frame < 400; frame++) leaves.update();
		// Every map is filled now, so a camera that stays costs no look at the ground.
		asked = 0;
		leaves.update();
		expect(asked).toBe(0);
		// Far away, every place from the first view goes out of use, so each one is laid afresh.
		for (const at of [900, 100]) {
			eye[0] = at;
			leaves.update();
		}
		expect(shown()).toEqual(here);
		leaves.destroy();
	});

	it('fills the ground maps about the camera in the setup, before any frame has run', () => {
		const { ctx } = sketch();
		const eye = [400, 2, 400];
		let asked = 0;
		let far = 0;
		const height = (x: number, z: number) => {
			asked++;
			if (Math.hypot(x - 400, z - 400) > 60) far++;
			return 0;
		};
		const laid = spread(16_384, 1_000);
		const leaves = show(ctx, [], { ground: { height }, laid, camera: camera(eye), wind });
		expect([asked > 20_000, far]).toEqual([true, 0]);
		// So no frame has a map left to fill.
		asked = 0;
		leaves.update();
		expect(asked).toBe(0);
		leaves.destroy();
	});

	it('shows the leaves about a camera on a boat, from the late update of the same frame', () => {
		const { ctx, batches } = sketch();
		const { camera: carried, sail, frame } = cameraOnBoat();
		const laid = [300, 301].map((x): LaidLeaf => ({ at: [x, 0, 0] }));
		const leaves = show(ctx, [], { ground: { height: () => 0 }, laid, camera: carried });
		expect(batches[0]?.active).toBe(0);
		frame({ onUpdate: () => sail(300, 0, 0), onLateUpdate: () => leaves.update() });
		expect(batches[0]?.active).toBeGreaterThan(0);
		leaves.destroy();
	});

	it('keeps two sets of leaves in one sketch, and lets either go first', () => {
		const { ctx, used } = sketch();
		const [one, two] = [show(ctx), show(ctx)];
		one.destroy();
		two.update();
		const three = show(ctx);
		two.destroy();
		three.update();
		three.destroy();
		expect(used.size).toBe(0);
		// Another sketch of the thread registers the leaves' distances again.
		show(sketch().ctx).destroy();
	});

	it('keeps every place without a leaf out of reach of the views, from the first frame', () => {
		const { ctx, batches } = sketch();
		show(ctx).destroy();
		expect(batches.length).toBe(4);
		for (const { positions, scales } of batches) {
			const empty = [...positions.keys()].filter((k) => k % 3 === 1 && scales[k - 1] === 0);
			const far = empty.filter((k) => (positions[k] as number) < -10_000);
			// A leaf that settles has its place at rest ready, at size zero.
			expect([far.length > 0, empty.length - far.length < 20]).toEqual([true, true]);
		}
	});

	it('seats every laid leaf on the ground by its lowest corner', () => {
		const laid = Array.from(
			{ length: 200 },
			(_, k) => ({ at: [k * 0.2, 0, 0], size: 0.08 }) as const,
		);
		const { ctx, batches } = sketch();
		const still = camera([0, 0, 0]);
		show(ctx, [], { ground: { height: () => 0 }, laid, camera: still }).destroy();
		const blade = leafMesh('maple', 0).positions as Float32Array;
		const [rest] = batches as unknown as {
			positions: Float32Array;
			rotations: Float32Array;
			scales: Float32Array;
			active: number;
		}[];
		expect(rest?.active).toBeGreaterThan(100);
		for (let row = 0; row < (rest?.active ?? 0); row++) {
			const [x, y, z, w] = [0, 1, 2, 3].map((c) => rest?.rotations[row * 4 + c]) as [
				number,
				number,
				number,
				number,
			];
			const heights: number[] = [];
			for (let v = 0; v < blade.length; v += 3) {
				const [a, b, c] = [0, 1, 2].map(
					(k) => (blade[v + k] as number) * (rest?.scales[row * 3 + k] as number),
				) as [number, number, number];
				heights.push(
					(rest?.positions[row * 3 + 1] as number) +
						2 * (x * y + w * z) * a +
						(1 - 2 * (x * x + z * z)) * b +
						2 * (y * z - w * x) * c,
				);
			}
			expect(Math.min(...heights)).toBeCloseTo(0.002, 4);
		}
	});

	it('follows the preset after a scene swap that left the old leaves in place', () => {
		const { ctx, batches, handlers, quality } = sketch();
		show(ctx);
		// A swap drops the handlers of the old scene, and the context stays.
		handlers.clear();
		const leaves = show(ctx);
		const far = batches[4]?.range as number;
		quality.preset = 'low';
		for (const handler of handlers) handler();
		leaves.update();
		expect(batches[4]?.range).toBeLessThan(far);
		leaves.destroy();
	});

	it('lists what it made when a batch fails, so that nothing stays in the scene', () => {
		const { ctx, used } = sketch(2);
		const own: { destroy(): void }[] = [];
		expect(() => show(ctx, own)).toThrow('no room for a batch');
		expect(own.length).toBe(used.size);
		for (const thing of own.reverse()) thing.destroy();
		expect(used.size).toBe(0);
	});
});
