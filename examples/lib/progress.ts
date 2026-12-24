// The loading progress that a scene posts to the page's loading overlay, and the models that the
// overlay keeps: the overall figure of its main bar, the phase of each lane that runs beside it,
// and the percentage each counted phase shows. A scene that loads files posts the bytes that have
// arrived, against the bytes that the files announced. A scene that builds without files names the
// phase it is in, and the overlay holds its bar moving while it waits. `examples/lib/run.ts` draws
// all of them, with the engine's own start stages in the engine's lane.
import type { SketchContext, StartupProgress } from '@null3d/engine';

/** The message that the page sends the sketch once the loading overlay opens on the scene. */
export const OPENED_MESSAGE = 'opened';

/** The start data of a page whose loading overlay covers the scene until it opens. */
export interface CoveredData {
	covered?: boolean;
}

/** How long after the first frame a scene may take to settle, in milliseconds, without a warning. */
const SETTLE_WARNING = 30_000;

/**
 * Warns in the console when a scene has not settled some time after its first frame. The overlay
 * stays past it, so no viewer sees a scene that still loads. Call the result when the wait ends.
 */
export function warnUnsettled(): () => void {
	const warning = setTimeout(() => {
		console.warn(
			`The scene did not settle within ${SETTLE_WARNING / 1000} s of its first frame, so the loading overlay still covers it. A load, an upload, a pipeline build or work named with ctx.engine.settleAfter still runs.`,
		);
	}, SETTLE_WARNING);
	return () => clearTimeout(warning);
}

/**
 * The codes that `engine.settled` rejects with while the engine draws on: a texture stall, and work
 * that the sketch named and that failed.
 */
const DRAWS_ON_CODES: readonly (string | undefined)[] = ['E1109', 'E1448'];
/** The code that `engine.settled` rejects with for a stop that no failure caused. */
const STOP_CODE = 'E1420';

/**
 * What the loading overlay does when `engine.settled` rejects with the error code `code`, given
 * whether the first frame has drawn. A texture that stalls for engine memory, or named work that
 * fails, leaves the engine drawing though the scene misses a part, so the overlay shows the scene
 * once it has a first frame. A stop that no failure caused is the page's own, and a failure before
 * the first frame shows through the first frame's own handler, so the overlay ignores both. A
 * failure after the first frame stops a drawn scene, so the overlay comes back to say why.
 */
export function settleFailure(
	code: string | undefined,
	firstFrame: boolean,
): 'show' | 'ignore' | 'fail' {
	if (DRAWS_ON_CODES.includes(code)) return 'show';
	if (code === STOP_CODE || !firstFrame) return 'ignore';
	return 'fail';
}

/** What a loading bar shows for one phase of a start. */
export interface LoadPhase {
	/** Names the work that the figures measure. A new key starts a new measure. */
	key: string;
	/** The line that names what is happening. */
	text: string;
	/** A second line with the count, such as the bytes of a total. */
	detail?: string;
	/** How far the phase has gone, from 0 to 1, when its work is counted. */
	value?: number;
}

/**
 * The lane that a phase belongs to. The engine's own start, the scene's file downloads and the
 * scene's own build run side by side, so each keeps a phase of its own: a new engine stage ends the
 * engine's previous phase without hiding the downloads, and a scene milestone does not hide the
 * bytes bar that runs beside it.
 */
export type LoadLane = 'engine' | 'files' | 'scene';

/** The order in which the overlay draws the lanes, the engine's first. */
export const LOAD_LANES: readonly LoadLane[] = ['engine', 'files', 'scene'];

/**
 * The phases that the loading overlay shows under its main bar. Each lane holds one phase at a
 * time: a phase appears when its work begins and gives way when the next phase of its lane begins,
 * and a counted phase that reaches its whole leaves at once, so a finished phase never keeps a bar.
 */
export class LoadPhases {
	private readonly lanes: Record<LoadLane, LoadPhase | undefined> = {
		engine: undefined,
		files: undefined,
		scene: undefined,
	};

