// The builds ahead of the other presets that a first run's calibration can try. After the first
// frame, one frame for each such preset records with that preset's settings and draws nothing, so
// the core creates its targets and pipelines, and the calibration's switch to it builds nothing.
// Only a start that calibrates runs them, so the runner loads this module on such a start alone,
// and a page that never calibrates downloads none of it. Its imports are types and the start's own
// shared modules, so no part of the runner's file moves into the start with it.

import { FULL_SCALE } from '../quality/budget';
import type { RoomReading } from '../quality/check';
import {
	EXPOSURE_METERS,
	presetIndex,
	QUALITY_PRESETS,
	type QualityPreset,
	type QualitySettings,
	STILL_SHADOW_LIMIT_MIB,
} from '../quality/presets';
import { frameReached, nextFrame, Slot } from '../shared/control';
import type { CoreGlue } from '../shared/core';
import type { PlayReading, RoundHost } from './preset-check';

/** The frames of the preset that runs that the reading of its room for the next one up takes. */
const ROOM_READ_FRAMES = 15;

/** What the builds ahead ask of the runner that draws the frames. */
export interface AheadHost {
	readonly slots: Int32Array;
	readonly glue: CoreGlue;
	/** The ceiling of the calibration, or undefined where the start does not calibrate. */
	readonly calibrateTo: QualityPreset | undefined;
	/** The preset that runs. */
	readonly preset: QualityPreset;
	/** True once the player or the sketch picked a preset, which leaves no calibration to switch. */
	readonly picked: boolean;
	/** True while a scene that calibrates once it settles waits for it. */
	readonly calibratesSettled: boolean;
	/** What the reading of the room reads its frames with. */
	readonly reading: RoundHost;
	/**
	 * True where the start may build ahead, room aside: it calibrates and has found no preset,
	 * its scene lacks no part, and pipelines build in the background.
	 */
	mayBuild(): boolean;
	/** True once a frame stalled while pipelines built ahead. */
	stalled(): boolean;
	/** True where an add-on hosts passes of its own that build ahead. */
	addonPasses(): boolean;
	/**
	 * True once the scene has the work that the sketch named and every full texture, before a
	 * calibration has begun.
	 */
	grown(): boolean;
	/** The frame rate that the next preset up must hold. */
	targetFps(): number;
	/** The settings of `preset` as a switch to it applies them. */
	stepSettings(preset: QualityPreset): QualitySettings;
	/** Tells the add-on features which preset a frame builds ahead, or undefined for none. */
	buildAhead(preset: QualityPreset | undefined): void;
	/**
	 * Applies the anti-aliasing mode and the sizes of `preset`'s `settings`, as its switch would,
	 * and gives the core's call values to fill.
	 */
	prepare(settings: QualitySettings, preset: QualityPreset): Float64Array;
	/** Sets the reflection scale of `settings`, and gives the core's answer: 0 when it took it. */
	setReflectionScale(scale: number): number;
	/** Sets the levels' fade of `settings`, and gives the core's answer: 0 when it took it. */
	setLevelQuality(lodFade: QualitySettings['lodFade']): number;
	/** Reports that the core refused a setting of a frame that builds ahead. */
	refused(): void;
	/** True unless the page left the screen's light out of its shaders. */
	screenLight(): boolean;
}

/** One frame that builds a preset ahead, with the settings that it records with. */
interface Probe {
	preset: QualityPreset;
	settings: QualitySettings;
}

