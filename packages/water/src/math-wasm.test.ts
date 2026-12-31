import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
	createWaterMath,
	MAX_RIVER_SEGMENTS,
	RIVER_SEGMENT_FLOATS,
	useWaterMath,
	type WaterMath,
} from './math-wasm';
import { waterBody } from './shape';
import { createUnderwater } from './underwater';
import { waveHeight } from './water';

const WASM = fileURLToPath(new URL('../dist/water.wasm', import.meta.url));
const built = existsSync(WASM);
const inCI = Boolean(process.env.CI);
const missing = `the built water math module is missing at ${WASM}; run \`bun run build\` to run these tests`;

if (!built && !inCI) console.warn(`${missing}.`);

// CI's build job uploads the module with the page's other WebAssembly, so a missing file there is
// a broken upload rather than a checkout that has not built yet.
test.skipIf(!inCI)('CI hands the unit tests the water math module', () => {
	if (!built)
		throw new Error(`${missing}. CI's build job uploads it with the page's other WebAssembly.`);
});

function moduleOf(): WebAssembly.Module {
	const bytes = readFileSync(WASM);
	return new WebAssembly.Module(new Uint8Array(bytes));
}

function mathOf(): WaterMath {
	return createWaterMath(new WebAssembly.Instance(moduleOf(), {}));
}

const SHAPE = {
	kind: 'river' as const,
	middle: [
		[0, 0],
		[10, 0],
		[10, 10],
		[0, 16],
	] as [number, number][],
	halfWidth: [2, 3, 2.5, 1.5],
	depth: [1, 2, 3, 2],
	speed: 0.7,
};

function upload(math: WaterMath): { offset: number; count: number } {
	const { middle, halfWidth, depth } = SHAPE;
	const count = middle.length - 1;
	const halves = halfWidth as number[];
	const depths = depth as number[];
	const offset = math.reserveRiver(count);
	expect(offset).toBeGreaterThanOrEqual(0);
	const data = math.riverData;
	for (let i = 0; i < count; i++) {
		const [ax, az] = middle[i] as [number, number];
		const [bx, bz] = middle[i + 1] as [number, number];
		const length = Math.hypot(bx - ax, bz - az);
		const at = (offset + i) * RIVER_SEGMENT_FLOATS;
		data[at] = ax;
		data[at + 1] = az;
		data[at + 2] = (bx - ax) / length;
		data[at + 3] = (bz - az) / length;
		data[at + 4] = length;
		data[at + 5] = halves[i] as number;
		data[at + 6] = halves[i + 1] as number;
		data[at + 7] = depths[i] as number;
		data[at + 8] = depths[i + 1] as number;
	}
	return { offset, count };
}

describe.skipIf(!built)('the water WebAssembly', () => {
	test('gives the wave height that the TypeScript form gives', () => {
		const math = mathOf();
		const height = new Float64Array(1);
		let worst = 0;
		for (let k = 0; k < 160; k++) {
			const x = ((k * 37) % 41) - 20;
			const z = ((k * 23) % 33) - 16;
			const t = k * 0.173;
			const current: [number, number] = [k % 5 === 0 ? 0 : 0.4, k % 7 === 0 ? 0 : -0.3];
			const level = 0.5;
			const ripple = 0.35 + (k % 4) * 0.2;
			const amplitude = 0.1 + (k % 3) * 0.4;
			math.waveHeight([x, z, t], [level, ripple, amplitude], current, height);
			const got = height[0] as number;
			const want = waveHeight(x, z, t, level, current, ripple, amplitude);
			worst = Math.max(worst, Math.abs(got - want));
			expect(got).toBeCloseTo(want, 10);
		}
		expect(worst).toBeLessThan(1e-12);
		math.waveHeight([1, 2, 3], [5, 1, 0], [0.3, -0.2], height);
		expect(height[0]).toBe(5);
	});

	test('answers a river body as the TypeScript shape does', () => {
		const math = mathOf();
		const { offset, count } = upload(math);
		const body = waterBody(SHAPE);
		const currentWasm: [number, number] = [0, 0];
		const currentTs: [number, number] = [0, 0];
		for (let k = 0; k < 400; k++) {
			const x = ((k * 17) % 161) / 10 - 8;
			const z = ((k * 29) % 221) / 10 - 3;
			expect(math.riverContains(offset, count, [x, z])).toBe(body.contains(x, z));
			math.riverCurrent(offset, count, [x, z], 0.7, currentWasm);
			body.currentAt(x, z, currentTs);
			expect(currentWasm[0]).toBeCloseTo(currentTs[0], 12);
			expect(currentWasm[1]).toBeCloseTo(currentTs[1], 12);
			expect(math.riverDepth(offset, count, [x, z])).toBeCloseTo(body.depthAt(x, z), 12);
		}
		expect(MAX_RIVER_SEGMENTS).toBe(2048);
	});

	test('turns the underwater axes, tint and caustics as the TypeScript view does', () => {
		const math = mathOf();
		const quat = [0.13, 0.27, -0.19, 0.934];
		const air = [0.4, 0.5, 0.6];
		const light = [0.2, 0.3, 0.4];
		const color = [0.22, 0.42, 0.4];
		const out = new Float64Array(15);
		math.underwaterFrame(quat, air, light, color, out);
		const axes: [number, number, number][] = [];
		for (const [vx, vy, vz] of [
			[1, 0, 0],
			[0, 1, 0],
			[0, 0, 1],
		] as const) {
			const [qx, qy, qz, qw] = quat as [number, number, number, number];
			const tx = 2 * (qy * vz - qz * vy);
			const ty = 2 * (qz * vx - qx * vz);
			const tz = 2 * (qx * vy - qy * vx);
			axes.push([
				vx + qw * tx + qy * tz - qz * ty,
				vy + qw * ty + qz * tx - qx * tz,
				vz + qw * tz + qx * ty - qy * tx,
			]);
		}
		for (let a = 0; a < 3; a++)
			for (let c = 0; c < 3; c++)
				expect(out[a * 3 + c] as number).toBeCloseTo(axes[a]?.[c] as number, 12);
		for (let c = 0; c < 3; c++) {
			expect(out[9 + c] as number).toBeCloseTo((air[c] as number) * (color[c] as number), 12);
			expect(out[12 + c] as number).toBe(light[c] as number);
		}
	});
});

