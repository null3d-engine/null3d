import { describe, expect, it } from 'bun:test';
import type { Tier } from '../shared/tier';
import type { PresetCheck } from './check';
import {
	afterCrashes,
	antialiasChoice,
	calibrationCeiling,
	choosePreset,
	crashLowest,
	crashTier,
	type DeviceHints,
	deviceKind,
	governorRuns,
	gpuOcclusionChoice,
	hintedPreset,
	MOBILE_TEXTURE_MEMORY_MIB,
	memoryPreset,
	type PresetRequest,
	presetCapped,
	slowLowest,
	startsUnmeasured,
	TABLET_MIN_EDGE,
	textureMemoryCap,
	uncheckedPreset,
	visitorPreset,
	withinTier,
} from './chooser';
import type { QualityPreset } from './presets';

/** Device hints, with a fine pointer, a laptop's screen and no memory reading unless given. */
const hints = (given: Partial<DeviceHints> = {}): DeviceHints => ({
	coarsePointer: false,
	screenMinEdge: 900,
	deviceMemoryGB: null,
	...given,
});

/** A request to choose a preset: auto, with no crashed start, unless given. */
const request = (given: Partial<PresetRequest> = {}): PresetRequest => ({
	wanted: 'auto',
	hints: hints(),
	crashedStarts: 0,
	...given,
});

describe('deviceKind and hintedPreset', () => {
	// Screens in CSS pixels; Chrome reports memory, Safari and Firefox report none.
	const devices: [name: string, hints: DeviceHints, kind: string, preset: QualityPreset][] = [
		[
			'a phone held upright',
			hints({ coarsePointer: true, screenMinEdge: 384, deviceMemoryGB: 8 }),
			'phone',
			'low',
		],
		['a large phone', hints({ coarsePointer: true, screenMinEdge: 440 }), 'phone', 'low'],
		[
			'a phone just under the edge',
			hints({ coarsePointer: true, screenMinEdge: TABLET_MIN_EDGE - 1 }),
			'phone',
			'low',
		],
		[
			'a small tablet',
			hints({ coarsePointer: true, screenMinEdge: TABLET_MIN_EDGE }),
			'tablet',
			'medium',
		],
		['an 11-inch tablet', hints({ coarsePointer: true, screenMinEdge: 834 }), 'tablet', 'medium'],
		['a 13-inch tablet', hints({ coarsePointer: true, screenMinEdge: 1024 }), 'tablet', 'medium'],
		['a laptop', hints({ screenMinEdge: 982 }), 'desktop', 'high'],
		[
			'a desktop with a 4K screen',
			hints({ screenMinEdge: 2160, deviceMemoryGB: 8 }),
			'desktop',
			'high',
		],
		['a narrow desktop window on a small screen', hints({ screenMinEdge: 400 }), 'desktop', 'high'],
		[
			'a touch laptop whose main pointer is its trackpad',
			hints({ screenMinEdge: 800 }),
			'desktop',
			'high',
		],
	];

	for (const [name, device, kind, preset] of devices) {
		it(`calls ${name} a ${kind}, which starts at ${preset}`, () => {
			expect(deviceKind(device)).toBe(kind as ReturnType<typeof deviceKind>);
			expect(hintedPreset(device)).toBe(preset);
		});
	}

	it('lowers the preset by one for a memory reading under 4 GB', () => {
		expect(hintedPreset(hints({ deviceMemoryGB: 2 }))).toBe('medium');
		expect(
			hintedPreset(hints({ coarsePointer: true, screenMinEdge: 800, deviceMemoryGB: 2 })),
		).toBe('low');
		expect(
			hintedPreset(hints({ coarsePointer: true, screenMinEdge: 380, deviceMemoryGB: 0.5 })),
		).toBe('low');
	});

	it('starts a tablet of 4 GB at Low, and one with more memory at Medium', () => {
		const tablet = (deviceMemoryGB: number | null) =>
			hints({ coarsePointer: true, screenMinEdge: 800, deviceMemoryGB });
		expect(hintedPreset(tablet(4))).toBe('low');
		expect(hintedPreset(tablet(8))).toBe('medium');
		expect(hintedPreset(tablet(null))).toBe('medium');
	});

	it('never raises the preset for more memory, and ignores a missing reading', () => {
		expect(hintedPreset(hints({ deviceMemoryGB: 4 }))).toBe('high');
		expect(hintedPreset(hints({ deviceMemoryGB: 8 }))).toBe('high');
		expect(
			hintedPreset(hints({ coarsePointer: true, screenMinEdge: 380, deviceMemoryGB: 8 })),
		).toBe('low');
		expect(hintedPreset(hints({ deviceMemoryGB: null }))).toBe('high');
	});
});