/** The builds ahead of one start that calibrates. */
export class BuildsAhead {
	/** The frames still to build ahead, in order. */
	readonly probes: Probe[] = [];
	/** True from a pass's first frame until the thread that draws built the pass. */
	prebuilding = false;
	/** True when a scene whose calibration waits gets a second pass once its work has arrived. */
	private again = false;
	/**
	 * True once a reading of the room after the load began the builds ahead: from then on, each
	 * heavier preset builds ahead as the climb reaches it.
	 */
	private afterLoad = false;
	private keepsSkyTiers = false;
	/** The newest frame that built ahead. */
	private probeFrame = 0;
	/** The preset of the frame that builds ahead now. */
	probePreset: QualityPreset | undefined;
	/** The newest frame that built each preset ahead. */
	readonly aheadFrames = new Map<QualityPreset, number>();
	/** The pipelines that each preset's switch builds, where frames under a stall's hold counted them. */
	private readonly heldPipelines = new Map<QualityPreset, number>();
	/** The preset of the last frame that a stall's hold counted, until its count is added. */
	private heldFrame: QualityPreset | undefined;
	/** Whether the reading of the room runs, found room, or found none. */
	private room: 'reading' | 'room' | 'none' | undefined;
	private reading: PlayReading | undefined;
	/** What the reading of the room found. */
	roomRead: RoomReading | undefined;
	/** The count of started pipelines when the last pass was built, or -1 before one was. */
	private builtAhead = -1;
	/** The count of started pipelines that each preset's last pass covers. */
	private readonly aheadCovered = new Map<QualityPreset, number>();
	/** The presets of the pass that runs. */
	private readonly passPresets = new Set<QualityPreset>();
	/**
	 * The count of started pipelines as the calibration began to wait for each preset's switch. Each
	 * switch's wait has its own: a calibration waits for a preset's switch once, as its steps go
	 * only down and its climb only up.
	 */
	private readonly aheadWaitFrom = new Map<QualityPreset, number>();

	constructor(private readonly host: AheadHost) {}

	/**
	 * Starts the reading of the frames of the preset that runs, whose room for the next one up
	 * decides whether the other presets build ahead, as `readRoom` says.
	 */
	start(): void {
		if (!this.builds()) return;
		this.room = 'reading';
		void import('./preset-check').then(({ PlayReading }) => {
			this.reading = new PlayReading(this.host.reading, ROOM_READ_FRAMES);
		});
	}

	/**
	 * True when this start builds the other presets ahead: the host allows it, and the preset that
	 * runs left room for the next one up once read. Once a build ahead stalled a frame, in this
	 * start or, as the page's note says, an earlier one, the frames of the other presets build
	 * nothing and only count what each preset's switch will build.
	 */
	private builds(): boolean {
		return this.room !== 'reading' && this.room !== 'none' && this.host.mayBuild();
	}

	/**
	 * Reads the frames of the preset that runs after the first builds ahead would start, and once
	 * they are read, queues those builds where the preset leaves room for the next one up
	 * (`roomAbove`). Without that room, the calibration tries no heavier preset, and the start builds
	 * nothing ahead.
	 */
	private readRoom(): void {
		const read = this.reading?.readRoom(this.host.targetFps());
		if (!read) return;
		this.reading = undefined;
		this.room = read.found ? 'room' : 'none';
		this.roomRead = read;
		if (!this.builds()) return;
		this.queueProbes();
		this.again = this.prebuilding && this.host.calibratesSettled;
	}

	/**
	 * Takes `reading`, the calibration's first round after the load, which left room, as the room's
	 * reading where the one during the load found none and nothing built ahead. On a phone the load
	 * decodes textures, parses and compiles beside the frames that the reading during it judges, so a
	 * verdict of no room then mostly reads the load. The builds ahead then begin with the next preset
	 * up alone, and the climb waits for them. Each preset after it builds ahead once its round ended,
	 * as the climb reaches it: the time is the same as for one pass of all of them, but the next
	 * preset's round comes sooner, so a slow build of a later preset cannot take the time that the
	 * next one's round needs. A GPU that stays busy leaves no room in that round either, so the
	 * calibration climbs no further, and nothing builds ahead. Where builds stall, each preset builds
	 * at its switch, so nothing begins, and the climb asks for a count of the next preset's pipelines
	 * instead (`countsSwitch`).
	 */
	reread(reading: RoomReading): void {
		if (
			this.room !== 'none' ||
			this.builtAhead >= 0 ||
			!this.host.mayBuild() ||
			this.host.stalled()
		)
			return;
		this.room = 'room';
		this.roomRead = { ...reading, afterLoad: true };
		this.afterLoad = true;
		const { calibrateTo } = this.host;
		const next = QUALITY_PRESETS[presetIndex(this.host.preset) + 1];
		if (next && calibrateTo && presetIndex(next) <= presetIndex(calibrateTo))
			this.queuePass([next]);
	}

	/**
	 * Builds the other presets ahead once more, for a game's own call to calibrate during play: the
	 * content that it loaded before the call can need pipelines that no build ahead saw. Where the
	 * builds never began, the reading of the room comes first, as at the start.
	 */
	rebuild(): void {
		if (this.room === undefined) {
			this.start();
			return;
		}
		if (!this.builds()) return;
		this.again = false;
		this.queueProbes();
	}

