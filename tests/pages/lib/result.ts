// Publishes a test page's result: on window, where Playwright and the runner page read it, and,
// when the page is opened on its own, to the dev server's report collector. It also keeps a trail
// of the page's steps on window, so a runner that gets no result can report how far the page got:
// each worker the page starts and each reply or failure of one, the errors the page logs, and the
// steps the page notes itself.

import { saysLostDraw } from '../../lib/lost-draws';
import { isLoadFault, keptCopyNote, missingExport, WORKER_NOT_LOADED } from './load-faults';
import { MEMORY_REFUSED } from './room';
import { startCalibration, watchStartTimings } from './start-timings';

declare global {
	interface Window {
		__null3dResult?: unknown;
		/** The page's steps so far, each with its time since the page started. */
		__null3dProgress?: string[];
		/** When the page expects to end, in seconds since it started, from its own measurements. */
		__null3dEndsBy?: number;
	}
}

const trail: string[] = [];
window.__null3dProgress = trail;
// One line of the trail follows where the page's start went, so a page that stalls names the
// phase that held it.
watchStartTimings(trail);

/**
 * The files that the page's timeline keeps. The runner page reads them to name the page's last load
 * and to give it time for its loads. A browser keeps 250 by default and drops the rest, so a page
 * that downloads thousands of modules would read as one that stopped loading at the 250th.
 */
const TIMELINE_FILES = 100_000;
performance.setResourceTimingBufferSize(TIMELINE_FILES);

// Test pages draw every frame, as the sketch drew it: a view that holds still would otherwise blend
// its frames and then rest, which changes the images, frame counts and timings that the tests read.
// A page that tests the still-camera accumulation asks for it with ?still-camera=on.
const switches = new URLSearchParams(location.search);
if (!switches.has('still-camera')) {
	switches.set('still-camera', 'off');
	history.replaceState(history.state, '', `${location.pathname}?${switches}${location.hash}`);
}

/**
 * Tells the runner page when this page expects to end, in seconds since it started, as its own
 * measurements show. The runner page waits that long when it is beyond the page's time limit, up to
 * a cap, so a slow device's page that still works on does not time out.
 */
export function expectEnd(seconds: number): void {
	window.__null3dEndsBy = seconds;
}

/** Notes a step of the page's work in its trail. */
export function progress(step: string): void {
	trail.push(`${Math.round(performance.now())} ms ${step}`);
}

/** The page's steps so far, each with the time since the page started, as the trail records them. */
export function progressTrail(): readonly string[] {
	return trail;
}

/** How often a page that waits on its downloads notes how many files have arrived. */
const DOWNLOAD_NOTE_MS = 10_000;

/**
 * Waits for `work`, and notes in the trail how many files the page has downloaded so far, every
 * few seconds while that count grows. The real-browser runner counts a page as getting on only
 * when its trail grows. A page that downloads hundreds of modules at once, as a shader page does,
 * then shows that it is getting on through a slow download, and a page whose downloads stop goes
 * quiet as before.
 */
export async function noteDownloads<T>(work: Promise<T>, what: string): Promise<T> {
	const files = () => performance.getEntriesByType('resource').length;
	let seen = files();
	const timer = setInterval(() => {
		const count = files();
		if (count <= seen) return;
		seen = count;
		progress(`${what}: ${count} files downloaded so far`);
	}, DOWNLOAD_NOTE_MS);
	try {
		return await work;
	} finally {
		clearInterval(timer);
	}
}

/**
 * The shared memories that the page's thread made, the engine's included, those refused, and the
 * last one made, which the page does not keep alive.
 */
export const sharedMemories: { made: number; refused: number; last?: WeakRef<WebAssembly.Memory> } =
	{ made: 0, refused: 0 };

// The trail notes the first shared memory that the browser refuses the page, the engine's included.
// The browser's own constructor still makes each memory, so every memory keeps the browser's
// prototype, which the memory counts of the tests look for.
WebAssembly.Memory = new Proxy(WebAssembly.Memory, {
	construct(BrowserMemory, args: [WebAssembly.MemoryDescriptor]) {
		const shared = args[0]?.shared === true;
		try {
			const memory = Reflect.construct(BrowserMemory, args);
			if (shared) {
				sharedMemories.made++;
				sharedMemories.last = new WeakRef(memory);
			}
			return memory;
		} catch (error) {
			if (shared && sharedMemories.refused++ === 0)
				progress(`${MEMORY_REFUSED}: ${(error as Error).message}`);
			throw error;
		}
	},
});

addEventListener('error', (event) => progress(`error: ${event.message}`));
addEventListener('unhandledrejection', (event) =>
	progress(`unhandled rejection: ${String(event.reason)}`),
);
/** What the engine said that it left out of the page's picture. */
const lostDraws: string[] = [];
for (const level of ['error', 'warn'] as const) {
	const log = console[level];
	console[level] = (...args: unknown[]) => {
		const text = args.map(String).join(' ');
		progress(`console.${level}: ${text}`);
		if (saysLostDraw(text)) lostDraws.push(text);
		log.apply(console, args);
	};
}

/** How long a second copy of a worker whose script did not load may take to load it. */
const RELOAD_TIMEOUT_MS = 10_000;