describe('gpuOcclusionChoice', () => {
	it('keeps GPU occlusion culling off on phones and tablets unless the page asks, and leaves desktops to the preset', () => {
		expect(gpuOcclusionChoice('desktop', undefined)).toBeUndefined();
		expect(gpuOcclusionChoice('phone', undefined)).toBe(false);
		expect(gpuOcclusionChoice('tablet', undefined)).toBe(false);
		expect(gpuOcclusionChoice('phone', true)).toBe(true);
		expect(gpuOcclusionChoice('desktop', false)).toBe(false);
	});
});

describe('antialiasChoice', () => {
	it('takes MSAA on a phone or tablet whose samples stay in tile memory on WebGPU (D-498)', () => {
		expect(antialiasChoice('phone', 'webgpu', true, undefined)).toBe('msaa');
		expect(antialiasChoice('tablet', 'webgpu', true, undefined)).toBe('msaa');
	});

	it('leaves the mode to the preset on every other device and GPU path', () => {
		expect(antialiasChoice('desktop', 'webgpu', true, undefined)).toBeUndefined();
		expect(antialiasChoice('phone', 'webgpu', false, undefined)).toBeUndefined();
		expect(antialiasChoice('phone', 'webgpu-compat', true, undefined)).toBeUndefined();
		expect(antialiasChoice('phone', 'webgl2', true, undefined)).toBeUndefined();
	});

	it("keeps the page's own mode", () => {
		for (const mode of ['none', 'fxaa', 'msaa'] as const)
			expect(antialiasChoice('phone', 'webgpu', true, mode)).toBe(mode);
	});
});

describe('governorRuns', () => {
	it('guards phones and tablets during play, and keeps a desktop on its picture (D-474)', () => {
		expect(governorRuns('phone', false)).toBe(true);
		expect(governorRuns('tablet', false)).toBe(true);
		expect(governorRuns('desktop', false)).toBe(false);
	});

	it('runs on every device that starts in the lowest tier, which only the governor can leave', () => {
		for (const kind of ['phone', 'tablet', 'desktop'] as const)
			expect(governorRuns(kind, true)).toBe(true);
	});
});

describe('uncheckedPreset', () => {
	it('starts at the preset that an unfinished calibration held, else at the guess', () => {
		const phone = request({ hints: hints({ coarsePointer: true, screenMinEdge: 390 }) });
		const guess = choosePreset(phone, 'webgpu');
		const held = guess === 'medium' ? 'high' : 'medium';
		expect(uncheckedPreset(phone, 'webgpu', { endedAt: held })).toBe(held);
		expect(uncheckedPreset(phone, 'webgpu')).toBe(guess);
		// The page's named preset gives way to the device's guess in a start that chooses itself.
		expect(uncheckedPreset(request({ wanted: 'ultra' }), 'webgpu')).toBe(
			choosePreset(request(), 'webgpu'),
		);
	});
});

