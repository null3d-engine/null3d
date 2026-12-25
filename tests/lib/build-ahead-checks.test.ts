import { describe, expect, it } from 'bun:test';
import type { PresetCheckRound } from '../../packages/engine/src/quality/check.ts';
import { type BuildAheadResult, buildAheadProblems, roomLineMs } from './build-ahead-checks.ts';

/** A build-ahead result whose room reading cost `gpuMs` at 60 fps, found room or not. */
function result(gpuMs: number, found: boolean, followed: string[]): BuildAheadResult {
	const round = { preset: 'low', presentedFps: 60, completedFps: 60, gpuMs } as PresetCheckRound;
	return {
		tier: 'webgl2',
		preset: 'low',
		from: 'low',
		buildsAhead: true,
		followed,
		room: { round, targetFps: 60, found },
	};
}

describe('buildAheadProblems', () => {
	it('passes a reading with room whose feature took a preset built ahead', () => {
		expect(buildAheadProblems(result(0.7, true, ['high', 'medium']))).toEqual([]);
	});

	it('passes a busy reading without room that built nothing ahead', () => {
		expect(buildAheadProblems(result(24.7, false, []))).toEqual([]);
	});

	it('fails a verdict of no room on an idle GPU, whatever was built', () => {
		const line = roomLineMs(result(0.7, false, []).room ?? expect.unreachable());
		expect(line).toBeGreaterThan(14);
		expect(line).toBeLessThan(15.5);
		expect(buildAheadProblems(result(0.7, false, []))).toEqual([
			`the room reading said no room at a cost of 0.70 ms against a line of ${line.toFixed(2)} ms`,
		]);
	});

	it('fails room without builds ahead, builds ahead without room, and a missing reading', () => {
		expect(buildAheadProblems(result(0.7, true, []))).toEqual([
			'the room reading found room, but the feature took no preset built ahead',
		]);
		expect(buildAheadProblems(result(24.7, false, ['medium']))).toEqual([
			'without room, the feature still took presets built ahead: medium',
		]);
		expect(buildAheadProblems({ ...result(0.7, true, []), room: null })).toEqual([
			'the calibration reported no reading of the room',
		]);
	});
});
