import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mat4 } from '@null3d/engine';
import { createParticleMath, type ParticleMath, useParticleMath } from './math-wasm';
import { ParticleSystem } from './system';

const WASM = fileURLToPath(new URL('../dist/particles.wasm', import.meta.url));
const built = existsSync(WASM);
const inCI = Boolean(process.env.CI);
const missing = `the built particles math module is missing at ${WASM}; run \`bun run build\` to run these tests`;

if (!built && !inCI) console.warn(`${missing}.`);

// CI's build job uploads the module with the page's other WebAssembly, so a missing file there is
// a broken upload rather than a checkout that has not built yet.
test.skipIf(!inCI)('CI hands the unit tests the particles math module', () => {
	if (!built)
		throw new Error(`${missing}. CI's build job uploads it with the page's other WebAssembly.`);
});

function moduleOf(): WebAssembly.Module {
	const bytes = readFileSync(WASM);
	return new WebAssembly.Module(new Uint8Array(bytes));
}

function mathOf(): ParticleMath {
	return createParticleMath(new WebAssembly.Instance(moduleOf(), {}));
}

describe.skipIf(!built)('the particles WebAssembly', () => {
	test('gives the frame numbers and new time that the TypeScript system gives', () => {
		const math = mathOf();
		const cases = [
			{
				time: 0,
				dt: 0.5,
				rate: 12,
				emitting: 1,
				prewarm: 0,
				emitted: 0,
				longest: 1,
				want: [0, 0.5, 12, 1, 0],
			},
			{
				time: 0,
				dt: 0.25,
				rate: 4,
				emitting: 1,
				prewarm: 1,
				emitted: 0,
				longest: 2,
				want: [2, 2.25, 4, 1, 1],
			},
			{
				time: 0,
				dt: 0.25,
				rate: 4,
				emitting: 1,
				prewarm: 1,
				emitted: 1,
				longest: 2,
				want: [0, 0.25, 4, 1, 0],
			},
			{
				time: 2.25,
				dt: -1,
				rate: 4,
				emitting: 0,
				prewarm: 1,
				emitted: -1,
				longest: 1,
				want: [2.25, 2.25, 4, 0, 0],
			},
			{
				time: 0,
				dt: Number.NaN,
				rate: 1,
				emitting: 1,
				prewarm: 0,
				emitted: -1,
				longest: 1,
				want: [0, Number.NaN, 1, 1, 0],
			},
		];
		for (const row of cases) {
			math.input.set([row.time, row.dt, row.rate, row.emitted, row.longest]);
			math.frame(row.emitting, row.prewarm);
			const next = math.frames[1] as number;
			if (Number.isNaN(row.want[1])) expect(next).toBeNaN();
			else expect(next).toBe(row.want[1] as number);
			for (let k = 0; k < 5; k++) {
				const got = math.frames[k] as number;
				if (Number.isNaN(row.want[k])) expect(got).toBeNaN();
				else expect(got).toBe(row.want[k] as number);
			}
		}
	});

	test('inverts a matrix as the engine matrix inverse does', () => {
		const math = mathOf();
		const matrices = [
			[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 3, -4, 1],
			[0.5, 0.2, -0.1, 0, -0.3, 0.9, 0.05, 0, 0.15, -0.2, 0.7, 0, 4, -5, 6, 1],
			[2, 0, 0, 0, 0, -3, 0, 0, 0, 0, 4, 0, 1, 2, 3, 1],
			[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1, 2, 3, 1],
		];
		for (const values of matrices) {
			const source = new Float64Array(values);
			const want = new Float64Array(16);
			mat4.invert(want as never, source as never);
			const got = new Float64Array(16);
			math.invert(source, got);
			expect([...got]).toEqual([...want]);
		}
	});
});

describe.skipIf(!built)('the add-on through the loaded particles module', () => {
	test('updates a system and inverts its matrices through the module', () => {
		const math = mathOf();
		const frames: number[][] = [];
		const follows: Float64Array[] = [];
		const object = {
			getWorldMatrix: (out: ArrayLike<number>) => {
				const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 0, 0, 1];
				for (let k = 0; k < 16; k++) (out as number[])[k] = m[k] as number;
			},
		};
		const buffer = {
			object,
			emitted: 0,
			configureEmitter() {},
			emitFrame(numbers: Float64Array) {
				frames.push([...numbers]);
			},
			emitBurst() {},
			set() {},
			setWind() {},
			setEmitterFollow(last: Float64Array, now: Float64Array, toLocal: Float64Array) {
				follows.push(new Float64Array([...last, ...now, ...toLocal]));
			},
			setEmitterEvents() {},
			destroy() {},
		};
		useParticleMath(math);
		try {
			const clock = { now: 0, dt: 0.1, frame: 0 };
			const system = new ParticleSystem(
				buffer as never,
				{
					rate: 12,
					prewarm: true,
					lifetime: [1, 2],
					follow: object as never,
				},
				clock as never,
				[],
			);
			system.update(0.25);
			expect(frames[0]).toEqual([2, 2.25, 12, 1, 1]);
			expect(system.time).toBe(2.25);
			expect(follows[0]?.slice(32, 48).join(',')).toBe('1,0,0,0,0,1,0,0,0,0,1,0,-2,0,0,1');
			system.update(0.25);
			expect(frames[1]).toEqual([2.25, 2.5, 12, 1, 0]);
			system.destroy();
		} finally {
			useParticleMath(undefined);
		}
	});
});
