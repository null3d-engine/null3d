import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type LightMapSpec, writeLightMap } from '../../../../tests/lib/light-map-files.ts';
import { srgbLinearTable } from '../../../engine/baked-light/payload.js';
import { run as assets } from '../assets.js';
import type { LightmapDiffReport } from './lightmap-diff.js';

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
});

const scratch = mkdtempSync(join(tmpdir(), 'null3d-lightmap-diff-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
	error.mockRestore();
});

const writeMap = (name: string, spec: LightMapSpec) => writeLightMap(scratch, name, spec);

/** Runs the command with a JSON report, and returns its exit code, its print and its report. */
async function diff(...args: string[]) {
	const path = join(scratch, `diff-${Math.random().toString(36).slice(2)}.json`);
	const code = await assets(['lightmap-diff', ...args, '--report', path]);
	const out = log.mock.calls.map((call) => String(call[0])).join('\n');
	let json: LightmapDiffReport | undefined;
	try {
		json = JSON.parse(readFileSync(path, 'utf8'));
	} catch {
		json = undefined;
	}
	return { code, out, report: json as LightmapDiffReport };
}

const LIT = [200, 150, 100];

/** A 4 x 4 page whose last column is gutter, and whose other texels give `light`. */
const page = (light: (x: number, y: number) => number[]) => (x: number, y: number) =>
	x === 3 ? null : light(x, y);