describe.skipIf(!built)('the add-on through the loaded water module', () => {
	test('uses the module for sampling, bodies and the underwater view', () => {
		const math = mathOf();
		const bodyBefore = waterBody(SHAPE);
		const wantHeight = waveHeight(0.4, -0.7, 2.2, 0.5, [0.2, 0.1], 0.35, 0.1);
		const viewEffects: { uniforms: Record<string, unknown> }[] = [];
		const set: Record<string, unknown> = {};
		const water = {
			level: 0.5,
			waveAmplitude: 0.1,
			sampleAt(place: ArrayLike<number>, out: Float64Array) {
				out[0] = waveHeight(
					place[0] as number,
					place[1] as number,
					place[2] as number,
					0.5,
					[0.2, 0.1],
					0.35,
					0.1,
				);
				out[1] = 0.2;
				out[2] = 0.1;
				out[6] = 1;
			},
		};
		useWaterMath(math);
		try {
			const body = waterBody(SHAPE);
			const outWasm: [number, number] = [0, 0];
			const outTs: [number, number] = [0, 0];
			for (const [x, z] of [
				[5, 0.5],
				[2, -1],
				[10, 4],
				[12, 2],
				[-4, 8],
				[3, 12],
			]) {
				expect(body.contains(x!, z!)).toBe(bodyBefore.contains(x!, z!));
				body.currentAt(x!, z!, outWasm);
				bodyBefore.currentAt(x!, z!, outTs);
				expect(outWasm[0]).toBeCloseTo(outTs[0], 12);
				expect(outWasm[1]).toBeCloseTo(outTs[1], 12);
				expect(body.depthAt(x!, z!)).toBeCloseTo(bodyBefore.depthAt(x!, z!), 12);
			}
			expect(waveHeight(0.4, -0.7, 2.2, 0.5, [0.2, 0.1], 0.35, 0.1)).toBeCloseTo(wantHeight, 12);
			const camera = {
				fov: 50,
				near: 0.1,
				lensShift: [0, 0],
				getParent: () => null,
				getPosition(out: number[]) {
					out[0] = 0;
					out[1] = 0.4;
					out[2] = 0;
				},
				getRotation(out: number[]) {
					out[0] = 0;
					out[1] = 0;
					out[2] = 0;
					out[3] = 1;
				},
			};
			const post = {
				addEffect: (options: { uniforms: Record<string, unknown> }) => {
					viewEffects.push(options);
					return options;
				},
				removeEffect() {},
				setEffectUniform(_effect: unknown, name: string, value: unknown) {
					set[name] = value;
				},
			};
			const view = createUnderwater(
				{ post, time: { now: 0, dt: 0, frame: 0, held: false, drawn: true } } as never,
				camera as never,
				water as never,
			);
			view.update([1, 1, 1], [1, 1, 1]);
			expect(viewEffects).toHaveLength(1);
			expect(viewEffects[0]?.uniforms.current).toEqual([0.2, 0.1]);
			expect(set).toEqual({});
			view.destroy();
		} finally {
			useWaterMath(undefined);
		}
	});
});
