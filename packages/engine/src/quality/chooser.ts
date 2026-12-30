// Chooses the quality preset when the engine starts, from facts that describe the device and never
// from browser or GPU names. WebGPU and WebGL2 run every preset: a path that lacks a feature of a
// heavier preset draws that preset's closest look (presets.ts). WebGPU's compatibility mode, a
// reduced GPU, runs Medium at most. The main pointer and the screen's smaller edge tell a phone from
// a tablet from a desktop, and each kind of device starts at its own preset. A memory reading under
// 4 GB lowers that preset, or of 4 GB on a tablet, and nothing raises it. Starts that crashed the tab
// lower it further (page/start-marker.ts). These functions are pure, so tests call them with any
// device.

import { MOBILE_TEXTURE_MEMORY_MIB } from '../../quality/settings.js';
import type { Tier } from '../shared/tier';
import type { PresetCheck } from './check';
import {
	FAR_MISS_PERCENT,
	lowered,
	presetIndex,
	type QualityPreset,
	type QualitySettings,
} from './presets';

/**
 * The facts about the device that the engine chooses a quality preset from. The page reads them
 * when the engine starts, and `engine.report` holds them.
 *
 * @category api/quality
 */
export interface DeviceHints {
	/** True when the main pointer is coarse, as on a touch screen: `(pointer: coarse)`. */
	coarsePointer: boolean;
	/**
	 * The screen's smaller edge in CSS pixels, which stays the same when the device turns or the
	 * window changes size.
	 */
	screenMinEdge: number;
	/**
	 * The device's memory in GB, as `navigator.deviceMemory` rounds it, or null in browsers that do
	 * not report it, such as Safari and Firefox.
	 */
	deviceMemoryGB: number | null;
}

/**
 * A kind of device, as the main pointer and the screen's smaller edge tell them apart.
 *
 * @category api/quality
 */
export type DeviceKind = 'phone' | 'tablet' | 'desktop';

/**
 * The smallest screen edge of a tablet, in CSS pixels. A device whose main pointer is coarse and
 * whose smaller screen edge is shorter is a phone.
 */
export const TABLET_MIN_EDGE = 600;

/**
 * The most GPU memory in MiB that textures take on phones and tablets, whatever preset runs: half
 * the GPU texture memory at which a tablet's tab died (D-12). A page's own `textureMemoryMiB`
 * option can only lower it, and `raiseLimits` stops at it.
 */
export { MOBILE_TEXTURE_MEMORY_MIB };

/** The cap on the texture memory of each kind of device, in MiB. */
export function textureMemoryCap(kind: DeviceKind): number {
	return kind === 'desktop' ? Number.POSITIVE_INFINITY : MOBILE_TEXTURE_MEMORY_MIB;
}

/**
 * The page's choice of GPU occlusion culling on a kind of device: its own where it made one, else off
 * on phones and tablets, where other engines block GPU culling on several drivers (D-22), and the
 * preset's on desktops, which `undefined` leaves.
 */
export function gpuOcclusionChoice(
	kind: DeviceKind,
	page: boolean | undefined,
): boolean | undefined {
	if (page !== undefined) return page;
	return kind === 'desktop' ? undefined : false;
}

/**
 * The page's anti-aliasing mode on a kind of device: its own where it made one, else MSAA on a phone
 * or tablet that draws with full WebGPU and has transient attachments. Its samples stay in tile
 * memory there, so MSAA costs little at every preset, and it keeps thin lines that FXAA breaks.
 * Low leaves it for FXAA once a frame copies its scene in the middle, which takes the samples out of
 * tile memory (D-498). `undefined` leaves the mode to the preset.
 */
export function antialiasChoice(
	kind: DeviceKind,
	tier: Tier,
	transientAttachments: boolean,
	page: QualitySettings['antialias'] | undefined,
): QualitySettings['antialias'] | undefined {
	if (page !== undefined) return page;
	return kind !== 'desktop' && tier === 'webgpu' && transientAttachments ? 'msaa' : undefined;
}

