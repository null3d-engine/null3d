import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
	analyticVelocity,
	createPushRing,
	defaultFieldState,
	type FieldState,
	type Push,
} from './analytic';
import { createWindMath, useWindMath, type WindMath } from './math-wasm';
import { createWind } from './wind';

const WASM = fileURLToPath(new URL('../dist/wind.wasm', import.meta.url));
const built = existsSync(WASM);
const inCI = Boolean(process.env.CI);
const missing = `the built wind math module is missing at ${WASM}; run \`bun run build\` to run these tests`;

if (!built && !inCI) console.warn(`${missing}.`);

// CI's build job uploads the module with the page's other WebAssembly, so a missing file there is
// a broken upload rather than a checkout that has not built yet.
test.skipIf(!inCI)('CI hands the unit tests the wind math module', () => {
	if (!built)
		throw new Error(`${missing}. CI's build job uploads it with the page's other WebAssembly.`);
});

function moduleOf(): WebAssembly.Module {
	const bytes = readFileSync(WASM);
	return new WebAssembly.Module(new Uint8Array(bytes));
}

function mathOf(): WindMath {
	return createWindMath(new WebAssembly.Instance(moduleOf(), {}));
}

function writeState(math: WindMath, state: FieldState, slots: readonly Push[]): void {
	const s = math.state;
	s[0] = state.speed;
	s[1] = state.heading;
	s[2] = state.ground;
	s[3] = state.seed;
	s[4] = state.gustStrength;
	s[5] = state.gustRadius;
	s[6] = state.gustWave;
	s[7] = state.gustSpeed;
	s[8] = state.swirl;
	s[9] = state.swirlScale;
	s[10] = state.swirlDrift;
	s[11] = state.pushRadius;
	s[12] = 0;
	s[13] = state.surgeStrength;
	s[14] = state.surgeEvery;
	s[15] = state.surgeHold;
	s[16] = state.surgeTurn;
	for (let k = 0; k < 4; k++) {
		const slot = slots[k];
		const at = 17 + k * 4;
		s[at] = slot?.x ?? 0;
		s[at + 1] = slot?.z ?? 0;
		s[at + 2] = slot?.strength ?? 0;
		s[at + 3] = slot?.born ?? 0;
	}
}

describe.skipIf(!built)('the synchronous wind WebAssembly', () => {
	test('gives the air that the TypeScript analytic field gives', () => {
		const math = mathOf();
		const state: FieldState = {
			...defaultFieldState(),
			speed: 5.2,
			heading: 0.7,
			gustStrength: 4.5,
			swirl: 2.1,
			surgeStrength: 7.5,
			surgeEvery: 11,
			seed: 3,
		};
		const ring = createPushRing();
		ring.add(2, -1, 2.5, 1.2, false);
		ring.add(-8, 3, -1.5, 0.4, false);
		ring.add(4, 4, 1.25, 2.1, true);
		writeState(math, state, ring.slots);
		let worst = 0;
		for (let i = 0; i < 80; i++) {
			const x = ((i * 37) % 61) - 30;
			const y = (i % 9) * 0.7;
			const z = ((i * 23) % 47) - 23;
			const t = i * 0.37;
			const got: [number, number, number] = [0, 0, 0];
			const want: [number, number, number] = [0, 0, 0];
			math.input.set([x, y, z, t]);
			math.sample(got);
			analyticVelocity(state, ring.slots, x, y, z, t, want);
			for (let c = 0; c < 3; c++) {
				worst = Math.max(worst, Math.abs((got[c] as number) - (want[c] as number)));
				expect(got[c] as number).toBeCloseTo(want[c] as number, 9);
			}
		}
		expect(worst).toBeLessThan(1e-8);
	});

	test('builds the same solver values and owed runs as the TypeScript writer', () => {
		const math = mathOf();
		const state: FieldState = {
			...defaultFieldState(),
			pressureStepsNever: undefined,
		} as unknown as FieldState;
		Object.assign(state, {
			speed: 4.3,
			heading: -0.4,
			ground: 0.55,
			seed: 1.5,
			gustStrength: 2.5,
			swirl: 1.1,
			surgeStrength: 3.2,
			surgeEvery: 9,
			surgeHold: 3,
			surgeTurn: 0.8,
		});
		const ring = createPushRing();
		ring.add(1, 2, 3, 4, false);
		ring.add(5, 6, 7, 8, true);
		writeState(math, state, ring.slots);
		const steps = [
			{ now: 0.033, solved: 0, step: 0.033, pressure: 16, drawn: 1, held: 0 },
			{ now: 0.066, solved: 0.033, step: 0.033, pressure: 16, drawn: 0, held: 0 },
			{ now: 20, solved: 0.033, step: 0.033, pressure: 16, drawn: 1, held: 1 },
			{ now: 1.1, solved: 1.0, step: 0.066, pressure: 8, drawn: 1, held: 0 },
		];
		for (const row of steps) {
			math.input.set([
				row.step,
				row.pressure,
				-2.5,
				7.25,
				64,
				state.pushRadius,
				row.now,
				row.solved,
			]);
			const got = math.update(row.drawn, row.held);
			const wantValues = new Array<number>(32).fill(0);
			wantValues[0] = row.step;
			wantValues[1] = state.speed;
			wantValues[2] = state.heading;
			wantValues[3] = row.pressure + state.ground / 100;
			wantValues[4] = state.gustStrength;
			wantValues[5] = state.gustRadius;
			wantValues[6] = state.gustWave;
			wantValues[7] = state.gustSpeed;
			wantValues[8] = state.swirl;
			wantValues[9] = state.swirlScale;
			wantValues[10] = state.swirlDrift;
			wantValues[11] = state.seed;
			for (let k = 0; k < 4; k++) {
				const slot = ring.slots[k] as Push;
				const at = 12 + k * 4;
				wantValues[at] = slot.x;
				wantValues[at + 1] = slot.z;
				wantValues[at + 2] = slot.strength;
				wantValues[at + 3] = slot.born;
			}
			wantValues[28] = -2.5 - 64 / 2;
			wantValues[29] = 7.25 - 64 / 2;
			wantValues[30] = 64;
			wantValues[31] = state.pushRadius;
			for (let k = 0; k < 32; k++) expect(math.values[k] as number).toBe(wantValues[k] as number);
			let wantSteps = 0;
			let nextSolved = row.solved;
			if (row.drawn !== 0) {
				const owed = Math.floor((row.now - row.solved) / row.step + 1e-6);
				if (owed > 0) {
					const most =
						row.held !== 0
							? Math.max(1, Math.floor(10 / row.step + 1e-6))
							: Math.floor(1 / 15 / row.step + 1e-6) + 1;
					const cycles = Math.min(owed, most);
					nextSolved = owed > most ? row.now : row.solved + cycles * row.step;
					wantSteps = cycles * (row.pressure + 2);
				}
			}
			expect(got).toBe(wantSteps);
			expect(math.solved[0]).toBe(nextSolved);
		}
	});
});

