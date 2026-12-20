import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	judgeLighting,
	lightingReportLines,
	parseLightingReportArgs,
	readAllowList,
	visitLighting,
} from './lighting-report.js';

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
});

const scratch = mkdtempSync(join(tmpdir(), 'null3d-lighting-report-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
	error.mockRestore();
});

/** A scene's lighting report with one fault of each code. */
const scene = () => ({
	environment: { on: true, intensity: 1 },
	reflectionProbes: 0,
	probeGrid: { on: false, intensity: 0, environmentWeight: 0 },
	materials: [{}, {}],
	meshes: [
		{ name: 'Wall', visible: true, paths: [] },
		{ name: 'Floor', visible: true, paths: ['lightMap'] },
		{ name: 'Lamp', visible: true, paths: ['directLights'] },
	],
	warnings: [
		{ code: 'W1446', message: 'the mesh "Wall" draws black: no light reaches it' },
		{ code: 'W1443', message: 'the mesh "Floor" lacks the light map coordinates' },
		{ code: 'W1447', message: 'the light "Lamp" stands within 1 world unit of a large surface' },
		{ code: 'W1401', message: 'a warning from another check' },
	],
});

describe('lighting-report', () => {
	it('judges W1443, W1446 and W1447, and fails them under error', () => {
		const report = judgeLighting(scene(), { check: 'error', allow: { meshes: new Set() } });
		expect(report.warnings).toHaveLength(3);
		expect(report.faults.map((fault) => fault.code)).toEqual(['W1446', 'W1443', 'W1447']);
		expect(report.pass).toBe(false);
		expect(report.meshes.black).toBe(1);
	});

	it('lets the allowlist suppress only an intentionally unlit surface', () => {
		const report = judgeLighting(scene(), {
			check: 'error',
			allow: { meshes: new Set(['Wall', 'Floor']) },
		});
		// W1446 for Wall is a surface that is intentionally unlit; W1443 for Floor is not.
		expect(report.suppressed.map((warning) => warning.code)).toEqual(['W1446']);
		expect(report.faults.map((fault) => fault.code)).toEqual(['W1443', 'W1447']);
		expect(report.pass).toBe(false);
	});

	it('passes under warn and off; warn prints the faults and off judges nothing', () => {
		const warn = judgeLighting(scene(), { check: 'warn', allow: { meshes: new Set() } });
		expect(warn.pass).toBe(true);
		const warnLines = lightingReportLines(warn).join('\n');
		expect(warnLines).toContain('fault W1446');
		expect(warnLines).toContain('fault W1443');
		expect(warnLines).toContain('fault W1447');
		const off = judgeLighting(scene(), { check: 'off', allow: { meshes: new Set() } });
		expect(off.pass).toBe(true);
		const offLines = lightingReportLines(off).join('\n');
		expect(offLines).not.toContain('fault W1446');
		expect(offLines).not.toContain('fault W1443');
		expect(offLines).not.toContain('fault W1447');
		expect(offLines).toContain('check: off, so no fault fails the run');
	});

	it('reads an allowlist of mesh names, in a list or under meshes', () => {
		const file = join(scratch, 'allow.json');
		writeFileSync(file, JSON.stringify({ meshes: ['Wall', 'Lamp'] }));
		expect([...readAllowList(file).meshes]).toEqual(['Wall', 'Lamp']);
		writeFileSync(file, JSON.stringify(['Wall']));
		expect([...readAllowList(file).meshes]).toEqual(['Wall']);
		writeFileSync(file, JSON.stringify({ meshes: [1, 2] }));
		expect(() => readAllowList(file)).toThrow('holds no list of mesh names');
	});

	it('refuses a check mode that the engine does not take', () => {
		expect(() => parseLightingReportArgs(['--check', 'strict'])).toThrow(
			'--check takes warn, error or off',
		);
		expect(parseLightingReportArgs([]).check).toBe('error');
		expect(parseLightingReportArgs(['--check', 'warn']).check).toBe('warn');
	});
});

describe('the allowlist by name', () => {
	/** A scene with one black mesh whose message also names its material. */
	const blackScene = (name: string) => ({
		environment: { on: false, intensity: 0 },
		reflectionProbes: 0,
		probeGrid: { on: false, intensity: 0, environmentWeight: 0 },
		materials: [{}],
		meshes: [{ name, visible: true, paths: [] }],
		warnings: [
			{
				code: 'W1446',
				message: `the mesh ${name} (slot 1) with the material "Brass" draws black: no light reaches it`,
			},
		],
	});

	it('never suppresses a black mesh by a material name', () => {
		const report = judgeLighting(blackScene('Wall'), {
			check: 'error',
			allow: { meshes: new Set(['Brass']) },
		});
		expect(report.suppressed).toHaveLength(0);
		expect(report.faults).toHaveLength(1);
		expect(report.pass).toBe(false);
	});

	it('suppresses a black mesh by its mesh name', () => {
		const report = judgeLighting(blackScene('Wall'), {
			check: 'error',
			allow: { meshes: new Set(['Wall']) },
		});
		expect(report.suppressed.map((warning) => warning.code)).toEqual(['W1446']);
		expect(report.pass).toBe(true);
	});

	it('suppresses an instance batch part by its part name', () => {
		const part = 'part 1 of an instance batch of 10 rows';
		const scene = {
			meshes: [{ name: part, visible: true, paths: [] }],
			warnings: [{ code: 'W1446', message: `${part} with the material "Brass" draws black` }],
		};
		expect(
			judgeLighting(scene, { check: 'error', allow: { meshes: new Set([part]) } }).suppressed,
		).toHaveLength(1);
		expect(
			judgeLighting(scene, { check: 'error', allow: { meshes: new Set(['Brass']) } }).suppressed,
		).toHaveLength(0);
	});
});

describe('the browser visit', () => {
	/** A page whose first evaluate reports whether the inspector is present, and whose second runs. */
	function fakePage({ present }: { present: boolean }) {
		let calls = 0;
		return {
			goto: async () => {},
			on: () => {},
			evaluate: async (fn: () => unknown) => {
				calls++;
				return calls === 1 ? present : fn();
			},
		} as never;
	}

	afterEach(() => {
		delete (globalThis as { __null3dInspector?: unknown }).__null3dInspector;
	});

	it('reads the report once the inspector appears', async () => {
		(globalThis as { __null3dInspector?: unknown }).__null3dInspector = {
			engine: { settled: Promise.resolve() },
			inspect: async () => ({ warnings: [], meshes: [] }),
		};
		const result = await visitLighting(fakePage({ present: true }), [], 'http://localhost/', 1000);
		expect(result).toEqual({ ok: true, report: { warnings: [], meshes: [] } });
	});

	it('fails when the inspector never appears', async () => {
		const result = await visitLighting(fakePage({ present: false }), [], 'http://localhost/', 1);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toContain('did not start the engine');
	});

	it('reads the report when the settle promise rejects', async () => {
		const settled = Promise.reject(new Error('settle failed'));
		settled.catch(() => {});
		(globalThis as { __null3dInspector?: unknown }).__null3dInspector = {
			engine: { settled },
			inspect: async () => ({ warnings: [], meshes: [] }),
		};
		const result = await visitLighting(fakePage({ present: true }), [], 'http://localhost/', 1000);
		expect(result.ok).toBe(true);
	});
});
