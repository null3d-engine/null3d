// The sketch's quality API, `ctx.quality`: the preset that the engine runs, the settings in use,
// changes to them, and a notice when they change. The page chooses the preset and gives the
// settings their first values. A change of a setting that can change during play applies from the
// next frame on. A change of preset, or of a setting fixed while a preset runs, restarts the
// preset: the first frame after it waits for its new pipelines, as the first frame of the engine
// does, and the change resolves once the thread that draws has taken that frame. The settings fixed
// when the engine starts keep their values, as the page's options do. A setting that the sketch
// chose itself keeps its value when the engine's calibration changes the preset. A sketch's own
// systems register budgets, whose scale the frame-budget governor lowers with its other steps.

import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import { budgetScale, budgetSteps } from '../quality/budget';
import type { CalibrationTiming, KnownSwitches, PresetCheck } from '../quality/check';
import {
	BUILD_AHEAD,
	type BuildAhead,
	checkSettings,
	type DeviceCaps,
	defaultMinPixelRatio,
	heldSettings,
	holdLimits,
	LIMIT_SETTINGS,
	LIVE_SETTINGS,
	type LimitSetting,
	presetArgument,
	presetIndex,
	presetLimit,
	presetSettings,
	type QualityPreset,
	type QualitySettingName,
	type QualitySettings,
	type RaisedLimits,
	startValues,
} from '../quality/presets';
import type { TextureMemory } from '../scene/textures';
import type { Tier } from '../shared/tier';

/** The preset and the settings that the page starts a sketch with. */
export interface QualityStart extends DeviceCaps {
	preset: QualityPreset;
	settings: QualitySettings;
	/** The settings that the page's options give, which every preset keeps. */
	options: Partial<QualitySettings>;
	/**
	 * For a start in the lowest quality tier: the settings that the page's options give without the
	 * tier's own, which every preset keeps once the tier has ended.
	 */
	optionsAfterTier?: Partial<QualitySettings>;
	/** The GPU path's highest preset, which caps the presets that `setPreset` gets. */
	highest: QualityPreset;
	/**
	 * True where the engine alone chose a start in the lowest quality tier, as on a small tablet. A
	 * sketch that keeps the tier out then starts outside it. A start after crashes, or one that the
	 * page's switch asked for, stays in the tier.
	 */
	lowestYields?: boolean;
	/**
	 * True when the engine keeps its copy of each texture's texels after their upload, so a map
	 * comes back after the GPU is lost, at the cost of one more copy of each image in memory. The
	 * page turns it on for phones and tablets, and a page option can turn it off (D-164).
	 */
	keepCopies?: boolean;
	/**
	 * Who chose the preset: a name that the page gave or the player picked, or `'auto'` for the
	 * engine. Without it, the engine did.
	 */
	choice?: QualityPreset | 'auto';
	/**
	 * The preset that the engine runs without a choice of the page or the player: the stored result
	 * of its measurement, or the device's own. Without it, the preset that starts.
	 */
	automatic?: QualityPreset;
	/**
	 * True when the engine, not the page, chose MSAA for a phone or tablet: Low then draws with FXAA
	 * once the frame copies its scene in the middle (D-498).
	 */
	msaaUntilSceneCopy?: boolean;
	/**
	 * The heaviest preset that the calibration tries, on a start that calibrates. Without it, the
	 * start calibrates nothing.
	 */
	calibrateTo?: QualityPreset;
	/** The stored calibration whose result this start runs, where the start calibrates nothing. */
	calibrated?: PresetCheck;
	/**
	 * The render scale, in thousandths, that play settled at in an earlier start of the same result
	 * (`Governor.settledScale`). This start's play begins there where the measurement asks for less.
	 */
	settledScale?: number;
	/** The longest that a start waits for the scene to settle before it calibrates, in ms. */
	calibrationLoadMs?: number;
	/**
	 * The unfinished calibration of an earlier start that this start's calibration goes on from, as
	 * the store plans it: one whose time ended after its preset held. The start runs that preset.
	 */
	calibrationResumes?: PresetCheck;
	/** What the stored calibrations know of the switches, which a start that calibrates builds by. */
	calibrationSwitches?: KnownSwitches;
	/**
	 * How long play must keep lasting headroom at the stored preset before the next start calibrates
	 * again, in ms. Without it, play watches for none.
	 */
	roomMs?: number;
	/**
	 * The calibration's times, where a test shortens them so it covers the same rules without the
	 * wait. The engine leaves it out, and the calibration's constants apply.
	 */
	checkTiming?: Partial<CalibrationTiming>;
	/**
	 * True when the page started in the lowest quality tier, through its start switch. The
	 * governor then gives the tier's settings back when the frames have room for its window.
	 */
	lowest?: boolean;
	/**
	 * True when the start in the lowest quality tier follows starts that crashed the tab. The tier's
	 * small picture then wins over the settings' `minPixelRatio` until the tier ends.
	 */
	afterCrashes?: boolean;
	/**
	 * False when the page's `?tier=off` switch keeps the governor out of the lowest tier, so a
	 * test measures the presets alone. True or absent lets it enter when frames still miss.
	 */
	lowestAllowed?: boolean;
	/**
	 * The GPU path whose preset values apply, which WebGL2 overrides for some settings, such as its
	 * depth prepass. `setPreset` keeps those values, so a change inside one start does not lose them.
	 */
	tier?: Tier;
}