	/**
	 * Shows the phase in its lane, replacing the phase that ran there before it. A counted phase
	 * that has reached its whole is over, so its lane holds no phase.
	 */
	show(lane: LoadLane, phase: LoadPhase): void {
		this.lanes[lane] = phase.value === undefined || shareOf(phase.value) < 1 ? phase : undefined;
	}

	/** Ends the lane's phase, when its work is over and the next phase has not begun. */
	clear(lane: LoadLane): void {
		this.lanes[lane] = undefined;
	}

	/** The phases to draw, in lane order, with the lane that holds each. */
	list(): { lane: LoadLane; phase: LoadPhase }[] {
		const shown: { lane: LoadLane; phase: LoadPhase }[] = [];
		for (const lane of LOAD_LANES) {
			const phase = this.lanes[lane];
			if (phase) shown.push({ lane, phase });
		}
		return shown;
	}
}

/** The share of the main bar that the engine's own download fills. */
const ENGINE_SHARE = 0.2;
/** The share at which the scene's file downloads begin and end. */
const FILES_FROM = 0.35;
const FILES_TO = 0.8;
/** The share at which the scene's counted build begins and ends. */
const BUILD_FROM = 0.8;
const BUILD_TO = 0.98;
/** The most of a stretch that the bar shows before the work that ends it is done. */
const ALMOST = 0.99;
/** How long an uncounted stretch of work eases toward its ceiling, in ms. */
const EASE_TAU = 2600;
/**
 * The share of the main bar that the start fills up to the first frame. The work that the scene
 * does after its first frame fills the rest, so the bar reaches a whole only once the scene has
 * settled.
 */
export const FIRST_FRAME_SHARE = 0.7;
/** The part of the stretch after the first frame that the scene's counted work fills. */
const COUNTED_AFTER = 0.85;