	/**
	 * Queues one frame for each other preset that the calibration can try: the lighter ones that a
	 * step down tries, nearest first, then the heavier ones up to the calibration's ceiling. The
	 * core keeps the sky tiers that those presets draw until the calibration ends. Once a frame
	 * stalled while pipelines built ahead, in this start or, as the page stored it, an earlier one,
	 * each frame builds nothing and counts the pipelines that its preset's switch builds: where
	 * builds stall, as WebKit's do, each preset builds at its switch, and the calibration needs to
	 * know how long. A frame that builds ahead draws nothing, so it lists only the pipelines that no
	 * frame created before it. The heavier presets then come first, nearest first, as the climb
	 * reaches them: a pipeline that several of them share counts for the one whose switch builds
	 * it, and a step down needs no count.
	 */
	private queueProbes(): void {
		const { calibrateTo } = this.host;
		if (calibrateTo === undefined) return;
		const from = presetIndex(this.host.preset);
		const lighter: number[] = [];
		const heavier: number[] = [];
		for (let k = from - 1; k >= 0; k--) lighter.push(k);
		for (let k = from + 1; k <= presetIndex(calibrateTo); k++) heavier.push(k);
		const order = this.host.stalled() ? [...heavier, ...lighter] : [...lighter, ...heavier];
		this.queuePass(order.map((k) => QUALITY_PRESETS[k] as QualityPreset));
	}

	/**
	 * Queues a pass of builds ahead of `presets`, in that order, with a second frame for each where
	 * an add-on hosts its own passes and builds run behind the frames.
	 */
	queuePass(presets: readonly QualityPreset[]): void {
		for (const preset of presets) {
			const probe = { preset, settings: this.host.stepSettings(preset) };
			this.probes.push(probe);
			if (this.host.addonPasses() && !this.host.stalled()) this.probes.push(probe);
		}
		this.prebuilding = this.probes.length > 0;
		if (this.prebuilding) {
			this.keepSkyTiers(true);
			Atomics.store(this.host.slots, Slot.BuildingAhead, 1);
		}
	}

	/**
	 * Lets the core drop the sky tiers of the other presets, and stops any pass left: the calibration
	 * has ended.
	 */
	end(): void {
		this.keepSkyTiers(false);
		this.again = false;
		if (this.probes.length === 0 && !this.prebuilding) return;
		this.probes.length = 0;
		this.prebuilding = false;
		this.passPresets.clear();
		this.host.buildAhead(undefined);
		Atomics.store(this.host.slots, Slot.BuildingAhead, 0);
	}

	/** Tells the core whether to keep the GPU objects of the sky tiers in frames that skip them. */
	private keepSkyTiers(keep: boolean): void {
		if (this.keepsSkyTiers === keep) return;
		this.keepsSkyTiers = keep;
		this.host.glue.setKeepSkyTiers(keep);
	}

	/**
	 * Queues one more pass of builds ahead while the calibration waits to measure, when frames of
	 * the preset that runs started pipeline builds after the last pass was built: they met content
	 * that the pass did not see, which the other presets draw with their own pipelines. The core
	 * keeps the pipelines of the passes before, so a pass that meets nothing new builds nothing,
	 * and the passes end.
	 */
	met(): void {
		if (
			this.prebuilding ||
			this.builtAhead < 0 ||
			Atomics.load(this.host.slots, Slot.PipelinesStarted) === this.builtAhead ||
			!this.builds()
		)
			return;
		this.queueProbes();
	}