/** The texture memory of a sketch quality without textures, as tests make it. */
const NO_TEXTURE_MEMORY: TextureMemory = {
	bytes: 0,
	budgetBytes: 0,
	droppedLevels: 0,
	droppedTextures: 0,
};

/**
 * What the page learns after each change: the preset, the settings, and the check's result.
 * `checked` marks the one update that ends the calibration, which carries the check's result
 * when it measured one. Each lowering by the check carries the check's rounds so far, without
 * `checked`, so the page keeps them should the check never end.
 */
export interface QualityUpdate {
	preset: QualityPreset;
	settings: QualitySettings;
	check?: PresetCheck;
	checked?: true;
	/**
	 * What the sketch asked for with `setPreset`, where it did. The page keeps a preset for the
	 * sketch's next start, as the visitor's own choice, and forgets that choice with `'auto'`.
	 */
	choice?: QualityPreset | 'auto';
	/** True in the one update that tells of lasting headroom at the preset that the engine chose. */
	room?: true;
	/** The render scale that play settled at, in thousandths, in the one update that tells of it. */
	settledScale?: number;
}

/**
 * Applies a change on the sketch's thread and tells the page of it. `changed` names the settings
 * that took new values.
 */
export type ApplyQuality = (update: QualityUpdate, changed: readonly QualitySettingName[]) => void;

/**
 * What the frame-budget governor has lowered, in `quality.governor`. It lowers a sketch's budgets
 * and the render scale in turn, a budget's step first, which `quality.renderScale` reports, then
 * the settings here, and last the volumetric fog's slices, which have no member here. The
 * `governor` setting turns it on: by default it is on for phones and tablets, and off for desktops.
 *
 * @category api/quality
 */
export interface QualityGovernor {
	/**
	 * The steps past the render scale that the governor has taken: 0 while every setting applies as
	 * set. The steps of the levels of detail and of the volumetric fog count too. Each step lowers the frame's cost after the render scale has reached
	 * `minRenderScale`, so a sketch can lighten its own work too, such as its particles.
	 */
	readonly steps: number;
	/**
	 * How often each far shadow cascade draws now: `settings.farCascadeInterval`, or up to twice as
	 * long for each of the governor's steps, at most every 8th frame. While
	 * `settings.followMovingCasters` is false, the governor takes no such step.
	 */
	readonly farCascadeInterval: number;
	/**
	 * The shadow filter that shadows draw with now: `settings.shadowFilter`, or 3 after the last of
	 * the shadow steps.
	 */
	readonly shadowFilter: 1 | 3 | 5;
	/**
	 * The texels on the short side of bloom's largest level now: `settings.bloomSize`, or half as
	 * many after the governor's step that follows the shadow steps, while bloom is on. The glow keeps
	 * its size.
	 */
	readonly bloomSize: number;
	/**
	 * The size of ambient occlusion's targets now: `settings.aoScale`, or half as large after the
	 * governor's step that follows bloom's while ambient occlusion draws, and then 0 when the frames
	 * still run long, which draws none.
	 */
	readonly aoScale: number;
	/**
	 * The size of screen-space reflections' grid now: `settings.ssrScale`, or a quarter of the
	 * render size after the governor's step that follows ambient occlusion's while reflections
	 * draw.
	 */
	readonly ssrScale: number;
	/**
	 * The steps of each search for the sun's contact shadows now: `settings.contactShadowSteps`, or
	 * the fewest after the governor's step that follows the reflections' step.
	 */
	readonly contactShadowSteps: number;
	/**
	 * The frames between two updates of a far character's pose now. It is
	 * `settings.farAnimationInterval`, or up to twice as long for each of the governor's steps after
	 * the contact shadows' step, at most every 4th frame. Give it to `animator.setUpdateInterval`
	 * for the characters that the camera sees from far.
	 */
	readonly farAnimationInterval: number;
	/**
	 * True while the lowest quality tier applies: the render scale's floor has fallen to a third, or
	 * to the scale that keeps `minPixelRatio` where that is higher. Bloom is off, reflections draw at
	 * a quarter of the render size, and WebGL2 draws no depth
	 * prepass. The sun's cast shadows stay on. The governor enters the tier when the scale has held
	 * at the preset's floor through its sustained window and the frames still miss, and only where
	 * that floor is below the whole render size. It leaves the tier when the frames keep room
	 * through the window that raises a step.
	 */
	readonly lowest: boolean;
}