describe('choosePreset', () => {
	it("caps the preset at each GPU path's highest", () => {
		const tiers: [Tier, QualityPreset][] = [
			['webgpu', 'ultra'],
			['webgpu-compat', 'medium'],
			['webgl2', 'medium'],
		];
		for (const [tier, highest] of tiers) {
			expect(choosePreset(request({ wanted: 'ultra' }), tier)).toBe(highest);
			expect(choosePreset(request({ wanted: 'low' }), tier)).toBe('low');
		}
		expect(choosePreset(request(), 'webgpu')).toBe('high');
		expect(choosePreset(request(), 'webgl2')).toBe('medium');
	});

	it('takes the preset that the page names over the hints', () => {
		const phone = hints({ coarsePointer: true, screenMinEdge: 390 });
		expect(choosePreset(request({ wanted: 'high', hints: phone }), 'webgpu')).toBe('high');
		expect(choosePreset(request({ wanted: 'low' }), 'webgpu')).toBe('low');
	});

	it('starts one preset lower after a crashed start, and at low after two', () => {
		expect(choosePreset(request({ crashedStarts: 1 }), 'webgpu')).toBe('medium');
		expect(choosePreset(request({ crashedStarts: 2 }), 'webgpu')).toBe('low');
		expect(choosePreset(request({ crashedStarts: 5 }), 'webgpu')).toBe('low');
		expect(choosePreset(request({ wanted: 'ultra', crashedStarts: 1 }), 'webgpu')).toBe('high');
	});

	it('lowers the capped preset after a crash, so the start after it runs lighter than the one that crashed', () => {
		// A desktop runs medium on WebGL2, so a crash there moves it to low.
		expect(choosePreset(request({ crashedStarts: 1 }), 'webgl2')).toBe('low');
		expect(choosePreset(request({ wanted: 'ultra', crashedStarts: 1 }), 'webgpu-compat')).toBe(
			'low',
		);
	});

	it('picks the expected preset on each device and browser of the team', () => {
		const mac = hints({ screenMinEdge: 982, deviceMemoryGB: 8 });
		const macWithoutReading = hints({ screenMinEdge: 982 });
		const iPad = hints({ coarsePointer: true, screenMinEdge: 834 });
		const galaxy = hints({ coarsePointer: true, screenMinEdge: 384, deviceMemoryGB: 8 });
		const cases: [name: string, hints: DeviceHints, tier: Tier, preset: QualityPreset][] = [
			['a MacBook Pro in Chrome and Brave', mac, 'webgpu', 'high'],
			['a MacBook Pro in Safari and Firefox', macWithoutReading, 'webgpu', 'high'],
			['a MacBook Pro with WebGL2 forced', mac, 'webgl2', 'medium'],
			['a MacBook Pro in compatibility mode', mac, 'webgpu-compat', 'medium'],
			['the iPad Pro in Safari and Brave', iPad, 'webgpu', 'medium'],
			['the iPad Pro with WebGL2 forced', iPad, 'webgl2', 'medium'],
			['the Galaxy S24+ in Chrome and Brave', galaxy, 'webgl2', 'low'],
		];
		for (const [name, device, tier, preset] of cases)
			expect([name, choosePreset(request({ hints: device }), tier)]).toEqual([name, preset]);
	});
});

describe('visitorPreset', () => {
	it('leaves the engine choice alone when the visitor picked nothing', () => {
		expect(visitorPreset(undefined, 'webgpu', 0)).toBeUndefined();
	});

	it('caps the visitor pick by the GPU path, and lowers it after crashed starts', () => {
		expect(visitorPreset('ultra', 'webgpu', 0)).toBe('ultra');
		expect(visitorPreset('ultra', 'webgl2', 0)).toBe('medium');
		expect(visitorPreset('high', 'webgpu', 1)).toBe('medium');
		expect(visitorPreset('high', 'webgpu', 2)).toBe('low');
		expect(visitorPreset('low', 'webgpu', 0)).toBe('low');
	});
});

describe('memoryPreset', () => {
	it("follows the hints and the crashes, but not the GPU path's ceiling", () => {
		expect(memoryPreset(request())).toBe('high');
		expect(memoryPreset(request({ wanted: 'ultra' }))).toBe('ultra');
		expect(
			memoryPreset(request({ hints: hints({ coarsePointer: true, screenMinEdge: 390 }) })),
		).toBe('low');
	});

	it('is one preset lower after a crashed start, and low after two', () => {
		expect(memoryPreset(request({ crashedStarts: 1 }))).toBe('medium');
		expect(memoryPreset(request({ crashedStarts: 2 }))).toBe('low');
	});
});

describe('afterCrashes', () => {
	it('never goes below low', () => {
		expect(afterCrashes('low', 1)).toBe('low');
		expect(afterCrashes('medium', 1)).toBe('low');
		expect(afterCrashes('ultra', 0)).toBe('ultra');
	});
});

describe('slowLowest', () => {
	/** A calibration that ended at `endedAt`, whose rounds ran at each preset's rate. */
	const ended = (endedAt: QualityPreset, rates: Partial<Record<QualityPreset, number>>) => ({
		endedAt,
		targetFps: 60,
		rounds: Object.entries(rates).map(([preset, fps]) => ({
			preset: preset as QualityPreset,
			presentedFps: fps + 1,
			completedFps: fps,
		})),
	});

	it('starts in the lowest tier where Low ran under a quarter of its target', () => {
		expect(slowLowest(ended('low', { medium: 0.3, low: 1.1 }))).toBe(true);
		expect(slowLowest(ended('low', { low: 14.9 }))).toBe(true);
	});

	it('starts outside it where the governor can still reach the target at Low', () => {
		expect(slowLowest(ended('low', { medium: 8, low: 15 }))).toBe(false);
		expect(slowLowest(ended('low', { low: 40 }))).toBe(false);
	});

	it('starts outside it with no result, and with one that ended above Low or never measured Low', () => {
		expect(slowLowest(undefined)).toBe(false);
		expect(slowLowest(ended('medium', { low: 1, medium: 2 }))).toBe(false);
		expect(slowLowest(ended('low', { medium: 1 }))).toBe(false);
	});
});

