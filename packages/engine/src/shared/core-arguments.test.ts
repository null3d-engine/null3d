// The engine core's calls take whole numbers as arguments, never fractions, except the calls that
// make content. Wherever the browser does not inline a call into the core, it makes an object of
// each fraction that the call takes as an argument. A setter that a sketch calls in every frame
// would then allocate in every frame, so setters take their numbers through the core's call
// values instead, as `CoreMemory.callValues` says.
//
// The add-ons' own modules keep the same rule, for their answers too: a fraction goes through a list
// that the module holds.
import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The source folder of the crate that exports the core's calls. */
const SOURCES = join(import.meta.dir, '../../../../crates/null3d-wasm/src');

/**
 * Calls that may take fractions: each makes content, which allocates anyway, so no sketch calls
 * one in every frame.
 */
const MAKERS = new Set([
	'createLineBatch',
	'createShapeMesh',
	'createMaterial',
	'addPass',
	'addFullscreenPass',
	'addComputePass',
	'createClip',
	'createClipLater',
	'setReflectionProbe',
	'setMaterialDisplacement',
	// A sky layer is installed with its pipeline, built from the page's template, so the call
	// allocates whether or not it takes fractions. It takes the sun's share and the layer's
	// opacity, which are shares by nature.
	'setSkyLayer',
	// A height map is installed with an array of its heights, so the call allocates whatever its
	// numbers are. A scene sets it once, not in each frame.
	'setHeightMap',
	// The engine starts once, before the first frame, and takes the canvas's brightest linear
	// value. No frame calls it, so the fraction allocates nothing that matters.
	'initEngine',
]);

/** Each call that the core exports, by its JavaScript name, with its Rust parameters. */
function coreCalls(): { name: string; parameters: string }[] {
	const exported =
		/#\[wasm_bindgen(?:\(js_name = (\w+)\))?\]\s*(?:#\[[^\]]*\]\s*)*pub fn (\w+)\s*\(([^)]*)\)/g;
	const calls: { name: string; parameters: string }[] = [];
	for (const file of readdirSync(SOURCES).filter((name) => name.endsWith('.rs'))) {
		const source = readFileSync(join(SOURCES, file), 'utf8');
		for (const [, jsName, rustName, parameters] of source.matchAll(exported))
			calls.push({ name: jsName ?? (rustName as string), parameters: parameters as string });
	}
	return calls;
}

/** True when a call takes a 32-bit or 64-bit float as an argument. */
const takesFraction = (parameters: string) => /:\s*f(?:32|64)\b/.test(parameters);

/** The folder of every crate. */
const CRATES = join(import.meta.dir, '../../../../crates');

/** An add-on module's calls that may take fractions: the mixer's setup, and the start of a sound. */
const ADDON_MAKERS = ['sound_add', 'sound_setup'];

/** Each call that an add-on's module exports, with whether a fraction crosses it either way. */
function addonCalls(): { name: string; fraction: boolean }[] {
	const exported =
		/#\[unsafe\(no_mangle\)\]\s*(?:#\[[^\]]*\]\s*)*pub (?:unsafe )?extern "C" fn (\w+)\s*\(([^)]*)\)([^{]*)/g;
	return readdirSync(CRATES)
		.map((crate) => join(CRATES, crate, 'src/lib.rs'))
		.filter((file) => existsSync(file))
		.flatMap((file) => [...readFileSync(file, 'utf8').matchAll(exported)])
		.map(([, name, parameters, answer]) => ({
			name: name as string,
			fraction: takesFraction(parameters as string) || /->\s*f(?:32|64)\b/.test(answer as string),
		}));
}

describe("the calls of the add-ons' modules", () => {
	const calls = addonCalls();

	test('are found in the crates', () => {
		const names = calls.map((call) => call.name);
		for (const name of ['wave_height', 'wind_update', 'particle_frame', 'leaves_draw', 'cloth_run'])
			expect(names).toContain(name);
	});

	test('pass no fraction in a frame', () => {
		const passing = calls.filter((call) => call.fraction).map((call) => call.name);
		expect(passing.sort()).toEqual(ADDON_MAKERS);
	});
});

describe("the engine core's calls", () => {
	const calls = coreCalls();

	test('are found in the crate', () => {
		expect(calls.length).toBeGreaterThan(100);
		expect(calls.map((call) => call.name)).toContain('setLightValue');
	});

	test('take no fraction as an argument, except the calls that make content', () => {
		const taking = calls.filter((call) => takesFraction(call.parameters)).map((call) => call.name);
		expect(taking.filter((name) => !MAKERS.has(name))).toEqual([]);
	});

	test('list as makers only calls that exist and take a fraction', () => {
		const taking = new Set(
			calls.filter((call) => takesFraction(call.parameters)).map((call) => call.name),
		);
		expect([...MAKERS].filter((name) => !taking.has(name))).toEqual([]);
	});
});