/**
 * A system of the sketch's own that the frame-budget governor scales, as `quality.setBudget` gets
 * it.
 *
 * @category api/quality
 */
export interface QualityBudgetOptions {
	/**
	 * The system's name, such as `'ai'` or `'particles'`. A second budget with the same name
	 * replaces the first.
	 */
	name: string;
	/**
	 * The time in ms that the system may take in each frame at full quality: a number above 0. The
	 * engine does not measure the system. It scales this time into the budget's `ms`.
	 */
	ms: number;
	/** The lowest scale that the governor gives the system, from 0 to 1. The default is 0. */
	min?: number;
	/**
	 * Called with the budget's scale when the budget is set, and again at the start of each frame
	 * after the governor moves it.
	 */
	onScale?: (scale: number) => void;
}

/**
 * A budget that `quality.setBudget` registered: the scale that the frame-budget governor gives the
 * system now.
 *
 * @category api/quality
 */
export interface QualityBudget {
	/** The system's name. */
	readonly name: string;
	/**
	 * The scale from `min` to 1 that the system runs at now: 1 at full quality. The governor lowers
	 * it in steps of 0.25 when frames take too long, and raises it again when they have time to
	 * spare.
	 */
	readonly scale: number;
	/** The time in ms that the system may take in each frame now: the budget's `ms` times `scale`. */
	readonly ms: number;
	/**
	 * Removes the budget: the governor stops lowering the system, and `onScale` is not called again.
	 * The scale keeps its last value.
	 */
	remove(): void;
}

/**
 * The quality preset and settings, as a sketch reads and changes them through `ctx.quality`.
 *
 * @category api/quality
 */
export interface Quality {
	/** The preset that the engine runs. */
	readonly preset: QualityPreset;
	/**
	 * The heaviest preset that the GPU path allows: Ultra on WebGPU and WebGL2, and Medium in
	 * WebGPU's compatibility mode. `setPreset` caps a heavier request at this one, so a page can tell
	 * which presets this device cannot run.
	 */
	readonly highest: QualityPreset;
	/**
	 * Who chose the preset, for a menu to mark: `'auto'` when the engine did, or the preset that the
	 * player picked with `setPreset` or the page named. The engine can run a lighter preset than the
	 * one picked, which `preset` gives: the GPU path caps it, and a start after a crash lowers it.
	 */
	readonly choice: QualityPreset | 'auto';
	/**
	 * The settings in use: the preset's values, with the values of the page's options and the
	 * changes that `set` made. The object always reads the settings in use, and takes no write.
	 */
	readonly settings: Readonly<QualitySettings>;
	/**
	 * The render scale that the engine draws the scene at: the part of the canvas's width and
	 * height, from `minRenderScale` to `maxRenderScale`, and never below the scale that keeps
	 * `minPixelRatio`. The engine lowers it when frames take too
	 * long and raises it again when they have time to spare. A change of the range applies to the
	 * frame being drawn. The first change below the whole canvas draws the whole canvas for a few
	 * frames more, until the engine has built the shader that scales the picture up.
	 */
	readonly renderScale: number;
	/**
	 * What the frame-budget governor has lowered below `settings`. When frames take too long, the
	 * governor lowers the render scale, then the levels of detail, the shadow settings, the effects'
	 * settings and the far characters' updates, one step at a time, in the order that the quality
	 * presets page lists. The `onChange` handlers run after each of those steps, but not after a
	 * step of the render scale. While `settings.governor` is false, as on desktops by default,
	 * and in hold mode, the frames draw with the settings as set.
	 */
	readonly governor: QualityGovernor;
	/**
	 * The GPU memory that textures take, against `settings.textureMemoryMiB`, and the mip levels
	 * that the engine dropped to stay under it. The `onChange` handlers run after the engine drops
	 * levels or asks for them again.
	 */
	readonly textureMemory: TextureMemory;
	/**
	 * Changes settings from the next frame on, and resolves at once. It takes the settings that
	 * change during play, each with a value that the setting takes, and throws E1213 for any other
	 * setting or value, or for a `minRenderScale` above `maxRenderScale`. A setting that it does not
	 * get keeps its value.
	 */
	set(settings: Partial<QualitySettings>): Promise<void>;
	/**
	 * Switches to another preset at a point that the sketch picks, such as a menu or a loading
	 * screen. Every setting takes the new preset's value, including the settings that `set`
	 * changed, apart from those that the page's options give and `gpuOcclusion`, which is fixed when
	 * the engine starts. The GPU path caps the preset, as it caps the page's choice. The promise
	 * resolves once the engine has drawn a frame at the new preset with all of its pipelines built.
	 * Until then the last frame stays on screen, and the sketch's frames wait.
	 *
	 * The browser keeps the preset as the player's pick for the next start. With `'auto'` it forgets
	 * the pick, and the engine runs the preset of its own choice: the one that it measured on this
	 * device, or the device's default before it has. Another name throws E1213.
	 */
	setPreset(preset: QualityPreset | 'auto'): Promise<void>;
	/**
	 * Calibrates the preset of a game's first run with the scene as it stands, for 6 seconds at
	 * most, or 8 after a clear miss, and resolves when it ends. Call it once a demanding view of
	 * play is on screen and before the player takes control, in a sketch whose `calibrateOnCall`
	 * option is true. The sketch goes on updating meanwhile, and `setPreset` ends it. Resolves with
	 * true when it found a preset. It resolves with false when the scene still loads after 10
	 * seconds, on a display that saves power, and when a pick ends it. It also resolves with false,
	 * at once, when there is nothing to find: the page fixes the preset, or this browser keeps a
	 * result or the player's pick.
	 */
	calibrate(): Promise<boolean>;
	/**
	 * Registers a budget for a system of the sketch's own, such as its AI or its particles, and
	 * returns it. The frame-budget governor gives every budget one scale from 0 to 1, each no lower
	 * than its `min`. When frames take too long, the governor lowers the scale by 0.25 before each
	 * step of the render scale, so the system scales down before the render scale reaches its floor.
	 * It raises the scale again in the reverse order. A budget with the name of another replaces it.
	 * Options that the call does not take throw E1213.
	 */
	setBudget(options: QualityBudgetOptions): QualityBudget;
	/**
	 * Calls `handler` at the start of the first frame after the settings change. Returns a function
	 * that removes the handler.
	 */
	onChange(handler: (quality: Quality) => void): () => void;
}