/**
 * Whether the frame-budget governor runs by default on a kind of device. Phones and tablets slow
 * down as they heat up, long after the calibration has ended, so they need a guard during play. A
 * desktop keeps the picture that the check settled on (D-474). A start in the lowest quality tier
 * runs it on every device, because only the governor can leave the tier.
 */
export function governorRuns(kind: DeviceKind, startsLowest: boolean): boolean {
	return kind !== 'desktop' || startsLowest;
}

/** A memory reading under this many GB lowers the preset by one. */
export const LOW_MEMORY_GB = 4;

/** The preset that each kind of device starts at. The engine picks Ultra only when asked. */
export const DEVICE_PRESETS: Readonly<Record<DeviceKind, QualityPreset>> = {
	phone: 'low',
	tablet: 'medium',
	desktop: 'high',
};

/**
 * The highest preset of each GPU path. WebGPU's compatibility mode runs on a reduced GPU, which
 * lacks features that the heavier presets use, such as multisampled float targets, and draws them
 * slowly, so it stops at Medium.
 */
export const TIER_CEILINGS: Readonly<Record<Tier, QualityPreset>> = {
	webgpu: 'ultra',
	'webgpu-compat': 'medium',
	webgl2: 'ultra',
};

/** What the chooser works from, besides the GPU path. */
export interface PresetRequest {
	/** The preset that the page's option or the `?preset=` switch names, or `auto`. */
	wanted: QualityPreset | 'auto';
	hints: DeviceHints;
	/** The starts before this one that crashed the tab, one after another. */
	crashedStarts: number;
}

/**
 * The kind of device that the hints describe.
 *
 * @category api/quality
 */
export function deviceKind(hints: DeviceHints): DeviceKind {
	if (!hints.coarsePointer) return 'desktop';
	return hints.screenMinEdge < TABLET_MIN_EDGE ? 'phone' : 'tablet';
}

/** `preset`, or the GPU path's highest preset when `preset` is heavier. */
export function withinTier(preset: QualityPreset, tier: Tier): QualityPreset {
	const ceiling = TIER_CEILINGS[tier];
	return presetIndex(preset) <= presetIndex(ceiling) ? preset : ceiling;
}

/**
 * True for a tablet whose memory reads 4 GB or less. Its render targets cover a tablet's pixels in a
 * phone's memory, so it starts at Low, and Low takes a smaller canvas there (`capPixels`). The
 * calibration can still raise it to the GPU path's ceiling where the reading is not under 4 GB.
 */
export function smallTablet(hints: DeviceHints): boolean {
	const { deviceMemoryGB } = hints;
	return (
		deviceKind(hints) === 'tablet' && deviceMemoryGB !== null && deviceMemoryGB <= LOW_MEMORY_GB
	);
}

/**
 * True for a start at Low with no measurement of the scene behind it, `check`. A small tablet begins
 * such a start in the lowest tier, whoever chose Low: a heavy scene's first frame at the whole
 * render scale can take longer than its GPU's driver allows, and the page then loses the GPU.
 */
export function startsUnmeasured(preset: QualityPreset, check: PresetCheck | undefined): boolean {
	return preset === 'low' && check === undefined;
}

/** True when the device's memory reads under 4 GB. A browser that reports none counts as enough. */
function lowMemory(hints: DeviceHints): boolean {
	return hints.deviceMemoryGB !== null && hints.deviceMemoryGB < LOW_MEMORY_GB;
}

/**
 * The preset that the hints give: the device's own, one lower when its memory reads under 4 GB, or
 * 4 GB on a tablet.
 */
export function hintedPreset(hints: DeviceHints): QualityPreset {
	const preset = DEVICE_PRESETS[deviceKind(hints)];
	return lowMemory(hints) || smallTablet(hints) ? lowered(preset, 1) : preset;
}

/** The heaviest preset that a first run's calibration tries. The engine picks Ultra only when asked. */
export const CALIBRATION_CEILING: QualityPreset = 'high';

/**
 * The heaviest preset that the calibration of a first run tries: High, within the GPU path's
 * ceiling, so Medium in compatibility mode. A device whose memory reads under 4 GB goes no higher
 * than the preset that its hints give.
 */