/** A share kept inside the range that a bar can show. */
function shareOf(value: number): number {
	return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/**
 * One stretch of a bar, from 0 to 1. Counted work raises a floor that the stretch never falls
 * below. Work without a count eases toward a ceiling as time passes, so the bar keeps moving while
 * the work goes on. The stretch holds below a whole until `finish`.
 */
class EasedShare {
	private floor = 0;
	private from = 0;
	private ceiling = 0;
	private at = 0;
	private easing = false;

	/** The share that the stretch shows at `now`, from 0 to 1. */
	value(now: number): number {
		if (!this.easing) return this.floor;
		const eased = 1 - Math.exp(-(now - this.at) / EASE_TAU);
		return Math.min(ALMOST, Math.max(this.floor, this.from + (this.ceiling - this.from) * eased));
	}

	/** True while uncounted work still has a part of the stretch to ease through. */
	moving(now: number): boolean {
		return this.easing && this.value(now) < this.ceiling - 0.005;
	}

	/** The work is done: a whole stretch. */
	finish(): void {
		this.floor = 1;
		this.easing = false;
	}

	/** Raises the floor that counted work sets, which the stretch never falls below. */
	raise(share: number): void {
		const next = Math.min(ALMOST, Math.max(0, share));
		if (next <= this.floor) return;
		this.floor = next;
		if (this.easing && this.floor >= this.ceiling) this.easing = false;
	}

	/**
	 * Moves the ceiling `step` past the furthest that the stretch shows or eases toward, up to
	 * `limit`, so each new part of uncounted work gains some of the stretch.
	 */
	easeOn(step: number, limit: number, now: number): void {
		const current = Math.max(this.floor, this.value(now), this.ceiling);
		this.easeTo(Math.min(limit, current + step), now);
	}

	/** Starts a part of uncounted work that eases from where the stretch is toward `ceiling`. */
	easeTo(ceiling: number, now: number): void {
		const current = Math.max(this.floor, this.value(now));
		const next = Math.min(ALMOST, Math.max(ceiling, current));
		// A part that already eases at least this far keeps its course.
		if (this.easing && next <= this.ceiling) return;
		this.from = current;
		this.ceiling = next;
		this.at = now;
		this.easing = next - current > 0.005;
	}
}

/**
 * The overall progress of a start, as the overlay's main bar shows it. The start up to the first
 * frame fills the first part of the bar: its countable stretches — the engine's download, the
 * scene's files and the scene's build — fill fixed parts of it, and the stretches without a count,
 * such as the engine starting and the workers starting, ease toward a mark as time passes. The
 * work after the first frame fills the rest: the share of it that the scene counts, such as its
 * later textures and its growth, and an easing stretch where it counts none. The bar reaches a
 * whole only once the scene has settled.
 */
export class StartMeter {
	private readonly start = new EasedShare();
	private readonly after = new EasedShare();
	private drawn = false;
	private settled = false;

	/**
	 * The share that the main bar shows at `now`, from 0 to 1. It stays below a whole bar in whole
	 * percent until the scene has settled.
	 */
	value(now = performance.now()): number {
		if (this.settled) return 1;
		if (!this.drawn) return FIRST_FRAME_SHARE * this.start.value(now);
		return Math.min(ALMOST, FIRST_FRAME_SHARE + (1 - FIRST_FRAME_SHARE) * this.after.value(now));
	}

	/** True while uncounted work still has a stretch of bar to ease through. */
	moving(now = performance.now()): boolean {
		return this.drawn ? this.after.moving(now) : this.start.moving(now);
	}

	/** The overlay is up and the page begins its start. */
	begin(now = performance.now()): void {
		this.start.easeTo(0.1, now);
	}

	/**
	 * The engine's download reached `share` of its bytes, or reports no total, which eases toward
	 * the share that the download fills.
	 */
	engine(share: number | undefined, now = performance.now()): void {
		if (share === undefined || !Number.isFinite(share)) this.start.easeTo(ENGINE_SHARE, now);
		else this.start.raise(ENGINE_SHARE * shareOf(share));
	}

	/** The engine waits for the memory that its core needs. */
	waitForMemory(now = performance.now()): void {
		this.start.easeTo(0.32, now);
	}

	/** The engine's core starts, which it reports no count of. */
	core(now = performance.now()): void {
		this.start.easeTo(0.45, now);
	}

	/** The engine's workers start, which it reports no count of. */
	workers(now = performance.now()): void {
		this.start.easeTo(0.6, now);
	}

	/**
	 * The scene's file downloads reached `share` of their bytes. A completed count leaves the bar
	 * easing through the build that follows, which reports no count of its own.
	 */
	files(share: number, now = performance.now()): void {
		this.start.raise(FILES_FROM + (FILES_TO - FILES_FROM) * shareOf(share));
		if (share >= 1) this.start.easeTo(0.9, now);
	}

	/** A scene phase begins that reports no count, so the bar eases through it. */
	scene(now = performance.now()): void {
		this.start.easeOn(0.08, 0.92, now);
	}

	/** The scene's counted build reached `share` of its work. A completed build eases toward the frame. */
	build(share: number, now = performance.now()): void {
		this.start.raise(BUILD_FROM + (BUILD_TO - BUILD_FROM) * shareOf(share));
		if (share >= 1) this.start.easeTo(ALMOST, now);
	}

	/**
	 * The first frame is drawn: the start's part of the bar is whole, and the work after the frame
	 * eases through the rest until the scene counts it or settles.
	 */
	frameDrawn(now = performance.now()): void {
		if (this.drawn) return;
		this.start.finish();
		this.drawn = true;
		this.after.easeTo(0.6, now);
	}

	/**
	 * The work after the first frame that the scene counts reached `share` of its whole. It fills
	 * most of the stretch, and the uncounted work that ends the settle, such as the last uploads
	 * and pipelines, eases through the rest.
	 */
	settling(share: number, now = performance.now()): void {
		this.after.raise(COUNTED_AFTER * shareOf(share));
		if (share >= 1) this.after.easeTo(ALMOST, now);
	}

	/** The scene has settled: a whole bar. */
	finish(): void {
		this.start.finish();
		this.after.finish();
		this.drawn = true;
		this.settled = true;
	}
}

/**
 * The figures that a phase's bar shows, rounded to whole percent and never below the last of the
 * same phase. A scene's total grows as it starts more files, so a fraction taken from the bytes so
 * far can fall while the work goes on; the bar's percentage holds instead. A new phase starts a
 * measure of its own.
 */
export class LoadMeter {
	private key = '';
	private percent = -1;

	/** The phase's figures as its bar shows them. */
	show(phase: LoadPhase): LoadPhase {
		if (phase.key !== this.key) {
			this.key = phase.key;
			this.percent = -1;
		}
		if (phase.value === undefined || !Number.isFinite(phase.value))
			return { ...phase, value: undefined };
		// The percent rounds down, so a measure shows 100 only once it is whole. A tiny margin keeps
		// a share such as 0.29, which floating point holds just below, at its own percent.
		const percent = Math.floor(Math.min(1, Math.max(0, phase.value)) * 100 + 1e-9);
		// A measure that reached its whole is over, so a figure below it under the same label is a
		// new measure, as a later file starts after the first ones have arrived.
		if (this.percent >= 100 && percent < 100) this.percent = -1;
		this.percent = Math.max(this.percent, percent);
		return { ...phase, value: this.percent / 100 };
	}
}

/**
 * Tells the page's loading overlay how many of the scene's file bytes have arrived. The total is
 * the length of each response that announced one, so it grows as the scene starts more files. A
 * response with no length adds its bytes to what arrived but to no total, so a scene of such files
 * posts a count without a fraction, and the card holds its bar moving.
 */
export function reportLoading(ctx: SketchContext): void {
	ctx.assets.onProgress((loaded, total) => {
		const expected = Math.max(total, loaded);
		const message: { text: string; detail: string; kind: 'files'; value?: number } = {
			text: 'Downloading scene files',
			// The downloads run beside the scene's own milestones, so the overlay keeps their bar in
			// a lane of its own while the scene names what it is building.
			kind: 'files',
			detail:
				total > 0 ? `${bytesOf(loaded)} of ${bytesOf(expected)}` : `${bytesOf(loaded)} so far`,
		};
		if (total > 0) message.value = loaded / expected;
		ctx.page.post('loading', message);
	});
}

/** A byte count as a loading card shows it. */
export function bytesOf(count: number): string {
	if (count < 1024) return `${count} B`;
	if (count < 1024 * 1024) return `${Math.round(count / 1024)} KB`;
	return `${(count / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * A count's share in whole percent, rounded down so that only a finished count reads 100, and 0 for
 * a count with no total.
 */
export function percentOf(done: number, total: number): number {
	return total > 0 ? Math.floor((done / total) * 100) : 0;
}

/**
 * The texture progress of a scene's later residency groups, every group but the first view's, from
 * the start's texture stages. Each report gives its group's share of done work, which follows the
 * texel bytes through every full chain and never falls, so the bar weighs each group's share by
 * the textures that it counts.
 */
export class LaterTextures {
	/** Each later group's counted textures and its share of done work. */
	private readonly groups = new Map<string, { counted: number; fraction: number }>();
	/** The highest share given since the work began, which a new group does not lower. */
	private shown = 0;

	/** Takes a stage's report. Returns true when it counts a later group's textures. */
	note(progress: StartupProgress | undefined): boolean {
		const group = progress?.group;
		// The first view's group is the default: the loading overlay counts its textures.
		if (progress?.unit !== 'textures' || group === undefined || group === 'first-view')
			return false;
		const counts = this.groups.get(group) ?? { counted: 0, fraction: 0 };
		counts.counted = Math.max(counts.counted, progress.total);
		const fraction = progress.fraction ?? 0;
		// A group that settled and starts a new wave measures that wave from 0.
		counts.fraction =
			counts.fraction >= 1 && fraction < 1 ? fraction : Math.max(counts.fraction, fraction);
		this.groups.set(group, counts);
		return true;
	}

	/** The done share of the later groups' texture work in whole percent, or undefined for none. */
	share(): number | undefined {
		let counted = 0;
		let done = 0;
		for (const group of this.groups.values()) {
			counted += group.counted;
			done += group.fraction * group.counted;
		}
		if (counted === 0) return undefined;
		const share = Math.floor((done / counted) * 100);
		// A finished count lets go of the share that it held, so a later wave of loads shows its own.
		this.shown = share >= 100 ? 0 : Math.max(this.shown, share);
		return share >= 100 ? share : this.shown;
	}
}