/** A registered budget, which the sketch's budgets scale. */
class Budget implements QualityBudget {
	scale = 1;
	min = 0;
	full = 0;
	onScale: ((scale: number) => void) | undefined;

	constructor(
		readonly name: string,
		private readonly budgets: GameBudgets,
	) {}

	get ms(): number {
		return this.full * this.scale;
	}

	remove(): void {
		this.budgets.remove(this);
	}
}

/**
 * The sketch's budgets for its own systems, which share the governor's steps of the budgets' scale.
 * `changes` counts each change of the steps that they allow, so the frame loop gives the governor
 * the new count. `follow` moves each budget to the governor's steps.
 */
export class GameBudgets {
	/** The governor's steps of the budgets' scale that the budgets follow now. */
	level = 0;
	/** The steps that the budgets allow: those down to the lowest of their floors. */
	steps = 0;
	/** Counts each change of `steps`. */
	changes = 0;
	private readonly budgets = new Map<string, Budget>();

	/** Registers or replaces the budget that `options` give, and calls its `onScale`. */
	set(options: QualityBudgetOptions): QualityBudget {
		const call = 'quality.setBudget()';
		if (typeof options !== 'object' || options === null)
			throw new EngineError('E1213', `${call} got ${String(options)}, which is not an object.`);
		const { name, ms, min = 0, onScale } = options;
		if (typeof name !== 'string' || name === '')
			throw new EngineError(
				'E1213',
				`${call} got the name ${typeof name === 'string' ? '""' : String(name)}, which is not a name of one character or more.`,
			);
		if (typeof ms !== 'number' || !(ms > 0) || !Number.isFinite(ms))
			throw new EngineError(
				'E1213',
				`${call} got ms ${String(ms)}, which is not a number above 0.`,
			);
		if (typeof min !== 'number' || !(min >= 0 && min <= 1))
			throw new EngineError(
				'E1213',
				`${call} got min ${String(min)}, which is not a number from 0 to 1.`,
			);
		if (onScale !== undefined && typeof onScale !== 'function')
			throw new EngineError('E1213', `${call} got an onScale that is not a function.`);
		const budget = this.budgets.get(name) ?? new Budget(name, this);
		this.budgets.set(name, budget);
		budget.full = ms;
		budget.min = min;
		budget.onScale = onScale;
		budget.scale = budgetScale(this.level, min);
		this.count();
		onScale?.(budget.scale);
		return budget;
	}

