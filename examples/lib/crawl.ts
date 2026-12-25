// Tells when a game crawls on a weak device after a lost GPU. The engine then draws at its lowest
// quality level, which can end the losses and still give one picture a second. No error comes, as the
// engine does not know what rate a game needs. So the game counts its own pictures.
import type { SketchContext } from '@null3d/engine';
import { now } from '@null3d/engine/host/services/timers';

/** Below this many pictures a second, the game cannot be played. */
const MIN_FPS = 5;
/** How long the pictures count, in ms. */
const WINDOW_MS = 10_000;
/** One long wait is no rate, so a window holds at least this many pictures. */
const MIN_FRAMES = 2;

/** Counts the pictures in windows of ten seconds or a little more. All times are in ms on one clock. */
export class CrawlCount {
	private last: number;
	private frames = 0;
	private slow = 0;

	constructor(private start: number) {
		this.last = start;
	}

	/**
	 * Counts a picture at `now`. `back` marks the first one after the player was away, which starts
	 * the count again. True when a window has ended with too few pictures, most of which took too
	 * long. One long wait between quick pictures, as while shaders build, is no crawl.
	 */
	frame(now: number, back: boolean): boolean {
		const gap = now - this.last;
		this.last = now;
		if (back) return this.next(now);
		this.frames++;
		if (gap > 1000 / MIN_FPS) this.slow++;
		const time = now - this.start;
		if (time < WINDOW_MS || this.frames < MIN_FRAMES) return false;
		const crawls = this.frames * 1000 < MIN_FPS * time && this.slow * 2 > this.frames;
		this.next(now);
		return crawls;
	}

	private next(now: number): false {
		this.start = now;
		this.frames = 0;
		this.slow = 0;
		return false;
	}
}

/**
 * Watches for the crawl, and calls `tell` once when it comes. Call the returned function in each
 * `onUpdate` with its step, which is 0 in the first frame after a pause or a hidden page. The count starts after a lost GPU, once the new device has drawn and has built the
 * scene's shaders, and it holds only at the lowest quality level.
 */
export function watchCrawl(
	{ engine, scene, quality }: Pick<SketchContext, 'engine' | 'scene' | 'quality'>,
	tell: () => void,
): (dt: number) => void {
	let count: CrawlCount | undefined;
	let changes = 0;
	let told = false;
	engine.onGpuChange((state) => {
		const change = ++changes;
		count = undefined;
		if (state !== 'ready' || told) return;
		void scene.warmUp().then(() => {
			if (change === changes) count = new CrawlCount(now());
		});
	});
	return (dt) => {
		if (!count?.frame(now(), dt === 0) || !quality.governor.lowest) return;
		count = undefined;
		told = true;
		tell();
	};
}
