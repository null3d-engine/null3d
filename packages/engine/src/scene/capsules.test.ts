import { beforeEach, describe, expect, test } from 'bun:test';
import { type EngineError, setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import * as C from '../generated/core';
import type { CoreGlue } from '../shared/core';
import { CoreMemory } from './memory';
import { Scene } from './scene';

beforeEach(() => setErrorFixes(ERROR_FIXES));

/** Where the stand-in core keeps its capsule records and its call values. */
const RECORDS = 4096;
const CALL_VALUES = 65_536 - C.CALL_VALUE_COUNT * 8;

/** A scene on a stand-in core that records its capsule calls and keeps the records in memory. */
function harness() {
	const memory = new WebAssembly.Memory({ initial: 1 });
	const calls: string[] = [];
	let capacity = 0;
	const glue = {
		callValues: () => CALL_VALUES,
		reserveCapsules: (count: number) => {
			capacity = count;
			calls.push(`reserve ${count}`);
			return 0;
		},
		capsuleRecords: () => RECORDS,
		setCapsules: (count: number) => {
			calls.push(`set ${count}`);
			return 0;
		},
		setCapsuleStrength: () => {
			calls.push('strength');
			return 0;
		},
		lastErrorCode: () => 0,
		lastErrorDetail: () => 0,
	};
	const core = new CoreMemory(glue as unknown as CoreGlue, memory);
	const scene = new Scene(core, { frame: 1 }, false);
	let needed = 0;
	scene.needCapsules = () => {
		needed++;
	};
	const values = () => new Float64Array(memory.buffer, CALL_VALUES, C.CALL_VALUE_COUNT);
	const records = () => new Float64Array(memory.buffer, RECORDS, capacity * C.CAPSULE_FLOATS);
	return { scene, memory, calls, values, records, needed: () => needed, capacity: () => capacity };
}

/** The error that `call` throws. */
function thrown(call: () => void): EngineError {
	try {
		call();
	} catch (error) {
		return error as EngineError;
	}
	throw new Error('the call threw nothing');
}

/** One capsule of seven numbers, with its bottom end at `y`. */
const capsule = (y: number) => Float64Array.of(0, y, 0, 0, y + 1.05, 0, 0.25);

describe('capsule shadows', () => {
	test('capsule records grow their capacity, copy the capsule numbers and preload the shader once', () => {
		const { scene, calls, records, needed } = harness();
		scene.setCapsuleShadows(capsule(0.25));
		expect(calls).toEqual(['reserve 16', 'set 1']);
		expect(Array.from(records().subarray(0, C.CAPSULE_FLOATS))).toEqual([
			0, 0.25, 0, 0, 1.3, 0, 0.25,
		]);
		expect(needed()).toBe(1);
		const many = new Float64Array(17 * C.CAPSULE_FLOATS);
		for (let k = 0; k < 17; k++) many.set(capsule(0.25 + k * 0.01), k * C.CAPSULE_FLOATS);
		scene.setCapsuleShadows(many);
		expect(calls).toEqual(['reserve 16', 'set 1', 'reserve 32', 'set 17']);
		expect(Array.from(records().subarray(16 * 7, 17 * 7))).toEqual([
			0,
			0.25 + 16 * 0.01,
			0,
			0,
			0.25 + 16 * 0.01 + 1.05,
			0,
			0.25,
		]);
		expect(needed()).toBe(2);
		scene.setCapsuleShadows(null);
		expect(calls.at(-1)).toBe('set 0');
		scene.setCapsuleShadows(Float64Array.of(), 0);
		expect(calls.at(-1)).toBe('set 0');
	});

	test('a strength raised after capsules were given preloads the shader', () => {
		const { scene, calls, values, needed } = harness();
		scene.setCapsuleShadowStrength(0);
		scene.setCapsuleShadows(capsule(0.25));
		expect(needed()).toBe(0);
		scene.setCapsuleShadowStrength(0.4);
		expect(needed()).toBe(1);
		expect(values()[0]).toBe(0.4);
		expect(calls.at(-1)).toBe('strength');
	});

	test('a strength raised before capsules were given preloads the shader when they arrive', () => {
		const { scene, needed } = harness();
		scene.setCapsuleShadowStrength(0.2);
		expect(needed()).toBe(0);
		scene.setCapsuleShadows(capsule(0.25));
		expect(needed()).toBe(1);
	});

	test('capsules without usable screen targets stay off and the strength still stores', () => {
		const { scene, calls, values } = harness();
		scene.screenTargets = false;
		scene.setCapsuleShadows(capsule(0.25));
		expect(calls).toEqual([]);
		scene.screenTargets = true;
		scene.setCapsuleShadows(capsule(0.25));
		expect(calls).toEqual(['reserve 16', 'set 1']);
		scene.setCapsuleShadowStrength(0.75);
		expect(values()[0]).toBe(0.75);
	});

	test('bad lengths, counts, radii and strengths throw their codes', () => {
		const { scene } = harness();
		expect(thrown(() => scene.setCapsuleShadows(Float64Array.of(0, 0, 0))).code).toBe('E1213');
		expect(thrown(() => scene.setCapsuleShadows(capsule(0), 2)).code).toBe('E1213');
		expect(thrown(() => scene.setCapsuleShadows(capsule(0), -1)).code).toBe('E1213');
		expect(thrown(() => scene.setCapsuleShadows(capsule(0), 0.5)).code).toBe('E1213');
		expect(thrown(() => scene.setCapsuleShadows(Float64Array.of(0, 0, 0, 0, 1, 0, 0))).code).toBe(
			'E1213',
		);
		expect(
			thrown(() => scene.setCapsuleShadows(Float64Array.of(0, 0, 0, 0, 1, 0, 0))).message,
		).toContain('radius');
		const infinite = capsule(0);
		infinite[1] = Number.POSITIVE_INFINITY;
		expect(thrown(() => scene.setCapsuleShadows(infinite)).code).toBe('E1203');
		const nan = capsule(0);
		nan[6] = Number.NaN;
		expect(thrown(() => scene.setCapsuleShadows(nan)).code).toBe('E1213');
		expect(thrown(() => scene.setCapsuleShadowStrength(Number.NaN)).code).toBe('E1203');
		expect(thrown(() => scene.setCapsuleShadowStrength(1.5)).code).toBe('E1213');
		expect(thrown(() => scene.setCapsuleShadowStrength(-0.1)).code).toBe('E1213');
	});
});