	/** Removes `budget`, unless a budget of the same name replaced it. */
	remove(budget: Budget): void {
		if (this.budgets.get(budget.name) !== budget) return;
		this.budgets.delete(budget.name);
		this.count();
	}

	/**
	 * Moves the budgets to `level`, the governor's steps of their scale, and calls the `onScale` of
	 * each whose scale changed. `report` gets each error that one throws.
	 */
	follow(level: number, report: (error: unknown) => void): void {
		this.level = level;
		for (const budget of this.budgets.values()) {
			const scale = budgetScale(level, budget.min);
			if (scale === budget.scale) continue;
			budget.scale = scale;
			try {
				budget.onScale?.(scale);
			} catch (error) {
				report(error);
			}
		}
	}

	/** Works out the steps that the budgets allow, and counts a change of them. */
	private count(): void {
		let steps = 0;
		for (const budget of this.budgets.values()) steps = Math.max(steps, budgetSteps(budget.min));
		if (steps === this.steps) return;
		this.steps = steps;
		this.changes++;
	}
}

/** True for the name of a setting that is a limit. */
function isLimit(name: string): name is LimitSetting {
	return (LIMIT_SETTINGS as readonly string[]).includes(name);
}

/**
 * The warning for a page or a sketch that asked for more than a limit of its preset. A limit that
 * `ownLimit`, the preset's with the page's raises, passes is the device's, so no preset helps there.
 */
function limitCutWarning(
	call: string,
	name: LimitSetting,
	asked: number,
	limit: number,
	ownLimit: number,
	preset: QualityPreset,
): string {
	const cut = `${call} asked for ${name} ${asked}, but the limit is ${limit} on the ${preset} preset`;
	return ownLimit === limit
		? `${cut}. The engine uses ${limit}. For a scene that needs more, the page names the 'ultra' preset or raises the limit with its raiseLimits option.`
		: `${cut} of a phone or a tablet. The engine uses ${limit}.`;
}

/**
 * A view of `values` that always reads their present values and takes no write: a write throws, as
 * on every frozen object. It is made once, so a read of it allocates nothing.
 */
function readOnlyView<T extends object>(values: T): Readonly<T> {
	const view = {};
	for (const name of Object.keys(values) as (keyof T & string)[])
		Object.defineProperty(view, name, { enumerable: true, get: () => values[name] });
	return Object.freeze(view) as Readonly<T>;
}

/**
 * The method that raises the preset's limits during play. The key is no string, so the sketch's own
 * `ctx.quality` offers no call that raises one: only a message of the page does.
 */
export const RAISE_LIMITS = Symbol('raiseLimits');

/** No change since the frame that last asked. */
export const NO_CHANGE = 0;
/** A change of settings that apply during play, which the change handlers hear of. */
export const LIVE_CHANGE = 1;
/** A change of preset, or of a setting fixed while a preset runs, whose frames wait for pipelines. */
export const RESTART_CHANGE = 2;

/**
 * The sketch's quality API. `apply` applies each change. `settle` resolves once the thread that
 * draws has taken the first frame after a restart, with all of its pipelines built. `scale` reads
 * the render scale.
 */
export class SketchQuality implements Quality {
	/** The preset and the settings in use, which only `update` changes. */
	private running: QualityPreset;
	private readonly values: QualitySettings;
	readonly [BUILD_AHEAD]: BuildAhead = { preset: undefined, hosts: new Set() };
	/** What the sketch and the engine read of `values`. A write to it cannot raise a limit. */
	readonly settings: Readonly<QualitySettings>;
	readonly handlers = new Set<(quality: Quality) => void>();
	/** The change that the next frame's handlers hear of. */
	private change = NO_CHANGE;
	/** True from a restart until the next frame records. */
	private restart = false;
	/** The settings that the sketch chose itself since the preset it last asked for. */
	private readonly owned = new Set<QualitySettingName>();
	/** The settings that the sketch chose while the lowest quality tier applied, with its values. */
	private chosenInTier: Partial<QualitySettings> = {};
	/**
	 * The settings that every preset keeps: those that the page's options give, and those fixed
	 * when the engine starts, at their start values.
	 */
	private options: Partial<QualitySettings>;
	readonly highest: QualityPreset;
	choice: QualityPreset | 'auto';
	/** The preset of the engine's own choice. */
	private automatic: QualityPreset;
	private caps: DeviceCaps;
	/** The limits that the sketch asked for, before the preset's own cut them. */
	private asked: Partial<Record<LimitSetting, number>> = {};
	/** The limits that a development build has warned of, once each. */
	private readonly warned = new Set<LimitSetting>();
	/** How many times the sketch asked for a preset, which ends a calibration that runs. */
	private requests = 0;