describe.skipIf(!built)('the add-on through the loaded wind module', () => {
	test('samples and updates through the module as the TypeScript field does', () => {
		const math = mathOf();
		let boat: object | null = null;
		const camera = {
			getParent: () => boat,
			getWorldPosition: (out: number[]) => Object.assign(out, [40, 3, -60]),
			getPosition(out: number[]): void {
				out[0] = 1.5;
				out[1] = 2;
				out[2] = -3.5;
			},
		};
		const steps: number[] = [];
		const options: { values?: number[] }[] = [];
		const pass = { enabled: true, live: true, name: 'wind-field', writes: 'wind', place: 1 };
		const ctx = {
			time: { now: 1, held: false, drawn: true },
			engine: { capabilities: { tier: 'webgpu', hdr: true }, held: false },
			quality: {
				preset: 'medium',
				settings: {},
				onChange: () => () => {},
				setBudget: (given: { name: string; ms: number }) => ({
					name: given.name,
					scale: 1,
					ms: given.ms,
					remove() {},
				}),
			},
			page: { post: () => {} },
			render: {
				addPass: (given: { values?: number[] }) => {
					options.push(given);
					return pass;
				},
				setPassUniforms: (_pass: unknown, values: number[]) => {
					options.push({ values: [...values] });
				},
				setPassSteps: (_pass: unknown, count: number) => {
					steps.push(count);
				},
				removePass: () => {},
			},
			textures: {
				fromPass: () => ({ destroy: () => {} }),
				fromData: () => ({ destroy: () => {} }),
			},
		};
		useWindMath(math);
		try {
			const wind = createWind(ctx as never, { camera: camera as never, grid: 8 });
			const out: [number, number, number] = [0, 0, 0];
			wind.sample(2, 1, -3, out);
			expect(
				Math.abs(out[0] as number) + Math.abs(out[1] as number) + Math.abs(out[2] as number),
			).toBeGreaterThan(0);
			(ctx.time as { now: number }).now = 1 + 0.033;
			wind.update();
			expect(steps.at(-1)).toBe(18);
			expect(wind.field.origin).toEqual([1.5 - 64, -3.5 - 64]);
			const solved = math.solved[0];
			wind.sample(2, 1, -3, out);
			expect(math.solved[0]).toBe(solved);
			// A boat that carries the camera takes the box with it.
			boat = {};
			wind.update();
			expect(wind.field.origin).toEqual([40 - 64, -60 - 64]);
			wind.destroy();
		} finally {
			useWindMath(undefined);
		}
	});
});
