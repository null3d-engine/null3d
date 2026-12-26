// The counts of the pipelines that a switch to another preset builds, on a fake thread that draws.
import { describe, expect, it } from 'bun:test';
import { presetSettings, type QualityPreset } from '../quality/presets';
import { Slot } from '../shared/control';
import { type AheadHost, BuildsAhead } from './builds-ahead';

/** Builds ahead at Low under Medium and High, with the slots that the thread that draws writes. */
function ahead(given: { stalled: boolean; mayBuild?: boolean }) {
	const slots = new Int32Array(new SharedArrayBuffer(1024));
	const built: (QualityPreset | undefined)[] = [];
	const glue = new Proxy({}, { get: () => () => 0 }) as AheadHost['glue'];
	const host = {
		slots,
		glue,
		calibrateTo: 'high',
		preset: 'low',
		picked: false,
		calibratesSettled: false,
		mayBuild: () => given.mayBuild !== false,
		stalled: () => given.stalled,
		addonPasses: () => false,
		grown: () => false,
		targetFps: () => 60,
		stepSettings: presetSettings,
		buildAhead: (preset?: QualityPreset) => built.push(preset),
		prepare: () => new Float64Array(64),
		setReflectionScale: () => 0,
		setLevelQuality: () => 0,
		refused: () => {},
		screenLight: () => true,
	} as unknown as AheadHost;
	const builds = new BuildsAhead(host);
	/** One frame of the sketch's thread, which the thread that draws then takes. */
	let frame = 0;
	const draw = (held: number) => {
		frame++;
		const probes = builds.take(frame - 1);
		if (probes) builds.recorded(frame);
		Atomics.store(slots, Slot.FramesTaken, frame);
		if (probes) Atomics.store(slots, Slot.PipelinesHeldAhead, held);
		return probes;
	};
	return { builds, built, draw };
}

describe('the count of the pipelines of a switch', () => {
	it('comes from a frame that the climb asks for where builds stall and no frame counted them', () => {
		const { builds, built, draw } = ahead({ stalled: true });
		expect(builds.switchPipelines('medium')).toBeUndefined();
		expect(builds.countsSwitch('medium')).toBe(true);
		expect(builds.countsSwitch('medium')).toBe(true);
		let frames = 0;
		let probes = 0;
		while (builds.countsSwitch('medium') && frames < 20) {
			if (draw(37)) probes++;
			frames++;
		}
		expect(builds.switchPipelines('medium')).toBe(37);
		// One frame counts, however often the climb asks, and it takes few frames.
		expect(probes).toBe(1);
		expect(frames).toBeLessThan(6);
		expect(built.filter((preset) => preset !== undefined)).toEqual(['medium']);
	});

	it('asks for no frame where one would build, or where nothing may build ahead', () => {
		for (const given of [{ stalled: false }, { stalled: true, mayBuild: false }]) {
			const { builds, draw } = ahead(given);
			expect(builds.countsSwitch('medium')).toBe(false);
			expect(draw(37)).toBe(false);
			expect(builds.switchPipelines('medium')).toBeUndefined();
		}
	});

	it('leaves no queued frame once the calibration has ended', () => {
		const { builds, built, draw } = ahead({ stalled: true });
		expect(builds.countsSwitch('medium')).toBe(true);
		builds.end();
		expect(draw(37)).toBe(false);
		expect(built).toEqual([]);
	});
});