	readonly governor: QualityGovernor;
	/** The sketch's budgets for its own systems. */
	readonly budgets = new GameBudgets();

	/**
	 * `governor` reports the governor's steps. Without it, the settings apply as set, as in hold
	 * mode. `textureMemory` reports the textures' memory.
	 */
	constructor(
		start: QualityStart,
		private readonly apply: ApplyQuality,
		private readonly settle: () => Promise<void> = () => Promise.resolve(),
		private readonly scale: () => number = () => 1,
		governor?: QualityGovernor,
		readonly textureMemory: TextureMemory = NO_TEXTURE_MEMORY,
	) {
		this.running = start.preset;
		this.tier = start.tier;
		this.caps = start;
		this.values = this.held(start.settings, start.preset);
		this.settings = readOnlyView(this.values);
		this.options = this.withStartValues(start.options);
		this.highest = start.highest;
		this.choice = start.choice ?? 'auto';
		this.automatic = start.automatic ?? start.preset;
		if (DEV) this.warnOfCuts('createEngine()', start.options, start.preset);
		const { settings } = this;
		this.governor = governor ?? {
			steps: 0,
			get farCascadeInterval() {
				return settings.farCascadeInterval;
			},
			get shadowFilter() {
				return settings.shadowFilter;
			},
			get bloomSize() {
				return settings.bloomSize;
			},
			get aoScale() {
				return settings.aoScale;
			},
			get ssrScale() {
				return settings.ssrScale;
			},
			get contactShadowSteps() {
				return settings.contactShadowSteps;
			},
			get farAnimationInterval() {
				return settings.farAnimationInterval;
			},
			get lowest() {
				return false;
			},
		};
	}

	get preset(): QualityPreset {
		return this.running;
	}

	/** Runs the calibration of a first run, which the sketch runner gives. */
	runCalibration: () => Promise<boolean> = () => Promise.resolve(false);

	calibrate(): Promise<boolean> {
		return this.runCalibration();
	}

	get renderScale(): number {
		return this.scale();
	}

	set(settings: Partial<QualitySettings>): Promise<void> {
		checkSettings('quality.set()', settings, LIVE_SETTINGS);
		const lowest = settings.minRenderScale ?? this.settings.minRenderScale;
		const highest = settings.maxRenderScale ?? this.settings.maxRenderScale;
		// The lowest quality tier caps the render scale. A floor that the sketch sets itself wins
		// over that cap, which rises to the floor; a cap that the sketch set itself stays its own.
		const raisesCap =
			lowest > highest &&
			settings.maxRenderScale === undefined &&
			this.governor.lowest &&
			!this.owned.has('maxRenderScale');
		if (lowest > highest && !raisesCap)
			throw new EngineError(
				'E1213',
				`quality.set() would give minRenderScale ${lowest}, above maxRenderScale ${highest}. Give both in one call to change them together.`,
			);
		for (const [name, value] of Object.entries(settings)) {
			if (value === undefined) continue;
			this.owned.add(name as QualitySettingName);
			if (isLimit(name)) this.asked[name] = value as number;
			if (this.governor.lowest) Object.assign(this.chosenInTier, { [name]: value });
		}
		if (DEV) this.warnOfCuts('quality.set()', settings, this.preset);
		const next = {
			...settings,
			...(raisesCap && { maxRenderScale: lowest }),
			...this.pixelFloor(settings.maxPixelRatio),
		};
		return this.update(this.preset, next);
	}

	/**
	 * The `minPixelRatio` that follows the sketch's other choices, while neither the page nor the
	 * sketch gave one: none where the sketch set the lowest render scale itself, and otherwise the
	 * default for the pixel ratio cap `cap`, or for the cap in use.
	 */
	private pixelFloor(cap: number | undefined): Partial<QualitySettings> {
		if (this.chose('minPixelRatio')) return {};
		if (this.owned.has('minRenderScale')) return { minPixelRatio: 0 };
		if (!this.chose('maxPixelRatio') && cap === undefined) {
			const { minPixelRatio } = this.presetValues(this.preset, this.options);
			return { minPixelRatio };
		}
		const chosen = cap ?? this.settings.maxPixelRatio;
		return { minPixelRatio: defaultMinPixelRatio(this.preset, chosen, this.tier) };
	}