export function calibrationCeiling(hints: DeviceHints, tier: Tier): QualityPreset {
	const ceiling = withinTier(CALIBRATION_CEILING, tier);
	if (!lowMemory(hints)) return ceiling;
	const hinted = hintedPreset(hints);
	return presetIndex(hinted) < presetIndex(ceiling) ? hinted : ceiling;
}

/** `preset` after crashed starts: the same with none, one lower after one, and Low after two. */
export function afterCrashes(preset: QualityPreset, crashedStarts: number): QualityPreset {
	return crashedStarts >= 2 ? 'low' : lowered(preset, crashedStarts);
}

/** The preset that the page or a switch names, or else the one that the hints give. */
function wantedPreset(request: PresetRequest): QualityPreset {
	return request.wanted === 'auto' ? hintedPreset(request.hints) : request.wanted;
}

/**
 * The preset whose memory maximum the engine takes. The engine makes its memory while it tests the
 * GPU paths, so this preset follows the hints and the crashed starts alone, and the GPU path's
 * ceiling does not lower it.
 */
export function memoryPreset(request: PresetRequest): QualityPreset {
	return afterCrashes(wantedPreset(request), request.crashedStarts);
}

/**
 * The preset the engine runs on `tier`: the wanted or hinted preset within the GPU path's ceiling,
 * lowered after crashed starts.
 */
export function choosePreset(request: PresetRequest, tier: Tier): QualityPreset {
	return afterCrashes(withinTier(wantedPreset(request), tier), request.crashedStarts);
}

/**
 * The preset of a start that chooses its own preset and keeps no measured one: where the start goes
 * on from an unfinished calibration, the preset that held there (`resumes`), else the device's own
 * guess on `tier`, from the hints and after crashed starts. The page's named preset does not count.
 */
export function uncheckedPreset(
	request: PresetRequest,
	tier: Tier,
	resumes?: { endedAt: QualityPreset },
): QualityPreset {
	return resumes?.endedAt ?? choosePreset({ ...request, wanted: 'auto' }, tier);
}

/**
 * The preset that a visitor picked in the sketch's controls, within the GPU path's ceiling and
 * lowered after crashed starts, or undefined when the visitor made no pick. A pick replaces the
 * engine's own choice and is never measured by the check (D-472).
 */
export function visitorPreset(
	pick: QualityPreset | undefined,
	tier: Tier,
	crashedStarts: number,
): QualityPreset | undefined {
	return pick === undefined ? undefined : afterCrashes(withinTier(pick, tier), crashedStarts);
}

/**
 * True when a start has crashed the tab twice, so it begins in the lowest quality tier: Low's half
 * of the render scale still missed on that device. A page that names a preset starts outside the
 * tier, as it starts outside the preset choice.
 */
export function crashLowest(crashedStarts: number): boolean {
	return crashedStarts >= 2;
}

/**
 * True when the calibration `check` ended at Low and Low ran under a quarter of its target there. No
 * render scale of the preset can then hold the target, so a start that runs this result begins in
 * the lowest quality tier, and its first frame takes the small render targets. The governor leaves
 * the tier once the frames have room.
 */
export function slowLowest(
	check: Pick<PresetCheck, 'rounds' | 'targetFps' | 'endedAt'> | undefined,
): boolean {
	if (check?.endedAt !== 'low') return false;
	const round = check.rounds.findLast(({ preset }) => preset === 'low');
	if (!round) return false;
	const rate = Math.min(round.presentedFps, round.completedFps);
	return rate * FAR_MISS_PERCENT < check.targetFps * 100;
}

/**
 * The GPU path to start on after crashed starts, when the page leaves the path to the engine:
 * WebGL2 after two, when the last one ran on WebGPU. Undefined leaves the choice to the engine.
 */
export function crashTier(crashedStarts: number, lastTier: Tier | null): 'webgl2' | undefined {
	return crashedStarts >= 2 && lastTier !== null && lastTier !== 'webgl2' ? 'webgl2' : undefined;
}