	/**
	 * Applies the settings of the next preset whose pipelines this frame builds ahead, and returns
	 * true when the frame does so: it then draws nothing. A frame whose GPU pick waits must draw, so
	 * the build waits for the next frame. `built` is the newest frame whose pipelines are built. A
	 * scene whose calibration waits for the work that the sketch named gets its second pass once
	 * that work and every full texture have arrived: the core keeps the pipelines of the first
	 * pass, so this one builds only those of what arrived since.
	 */
	take(built: number): boolean {
		const { slots } = this.host;
		if (this.room === 'reading') this.readRoom();
		if (this.prebuilding && this.probes.length === 0 && frameReached(built, this.probeFrame)) {
			this.prebuilding = false;
			Atomics.store(slots, Slot.BuildingAhead, 2);
			this.builtAhead = Atomics.load(slots, Slot.PipelinesStarted);
			for (const preset of this.passPresets) this.aheadCovered.set(preset, this.builtAhead);
			this.passPresets.clear();
		}
		// A preset that the player or the sketch picks leaves no calibration to switch.
		if (this.host.picked && !this.prebuilding) this.keepSkyTiers(false);
		if (this.again && !this.prebuilding && this.host.grown()) {
			this.again = false;
			this.queueProbes();
		}
		const probe = this.probes[0];
		if (!probe || this.host.glue.pickWaiting() !== 0 || this.awaitsGap()) return false;
		this.countHeld();
		this.probes.shift();
		this.passPresets.add(probe.preset);
		// From a stall on, the thread that draws holds what the frame asks for, so the frame counts
		// the pipelines of its preset's switch.
		this.heldFrame = this.host.stalled() ? probe.preset : undefined;
		this.probePreset = probe.preset;
		this.host.buildAhead(probe.preset);
		this.apply(probe.settings, probe.preset);
		return true;
	}

	/**
	 * Notes that `frame`, which built the preset of the last `take` ahead, has recorded. The add-on
	 * features take the preset that runs again once no frame builds ahead.
	 */
	recorded(frame: number): void {
		this.probeFrame = frame;
		this.aheadFrames.set(this.probePreset as QualityPreset, frame);
		if (this.probes.length === 0) this.host.buildAhead(undefined);
	}

	/**
	 * True while the builds ahead of `preset` run: a frame that builds it ahead waits to record,
	 * the thread that draws has not yet taken the frame after the last one, or a pipeline that the
	 * preset's frames building ahead created or drew with still builds. The thread publishes the
	 * builds that still run before it takes a frame, and creates a frame's pipelines as it draws
	 * it, so only once it took the next frame does what it published hold the last one's builds.
	 * The builds of the scene's own content and of the other presets do not count, apart from a
	 * pipeline that the preset shares with them. A pipeline that started after the preset's last
	 * pass, before the calibration began to wait for the switch to it, shows content that the pass
	 * did not see, as a part that arrived during a trial, so one more pass of the preset builds
	 * what that content needs. Content that starts during the wait builds at the switch, as the
	 * scene's own content does, so a scene that streams on cannot hold every switch.
	 */
	buildsAheadOf(preset: QualityPreset): boolean {
		if (this.probes.some((probe) => probe.preset === preset)) return true;
		const frame = this.aheadFrames.get(preset);
		if (frame === undefined) {
			// After a reading of the room after the load, a heavier preset builds ahead once the climb
			// reaches it, after the pass before it has ended.
			if (!this.afterLoad || presetIndex(preset) <= presetIndex(this.host.preset)) return false;
			if (!this.prebuilding) this.queuePass([preset]);
			return true;
		}
		const { slots } = this.host;
		let waitFrom = this.aheadWaitFrom.get(preset);
		if (waitFrom === undefined) {
			waitFrom = Atomics.load(slots, Slot.PipelinesStarted);
			this.aheadWaitFrom.set(preset, waitFrom);
		}
		if (!this.prebuilding && (this.aheadCovered.get(preset) ?? -1) < waitFrom) {
			this.queuePass([preset]);
			return true;
		}
		return (
			!frameReached(Atomics.load(slots, Slot.FramesTaken), nextFrame(frame)) ||
			(Atomics.load(slots, Slot.AheadWaiting) & (1 << presetIndex(preset))) !== 0
		);
	}

	/**
	 * True while the thread that draws has not yet drawn the frame after the last frame that built
	 * ahead. A build that holds the frames back shows in the gap before that frame, so one frame
	 * builds ahead at a time, and from a stall on, the thread that draws holds the builds that the
	 * frames still queued ask for. The thread counts the frame taken before it draws it, so the wait
	 * lasts until it takes the frame after that one.
	 */
	private awaitsGap(): boolean {
		if (this.probeFrame === 0) return false;
		const taken = Atomics.load(this.host.slots, Slot.FramesTaken);
		return !frameReached(taken, nextFrame(nextFrame(this.probeFrame)));
	}