describe('assets lightmap-diff', () => {
	it('prints each map, and the radiance texels that changed, darker and lighter, over the texels that either file lights', async () => {
		const old = writeMap('old', { width: 4, height: 4, lit: page(() => LIT) });
		// Two texels one byte darker and one 50 bytes lighter. The new map lights one texel of the
		// old map's gutter, which compares: the old map's padding gives it the edge's light, so it
		// did not change. The rest of the gutter stays gutter, and does not compare.
		const next = writeMap('next', {
			width: 4,
			height: 4,
			lit: (x, y) =>
				x === 3
					? y === 0
						? LIT
						: null
					: y === 0 && x < 2
						? [199, 150, 100]
						: x === 2 && y === 3
							? [250, 150, 100]
							: LIT,
		});
		const { code, out, report } = await diff(old, next);
		expect(code).toBe(0);
		expect(report.pass).toBe(true);
		expect(report.thresholdSteps).toBe(0.5);
		expect(report.old).toMatchObject({
			radianceBytes: 48,
			directionBytes: null,
			zeroShare: 0.25,
			nearBlackShare: 0.25,
			directionLength: null,
		});
		expect(report.new.zeroShare).toBe(3 / 16);
		expect(report.radiance).toMatchObject({
			texels: 16,
			resampled: false,
			compared: 13,
			changed: 3,
			darker: 2,
			lighter: 1,
		});
		const table = srgbLinearTable();
		const linear = (byte: number) => table[byte] as number;
		const darker = (linear(199) - linear(200)) / 3;
		const lighter = (linear(250) - linear(200)) / 3;
		expect(report.radiance?.meanChange).toBeCloseTo((2 * darker + lighter) / 3, 12);
		expect(report.radiance?.comparedMeanChange).toBeCloseTo((2 * darker + lighter) / 13, 12);
		expect(report.direction).toBeNull();
		expect(out).toContain(
			'rgb8 4 x 4 of 48 bytes, scale 1, no direction\n  25% of 16 radiance texels exactly zero, 25% near-black',
		);
		expect(out).toContain(
			'radiance, a change past 0.5 steps of the sRGB curve: 23.1% of 13 compared texels changed (3), 2 darker and 1 lighter',
		);
		expect(out).toContain('mean change in linear light: +');
		// One byte is one step: past a step and a half, only the lighter texel changed.
		const coarse = await diff(old, next, '--threshold', '1.5');
		expect(coarse.report.radiance).toMatchObject({ changed: 1, darker: 0, lighter: 1 });
	});

	it('names a darker page from a scale change alone, and compares two encodings in linear light', async () => {
		const old = writeMap('bright', { width: 4, height: 4, lit: page(() => LIT) });
		const dim = writeMap('dim', {
			width: 4,
			height: 4,
			lit: page(() => LIT),
			metadata: { scale: 0.5 },
		});
		const { code, out, report } = await diff(old, dim);
		expect(code).toBe(0);
		expect(report.radiance).toMatchObject({ compared: 12, changed: 12, darker: 12, lighter: 0 });
		expect(report.radiance?.meanChange).toBeLessThan(0);
		expect(report.radiance?.comparedMeanChange).toBe(report.radiance?.meanChange as number);
		expect(out).toContain('scale 0.5');
		expect(out).toMatch(/mean change in linear light: -0\.\d+ over the changed texels/);
		// The same light written as half floats moves no channel by half a step.
		const table = srgbLinearTable();
		const halves = writeMap('halves', {
			width: 4,
			height: 4,
			encoding: 'rgba16float',
			lit: page(() => LIT.map((byte) => table[byte] as number)),
		});
		const encoded = await diff(old, halves);
		expect(encoded.report.radiance).toMatchObject({ compared: 12, changed: 0 });
		expect(encoded.report.new.radianceBytes).toBe(128);
		expect(encoded.out).toContain('rgba16float 4 x 4 of 128 bytes');
	});

	it("reads a map of another size at the old map's texel centers, after its padding, and says so", async () => {
		// The same page at twice the size: its last two columns are gutter.
		const large = writeMap('large', {
			width: 8,
			height: 8,
			lit: (x) => (x >= 6 ? null : LIT),
		});
		const small = writeMap('small', { width: 4, height: 4, lit: page(() => LIT) });
		const { code, out, report } = await diff(large, small);
		expect(code).toBe(0);
		// The old map's sixth column reads the new map a quarter of the way from its lit third column
		// to its gutter; after the padding the gutter holds the lit edge's light, so nothing changed.
		expect(report.radiance).toMatchObject({ resampled: true, compared: 48, changed: 0 });
		expect(out).toContain(
			"the new map's radiance is 4 x 4 and the old 8 x 8: it is read at the old map's texel centers, after its padding. A hole that the padding fills reads as its fill, as it draws: each map's zero share and W1440 count still show it",
		);
		// Without the padding the gutter's black blends into the lit edge.
		const unpadded = await diff(large, small, '--padding', '0');
		expect(unpadded.report.radiance).toMatchObject({ resampled: true, changed: 8, darker: 8 });
	});

	it('compares the directions: turns past --angle, texels that became or stopped being zero, and each length range', async () => {
		const along = [127, 0, 0];
		const up = [0, 127, 0];
		// The direction level of a 4 x 4 map is 2 x 2; every texel of it lies under lit radiance.
		const old = writeMap('aimed', {
			width: 4,
			height: 4,
			lit: () => LIT,
			direction: { width: 2, height: 2, at: (x, y) => (x === 1 && y === 1 ? [0, 0, 0] : along) },
		});
		const next = writeMap('turned', {
			width: 4,
			height: 4,
			lit: () => LIT,
			direction: {
				width: 2,
				height: 2,
				at: (x, y) =>
					x === 0 && y === 0 ? up : x === 1 && y === 0 ? [0, 0, 0] : x === 1 ? [0, 0, 120] : along,
			},
		});
		const { code, out, report } = await diff(old, next);
		expect(code).toBe(0);
		expect(report.direction).toMatchObject({
			texels: 4,
			resampled: false,
			compared: 4,
			changed: 3,
			becameZero: 1,
			stoppedZero: 1,
		});
		expect(report.direction?.maxAngle).toBeCloseTo(90, 9);
		expect(report.old.directionLength).toEqual({ min: 1, max: 1 });
		expect(report.new.directionLength?.min).toBeCloseTo(120 / 127, 12);
		expect(out).toContain('direction lengths 0.945 to 1 of a unit vector');
		expect(out).toContain(
			'direction, a turn past 5 degrees: 75% of 4 compared texels changed (3), of which 1 became zero and 1 stopped being zero; the largest turn 90 degrees',
		);
		// Past 90 degrees the turn does not count, and the zero texels still do.
		expect((await diff(old, next, '--angle', '90')).report.direction?.changed).toBe(2);
		// A direction file at the radiance's size is read at the old file's texel centers.
		const full = writeMap('full', {
			width: 4,
			height: 4,
			lit: () => LIT,
			direction: { width: 4, height: 4, at: () => along },
		});
		const wide = await diff(old, full);
		expect(wide.report.direction).toMatchObject({
			resampled: true,
			compared: 4,
			changed: 1,
			becameZero: 0,
			stoppedZero: 1,
			maxAngle: 0,
		});
		expect(wide.out).toContain(
			"the new map's direction is 4 x 4 and the old 2 x 2: it is read at the old direction's texel centers",
		);
		// A map without a direction: the directions do not compare.
		const plain = writeMap('plain', { width: 4, height: 4, lit: () => LIT });
		const one = await diff(old, plain);
		expect(one.report.direction).toBeNull();
		expect(one.out).toContain(
			'direction: only the old map has one, so the directions do not compare',
		);
	});

	it('exits with 1 when a map cannot be read, and prints why', async () => {
		const old = writeMap('kept', { width: 4, height: 4, lit: page(() => LIT) });
		const lost = writeMap('lost', { width: 4, height: 4, lit: page(() => LIT) });
		unlinkSync(join(scratch, 'lost-radiance.bin'));
		const { code, out, report } = await diff(old, lost);
		expect(code).toBe(1);
		expect(report.pass).toBe(false);
		expect(report.radiance).toBeNull();
		expect(report.new.radianceBytes).toBeNull();
		expect(out).toMatch(
			/new .*lost\.json: not read\n {2}fault: its radianceFile lost-radiance\.bin cannot be read: /,
		);
		expect(out).toContain('the maps do not compare: a map was not read');
	});

	it('refuses arguments that do not name two maps, and thresholds that are not numbers of 0 or more', async () => {
		const old = writeMap('usage', { width: 4, height: 4, lit: page(() => LIT) });
		const cases: [string[], string][] = [
			[[old], "it takes two light maps' metadata files, the old and the new, not 1 argument"],
			[[old, 'new.bin'], `it compares light maps' .json metadata files, not "new.bin"`],
			[
				[old, old, '--threshold=-1'],
				'--threshold takes steps of the sRGB curve, a finite number of 0 or more, not "-1"',
			],
			[[old, old, '--angle', 'x'], '--angle takes degrees, a finite number of 0 or more, not "x"'],
			[
				[old, old, '--root', '/somewhere/else'],
				'--root must name a folder that holds both maps, not "/somewhere/else"',
			],
		];
		for (const [args, message] of cases) {
			expect(await assets(['lightmap-diff', ...args])).toBe(1);
			expect(error.mock.calls.map((call) => String(call[0])).join('\n')).toContain(message);
			error.mockClear();
		}
	});
});