describe('startsUnmeasured', () => {
	const check: PresetCheck = {
		from: 'low',
		targetFps: 60,
		rounds: [],
		endedAt: 'low',
		reused: true,
	};

	it('is true at Low with no measurement', () => {
		expect(startsUnmeasured('low', undefined)).toBe(true);
	});

	it('is false with a measurement, and at another preset', () => {
		expect(startsUnmeasured('low', check)).toBe(false);
		expect(startsUnmeasured('medium', undefined)).toBe(false);
	});
});

describe('crashLowest', () => {
	it('starts in the lowest tier after two crashed starts', () => {
		expect(crashLowest(2)).toBe(true);
		expect(crashLowest(3)).toBe(true);
		expect(crashLowest(1)).toBe(false);
		expect(crashLowest(0)).toBe(false);
	});
});

describe('crashTier', () => {
	it('starts on WebGL2 after two crashed starts on WebGPU', () => {
		expect(crashTier(2, 'webgpu')).toBe('webgl2');
		expect(crashTier(3, 'webgpu-compat')).toBe('webgl2');
	});

	it('leaves the GPU path alone after fewer crashes, or when the last crash was on WebGL2', () => {
		expect(crashTier(0, null)).toBeUndefined();
		expect(crashTier(1, 'webgpu')).toBeUndefined();
		expect(crashTier(2, 'webgl2')).toBeUndefined();
		expect(crashTier(2, null)).toBeUndefined();
	});
});

describe('withinTier', () => {
	it("caps a preset at the GPU path's highest", () => {
		expect(withinTier('ultra', 'webgpu')).toBe('ultra');
		expect(withinTier('ultra', 'webgl2')).toBe('medium');
		expect(withinTier('high', 'webgpu-compat')).toBe('medium');
		expect(withinTier('low', 'webgl2')).toBe('low');
	});
});

describe('calibrationCeiling', () => {
	const phone = { coarsePointer: true, screenMinEdge: 384 };

	it('is High, or the ceiling of a GPU path that stops below it, and never Ultra', () => {
		for (const device of [hints(), hints({ ...phone, deviceMemoryGB: 8 }), hints(phone)]) {
			expect(calibrationCeiling(device, 'webgpu')).toBe('high');
			for (const tier of ['webgpu-compat', 'webgl2'] as const)
				expect(calibrationCeiling(device, tier)).toBe('medium');
		}
	});

	it("is the device's own preset when its memory reads under 4 GB", () => {
		for (const device of [
			hints({ deviceMemoryGB: 2 }),
			hints({ ...phone, deviceMemoryGB: 2 }),
			hints({ coarsePointer: true, screenMinEdge: TABLET_MIN_EDGE, deviceMemoryGB: 2 }),
		])
			expect(calibrationCeiling(device, 'webgpu')).toBe(hintedPreset(device));
	});

	it('lets a tablet of 4 GB, which starts at Low, climb as far as one with more memory', () => {
		const tablet = { coarsePointer: true, screenMinEdge: 800 };
		for (const tier of ['webgpu', 'webgpu-compat', 'webgl2'] as const)
			expect(calibrationCeiling(hints({ ...tablet, deviceMemoryGB: 4 }), tier)).toBe(
				calibrationCeiling(hints({ ...tablet, deviceMemoryGB: 8 }), tier),
			);
	});
});

describe('presetCapped', () => {
	it('reports a page that asked for a heavier preset than the path runs', () => {
		expect(presetCapped('high', 'webgl2')).toBe(true);
		expect(presetCapped('ultra', 'webgl2')).toBe(true);
		expect(presetCapped('ultra', 'webgpu-compat')).toBe(true);
	});

	it('reports no cap for a preset the path runs, or for the engine choice', () => {
		expect(presetCapped('medium', 'webgl2')).toBe(false);
		expect(presetCapped('high', 'webgpu')).toBe(false);
		expect(presetCapped('auto', 'webgl2')).toBe(false);
	});
});

describe('textureMemoryCap', () => {
	it('caps phones and tablets at half the texture memory at which a tablet closed the tab', () => {
		expect(MOBILE_TEXTURE_MEMORY_MIB).toBe(1008);
		expect(textureMemoryCap('phone')).toBe(1008);
		expect(textureMemoryCap('tablet')).toBe(1008);
		expect(textureMemoryCap('desktop')).toBe(Number.POSITIVE_INFINITY);
	});
});