	/**
	 * Changes live settings for the frame-budget governor, which does not count them as the
	 * sketch's own: a preset that the sketch asks for replaces them, as it replaces those that the
	 * page's options do not give. The lowest quality tier's cuts and their return use it.
	 */
	setGoverned(settings: Partial<QualitySettings>): Promise<void> {
		return this.update(this.preset, settings);
	}

	/**
	 * Raises the limits to `raised` from the next frame on, in place of those that the page raised
	 * before. Each limit then holds what the sketch or the page asked for under it, or the whole of it.
	 */
	[RAISE_LIMITS](raised: RaisedLimits | undefined): void {
		this.caps = { ...this.caps, raised };
		const limits: Partial<QualitySettings> = {};
		for (const name of LIMIT_SETTINGS)
			limits[name] = this.asked[name] ?? this.options[name] ?? Number.POSITIVE_INFINITY;
		void this.update(this.running, limits);
	}

	/** How many times the sketch asked for a preset with `setPreset`. */
	get presetRequests(): number {
		return this.requests;
	}

	/** True once the sketch asked for a named preset, which no calibration of its start replaces. */
	get picked(): boolean {
		return this.requests > 0 && this.choice !== 'auto';
	}

	setPreset(preset: QualityPreset | 'auto'): Promise<void> {
		const wanted = presetArgument(preset);
		const named = wanted === 'auto' ? this.automatic : wanted;
		const next = presetIndex(named) > presetIndex(this.highest) ? this.highest : named;
		this.choice = wanted === 'auto' ? wanted : next;
		this.requests++;
		this.owned.clear();
		this.asked = {};
		this.chosenInTier = {};
		return this.update(next, this.presetValues(next, this.options), undefined, this.choice);
	}

	/**
	 * Counts a setting as the sketch's own choice, for a call that sets it outside `set`, such as
	 * a texture upload budget below the setting's range.
	 */
	own(name: QualitySettingName): void {
		this.owned.add(name);
	}

	/** True when the sketch chose the setting itself since the preset it last asked for. */
	owns(name: QualitySettingName): boolean {
		return this.owned.has(name);
	}

	/**
	 * The settings that the sketch chose while the lowest quality tier applied, with its values,
	 * once. The tier's cuts win over them while it applies, and its end gives them to the sketch.
	 */
	takeChosenInTier(): Partial<QualitySettings> {
		const chosen = this.chosenInTier;
		this.chosenInTier = {};
		return chosen;
	}

	/**
	 * Keeps `options` on every preset from now on, as after a start in the lowest quality tier,
	 * whose own values end with the tier.
	 */
	keepOptions(options: Partial<QualitySettings>): void {
		this.options = this.withStartValues(options);
	}

	/** `options` with the settings that are fixed when the engine starts, at their values in use. */
	private withStartValues(options: Partial<QualitySettings>): Partial<QualitySettings> {
		const kept: Record<string, unknown> = { ...options };
		for (const [name, value] of Object.entries(startValues(this.settings))) kept[name] ??= value;
		return kept as Partial<QualitySettings>;
	}

	/**
	 * True when the page's options give the setting, or the sketch chose it itself since the preset
	 * it last asked for, rather than taking the preset's value.
	 */
	chose(name: keyof QualitySettings): boolean {
		return this.options[name] !== undefined || this.owned.has(name);
	}

	/**
	 * The calibration's step to the preset `to`. The settings that the page's options give, and
	 * those that the sketch chose itself, keep their values. `check` is the check's rounds so far,
	 * which the page hears of with the new preset.
	 */
	step(check: PresetCheck | undefined, to: QualityPreset): Promise<void> {
		const done = this.update(to, this.stepSettings(to), check);
		// The add-on features follow each step at once. Before play no frame runs the change
		// handlers, and the check then measures the step with the features' passes all the same.
		for (const host of this[BUILD_AHEAD].hosts) host();
		return done;
	}

	/**
	 * The settings that a step to the preset `to` runs with: the preset's, with the values that the
	 * page's options give and those that the sketch chose itself.
	 */
	stepSettings(to: QualityPreset): QualitySettings {
		const kept: Record<string, unknown> = { ...this.options };
		const current = this.settings as unknown as Record<string, unknown>;
		for (const name of this.owned)
			kept[name] = (isLimit(name) ? this.asked[name] : undefined) ?? current[name];
		if (this.owned.has('minRenderScale')) kept.minPixelRatio ??= 0;
		return this.presetValues(to, kept as Partial<QualitySettings>);
	}