	/**
	 * Adds the count of the last held frame to its preset's, once that frame drew: the pipelines
	 * that it asked for that are not built. A frame that builds ahead draws nothing, so it lists
	 * only the pipelines that do not exist yet, and a later pass of the same preset lists only those
	 * of the work that arrived since.
	 */
	private countHeld(): void {
		const preset = this.heldFrame;
		if (!preset || this.awaitsGap()) return;
		this.heldFrame = undefined;
		this.heldPipelines.set(
			preset,
			(this.heldPipelines.get(preset) ?? 0) +
				Atomics.load(this.host.slots, Slot.PipelinesHeldAhead),
		);
	}

	/**
	 * The pipelines that the switch to `preset` builds, where a frame of that preset counted them
	 * under a stall's hold, or undefined where none did.
	 */
	switchPipelines(preset: QualityPreset): number | undefined {
		this.countHeld();
		return this.heldPipelines.get(preset);
	}

	/**
	 * True while the count of `switchPipelines` for `preset` is still to come. Where builds stall
	 * and no frame of that preset ran, as after a reading of the room during the load that found
	 * none, the call queues one that counts the pipelines and builds nothing.
	 */
	countsSwitch(preset: QualityPreset): boolean {
		this.countHeld();
		if (this.heldFrame === preset || this.probes.some((probe) => probe.preset === preset))
			return true;
		if (this.aheadFrames.has(preset) || !this.host.stalled() || !this.host.mayBuild()) return false;
		this.queuePass([preset]);
		return true;
	}

	/**
	 * Gives the core, for one frame, the settings of another preset that decide which targets and
	 * pipelines a frame makes, as a calibration's switch with the governor off applies them. The
	 * render scale, the levels' thresholds and the texture settings stay as they run, so the frame
	 * loads nothing that the scene does not load already. The anti-aliasing mode is the one that
	 * the preset would draw with at its switch.
	 */
	private apply(settings: QualitySettings, preset: QualityPreset): void {
		const { host } = this;
		const { glue } = host;
		const values = host.prepare(settings, preset);
		values[0] = settings.shadowCascadeBlend;
		values[1] = STILL_SHADOW_LIMIT_MIB[preset];
		const screenLight = host.screenLight();
		if (
			glue.setDepthPrepass(settings.depthPrepass) !== 0 ||
			glue.setShadowQuality(
				settings.shadowFilter,
				settings.farCascadeInterval,
				settings.followMovingCasters,
				settings.softShadowSamples,
				settings.keepStillShadows,
			) !== 0 ||
			glue.setBloomChain(settings.bloomSize, 0) !== 0 ||
			glue.setAoScale(Math.round(settings.aoScale * FULL_SCALE)) !== 0 ||
			glue.setSsrQuality(Math.round(settings.ssrScale * FULL_SCALE), settings.ssrSteps) !== 0 ||
			glue.setBounceRays(screenLight ? settings.bounceRays : 0) !== 0 ||
			glue.setContactSteps(screenLight ? settings.contactShadowSteps : 0) !== 0 ||
			glue.setDofTaps(settings.dofSamples) !== 0 ||
			glue.setMotionBlurSamples(settings.motionBlurSamples) !== 0 ||
			glue.setSubsurfaceTaps(settings.subsurfaceSamples) !== 0 ||
			glue.setExposureMeter(EXPOSURE_METERS[settings.exposureMeter]) !== 0 ||
			glue.setFogSlices(settings.fogSlices) !== 0 ||
			glue.setFogHalvings(0) !== 0 ||
			host.setReflectionScale(settings.reflectionScale) !== 0 ||
			glue.setProbeSize(settings.probeSize) !== 0 ||
			glue.setAreaLightCap(settings.areaLights) !== 0 ||
			glue.setLightFit(settings.lightFit ? 1 : 0) !== 0 ||
			host.setLevelQuality(settings.lodFade) !== 0 ||
			glue.setPhysicalSky(settings.physicalSky) !== 0 ||
			glue.setCloudSteps(settings.cloudSteps) !== 0 ||
			glue.setParallax(settings.parallax) !== 0 ||
			glue.setMomentTransparency(settings.momentTransparency) !== 0 ||
			glue.setSoftParticles(settings.softParticles) !== 0
		)
			host.refused();
	}
}
