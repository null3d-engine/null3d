import { describe, expect, it } from 'bun:test';
import {
	afterCrashes,
	antialiasChoice,
	CALIBRATION_CEILING,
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
	type PresetRequest,
	TABLET_MIN_EDGE,
	textureMemoryCap,
	uncheckedPreset,
	visitorPreset,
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
		const guess = choosePreset(phone);
		const held = guess === 'medium' ? 'high' : 'medium';
		expect(uncheckedPreset(phone, { endedAt: held })).toBe(held);
		expect(uncheckedPreset(phone)).toBe(guess);
		// The page's named preset gives way to the device's guess in a start that chooses itself.
		expect(uncheckedPreset(request({ wanted: 'ultra' }))).toBe(choosePreset(request()));
	});
});

describe('choosePreset', () => {
	it('runs the preset that the page names, Ultra included, whatever the GPU path', () => {
		for (const wanted of ['low', 'medium', 'high', 'ultra'] as const)
			expect(choosePreset(request({ wanted }))).toBe(wanted);
		expect(choosePreset(request())).toBe('high');
	});

	it('takes the preset that the page names over the hints', () => {
		const phone = hints({ coarsePointer: true, screenMinEdge: 390 });
		expect(choosePreset(request({ wanted: 'high', hints: phone }))).toBe('high');
		expect(choosePreset(request({ wanted: 'low' }))).toBe('low');
		expect(choosePreset(request({ hints: phone }))).toBe('low');
	});

	it('starts one preset lower after a crashed start, and at low after two', () => {
		expect(choosePreset(request({ crashedStarts: 1 }))).toBe('medium');
		expect(choosePreset(request({ crashedStarts: 2 }))).toBe('low');
		expect(choosePreset(request({ crashedStarts: 5 }))).toBe('low');
		expect(choosePreset(request({ wanted: 'ultra', crashedStarts: 1 }))).toBe('high');
	});

	it('picks the expected preset on each device of the team, on every GPU path', () => {
		const mac = hints({ screenMinEdge: 982, deviceMemoryGB: 8 });
		const macWithoutReading = hints({ screenMinEdge: 982 });
		const iPad = hints({ coarsePointer: true, screenMinEdge: 834 });
		const galaxy = hints({ coarsePointer: true, screenMinEdge: 384, deviceMemoryGB: 8 });
		const cases: [name: string, hints: DeviceHints, preset: QualityPreset][] = [
			['a MacBook Pro in Chrome and Brave', mac, 'high'],
			['a MacBook Pro in Safari and Firefox', macWithoutReading, 'high'],
			['the iPad Pro in Safari and Brave', iPad, 'medium'],
			['the Galaxy S24+ in Chrome and Brave', galaxy, 'low'],
		];
		for (const [name, device, preset] of cases)
			expect([name, choosePreset(request({ hints: device }))]).toEqual([name, preset]);
	});
});

describe('visitorPreset', () => {
	it('leaves the engine choice alone when the visitor picked nothing', () => {
		expect(visitorPreset(undefined, 0)).toBeUndefined();
	});

	it('runs every pick as it stands, and lowers it after crashed starts', () => {
		for (const pick of ['low', 'medium', 'high', 'ultra'] as const)
			expect(visitorPreset(pick, 0)).toBe(pick);
		expect(visitorPreset('high', 1)).toBe('medium');
		expect(visitorPreset('high', 2)).toBe('low');
	});
});

describe('afterCrashes', () => {
	it('never goes below low', () => {
		expect(afterCrashes('low', 1)).toBe('low');
		expect(afterCrashes('medium', 1)).toBe('low');
		expect(afterCrashes('ultra', 0)).toBe('ultra');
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

describe('calibrationCeiling', () => {
	const phone = { coarsePointer: true, screenMinEdge: 384 };

	it('is High on every device whose memory reads 4 GB or more, and never Ultra', () => {
		expect(CALIBRATION_CEILING).toBe('high');
		for (const device of [hints(), hints({ ...phone, deviceMemoryGB: 8 }), hints(phone)])
			expect(calibrationCeiling(device)).toBe('high');
	});

	it("is the device's own preset when its memory reads under 4 GB", () => {
		for (const device of [
			hints({ deviceMemoryGB: 2 }),
			hints({ ...phone, deviceMemoryGB: 2 }),
			hints({ coarsePointer: true, screenMinEdge: TABLET_MIN_EDGE, deviceMemoryGB: 2 }),
		])
			expect(calibrationCeiling(device)).toBe(hintedPreset(device));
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
