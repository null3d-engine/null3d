// The settling leaves' page side: the block that it lays out for the module, the leaves' shapes, and
// the module's own answer to such a block.
import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leafMesh } from './leaf-mesh';
import { type LeavesOptions, leavesBlock, writeLeafAir } from './leaves';
import * as L from './leaves-layout';
import { type LeavesExports, run } from './leaves-task';

const root = join(import.meta.dir, '../../..');

const options: LeavesOptions = {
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
};

describe('the leaves’ block', () => {
	it('keeps each number where the module reads it', () => {
		const rust = readFileSync(join(root, 'crates/null3d-leaves-wasm/src/layout.rs'), 'utf8');
		const there = new Map(
			[...rust.matchAll(/pub const (\w+): usize = (\d+);/g)].map(([, name, at]) => [
				name,
				Number(at),
			]),
		);
		const here = Object.entries(L).filter(([name]) => name !== 'RATE' && !name.startsWith('ROW_'));
		expect(here.length).toBeGreaterThan(30);
		for (const [name, at] of here) expect([name, there.get(name)]).toEqual([name, at]);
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
		// The second crown's one color follows the three that the first one takes by default.
		expect([4, 5].map((k) => at(L.H_CROWN_AT, L.CROWN + k))).toEqual([3, 1]);
		expect(at(L.H_COLOR_AT, 3 * L.COLOR)).toBe(Math.fround(0.6));
		expect(block.length).toBe((block[L.H_ACTIVE_AT] as number) + 400);
	});
});

describe('the leaves’ shapes', () => {
	for (const shape of ['maple', 'oval'] as const)
		it(`gives the ${shape} leaf one unit of length, few triangles, and faces that look up`, () => {
			for (const level of [0, 1, 2] as const) {
				const { positions, indices } = leafMesh(shape, level);
				const p = positions as Float32Array;
				const list = indices as Uint16Array;
				expect(list.length / 3).toBeLessThanOrEqual([17, 5, 2][level] as number);
				const blade = [...list].filter((_, k) => level > 0 || k < list.length - 3);
				const along = blade.map((v) => p[v * 3 + 2] as number);
				expect(Math.max(...along) - Math.min(...along)).toBeCloseTo(1, 5);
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
				// The blade curls up, so its edge stands clear of the ground that its middle lies on.
				for (let v = 1; v < p.length / 3; v++)
					expect(p[v * 3 + 1] as number).toBeGreaterThan(-0.02);
			}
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
		for (const first of [0, 900]) {
			const block = start(first);
			expect(block[L.H_STEP]).toBe(first);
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
			const first = leaves.leaves_draw(0);
			let frame = 0;
			for (let time = 0; time < 4; frame++) {
				time = Math.min(4, time + 1 / (rates[frame % rates.length] as number));
				leaves.leaves_run(Math.ceil(time * L.RATE - 1e-6));
				leaves.leaves_draw(time);
			}
			// One more frame shows the rows that took on a leaf in the last one.
			leaves.leaves_draw(4);
			const resting = new Float32Array(leaves.memory.buffer, rows, 464 * 3).slice(64 * 3);
			return { first, resting };
		};
		const steady = show([60]);
		expect(steady.first).toBeGreaterThan(250);
		expect(show([24, 144, 7]).resting).toEqual(steady.resting);
	});
});