	/**
	 * Warns, once for each limit, that `call` asked for more than `preset` allows, which the engine
	 * cuts to the preset's limit.
	 */
	private warnOfCuts(call: string, wanted: Partial<QualitySettings>, preset: QualityPreset): void {
		for (const name of LIMIT_SETTINGS) {
			const value = wanted[name];
			const limit = presetLimit(name, preset, this.caps);
			if (value === undefined || value <= limit || this.warned.has(name)) continue;
			this.warned.add(name);
			const own = presetLimit(name, preset, { raised: this.caps.raised });
			console.warn(`null3D: ${limitCutWarning(call, name, value, limit, own, preset)}`);
		}
	}

	/** The settings of `preset`, with `kept`'s values, under the preset's and the device's limits. */
	private presetValues(preset: QualityPreset, kept: Partial<QualitySettings>): QualitySettings {
		return heldSettings(presetSettings(preset, kept, this.tier), kept, preset, this.caps);
	}

	/** A copy of `settings` with each limit at most what `preset` and the device allow. */
	private held<T extends Partial<QualitySettings>>(settings: T, preset: QualityPreset): T {
		return holdLimits({ ...settings }, preset, this.caps);
	}

	/**
	 * What a change gives the engine: a copy of every setting in use, with every limit cut again. So
	 * no value reaches the engine past its limit, whichever setting the change names.
	 */
	private applied(): QualitySettings {
		return this.held(this.values, this.running);
	}

	/** The GPU path whose preset values apply, from the start. */
	private readonly tier?: Tier;

	setBudget(options: QualityBudgetOptions): QualityBudget {
		return this.budgets.set(options);
	}

	onChange(handler: (quality: Quality) => void): () => void {
		this.handlers.add(handler);
		return () => this.handlers.delete(handler);
	}

	/**
	 * Gives the add-on features the settings of `preset` while the engine builds its shaders ahead,
	 * so they make the passes that it draws with; undefined gives them back the preset that runs.
	 */
	buildAhead(preset: QualityPreset | undefined): void {
		const ahead = this[BUILD_AHEAD];
		if (ahead.preset === preset) return;
		ahead.preset = preset;
		for (const host of ahead.hosts) host();
	}

	/**
	 * Tells the change handlers of a step of the governor's shadow settings, or of the texture
	 * memory budget's drops, at the next frame.
	 */
	governed(): void {
		this.change = Math.max(this.change, LIVE_CHANGE);
	}

	/**
	 * Tells the page that the calibration has ended, with the preset and the settings, and with
	 * the check's result when it measured one.
	 */
	report(check: PresetCheck | undefined): void {
		if (check?.rounds.length) this.automatic = this.preset;
		this.apply(
			{
				preset: this.preset,
				settings: this.applied(),
				...(check && { check }),
				checked: true,
			},
			[],
		);
	}

	/**
	 * The change since the frame that last asked, once, for the handlers of a frame that runs the
	 * sketch: `NO_CHANGE`, `LIVE_CHANGE` or `RESTART_CHANGE`.
	 */
	takeChange(): number {
		const change = this.change;
		this.change = NO_CHANGE;
		return change;
	}

	/** True once after a restart, for the first frame that records after it. */
	takeRestart(): boolean {
		const restart = this.restart;
		this.restart = false;
		return restart;
	}

	/**
	 * Moves to `preset` with the values in `settings`, and applies the settings that change. A new
	 * preset, or a new value of a setting that is not live, restarts the preset. `check` goes to
	 * the page with the change. Every change after the start comes through here, so here the
	 * preset's limits cut the values, whoever asks: the sketch, the governor, the lowest tier's end
	 * or the calibration.
	 */
	private update(
		preset: QualityPreset,
		settings: Partial<QualitySettings>,
		check?: PresetCheck,
		choice?: QualityPreset | 'auto',
	): Promise<void> {
		const current = this.values as unknown as Record<string, unknown>;
		const changed: QualitySettingName[] = [];
		let restart = preset !== this.preset;
		for (const [name, value] of Object.entries(this.held(settings, preset))) {
			if (value === undefined || current[name] === value) continue;
			current[name] = value;
			changed.push(name as QualitySettingName);
			if (!LIVE_SETTINGS.includes(name as QualitySettingName)) restart = true;
		}
		if (!restart && changed.length === 0) {
			// A pick of the preset that already runs changes no setting, but it is still the
			// visitor's choice, which the page keeps for the next start.
			if (choice !== undefined) this.apply({ preset, settings: this.applied(), choice }, []);
			return Promise.resolve();
		}
		this.running = preset;
		this.change = restart ? RESTART_CHANGE : Math.max(this.change, LIVE_CHANGE);
		if (restart) this.restart = true;
		this.apply(
			{
				preset,
				settings: this.applied(),
				...(check && { check }),
				...(choice !== undefined && { choice }),
			},
			changed,
		);
		return restart ? this.settle() : Promise.resolve();
	}
}