const BrowserWorker = Worker;
/** Workers the page started and has not stopped, and the workers it stopped. */
const workerCounts = { live: 0, stopped: 0 };

/** The workers the page started and has not stopped. */
export function liveWorkers(): number {
	return workerCounts.live;
}

/**
 * Starts a second copy of a worker whose script or one of its imports did not load, and notes
 * whether that copy loads, which tells a passing fault of the network from a lasting one. The copy
 * stops at its first message, which a worker of the engine sends once its script has run.
 */
function reloadWorker(name: string, url: string | URL, options: WorkerOptions | undefined): void {
	const started = performance.now();
	const copy = new BrowserWorker(url, { ...options, name: `${name}-copy` });
	const end = (outcome: string) => {
		clearTimeout(timer);
		copy.terminate();
		progress(`${name}: a second copy of the worker ${outcome}`);
	};
	const timer = setTimeout(
		() => end(`sent nothing within ${RELOAD_TIMEOUT_MS / 1000} s`),
		RELOAD_TIMEOUT_MS,
	);
	copy.onmessage = () => end(`loaded in ${Math.round(performance.now() - started)} ms`);
	copy.onerror = (event) =>
		end(event instanceof ErrorEvent ? `failed: ${event.message}` : 'did not load either');
}

/**
 * Workers the page starts, each noted with its name, its replies' types and its failures. A worker
 * whose script or one of its imports did not load gets an error event without a message: the trail
 * then names the workers that are running, and whether a second copy of the worker loads.
 */
globalThis.Worker = class extends BrowserWorker {
	constructor(url: string | URL, options?: WorkerOptions) {
		super(url, options);
		const name = options?.name ?? String(url).split('/').pop()?.split('?')[0] ?? 'worker';
		workerCounts.live++;
		progress(`${name}: started`);
		this.addEventListener('message', ({ data }: MessageEvent) => {
			const { type, step } = (data ?? {}) as { type?: unknown; step?: unknown };
			if (type !== 'sketch-message')
				progress(`${name}: ${String(type ?? 'a reply')}${step ? ` (${String(step)})` : ''}`);
		});
		this.addEventListener('error', (event) => {
			if (event instanceof ErrorEvent) {
				progress(`${name}: failed: ${event.message} at ${event.filename}:${event.lineno}`);
				return;
			}
			progress(
				`${name}: ${WORKER_NOT_LOADED}; ${workerCounts.live} workers running, ${workerCounts.stopped} stopped`,
			);
			reloadWorker(name, url, options);
		});
	}

	private stopped = false;

	override terminate(): void {
		if (!this.stopped) {
			this.stopped = true;
			workerCounts.live--;
			workerCounts.stopped++;
		}
		super.terminate();
	}
};

/** Encodes bytes as base64 in chunks, so large pixel buffers do not overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk)
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	return btoa(binary);
}

export async function publish(name: string, result: Record<string, unknown>): Promise<void> {
	// An engine that draws on the page when a worker was meant to keeps the page's steps, which show
	// how its probe worker went. So does a page whose worker or sketch module did not load at first,
	// so that a run counts the load faults that the engine's second copy or second import hid.
	const keepTrail =
		(result.mode as { renderFallback?: unknown } | undefined)?.renderFallback ||
		trail.some(isLoadFault);
	const report = {
		page: name,
		userAgent: navigator.userAgent,
		url: location.href,
		// The page's own speed, which the run's results keep so a page that stood out names itself.
		calibrationMs: startCalibration(),
		...result,
		// A runner that cannot hear the page's console learns here that its picture lacks a draw.
		...(lostDraws.length > 0 ? { lostDraws: [...lostDraws] } : {}),
		...(keepTrail && !('trail' in result) ? { trail: [...trail] } : {}),
	};
	window.__null3dResult = report;
	const status = document.getElementById('status');
	// A demo keeps its scene on screen, so its status stays one line, unless the page failed.
	const demo = new URLSearchParams(location.search).has('demo') && !('error' in result);
	if (status)
		status.textContent = demo
			? `${document.title}: running`
			: JSON.stringify(
					{
						...report,
						pixels: undefined,
						images: undefined,
						frame: undefined,
						frames: undefined,
					},
					null,
					2,
				);
	// Inside the runner page's frame, the runner posts the result with its run.
	if (window.parent !== window) return;
	try {
		await fetch(`/__null3d/report?name=${name}`, { method: 'POST', body: JSON.stringify(report) });
	} catch {
		// The collector is optional; Playwright reads the result from window.
	}
}

export async function run(
	name: string,
	body: () => Promise<Record<string, unknown>>,
): Promise<void> {
	try {
		const result = await body();
		// Hold mode's facts under ?digest=on: the digests of what the engine handed the GPU, the
		// anti-aliasing that the frames drew with and the GPU's maker, which the image tests compare.
		const held = (window as { __null3dHeldFacts?: Record<string, unknown> }).__null3dHeldFacts;
		await publish(name, { ok: true, ...result, ...held });
	} catch (e) {
		const error = (e as Error).message;
		// A thread that read a module without an export: the trail notes the copy that the browser
		// keeps of that module, which tells a broken kept copy from a broken answer.
		const missing = missingExport(error);
		if (missing) progress(await keptCopyNote(missing));
		await publish(name, { ok: false, error, trail: [...trail] });
	}
}
