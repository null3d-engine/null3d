// The WebGL2 context of the canvas the engine draws on, and what every WebGL2 renderer does with it:
// act out a loss, wait for the GPU, give the context up, and take back a context that an earlier
// engine gave up.

import type { PowerPreference } from '../../page/capabilities';

/** How long a simulated loss keeps the context away. */
const SIMULATED_RESTORE_MS = 50;
/** How long a requested restore may take before the simulation stops waiting for its event. */
const RESTORE_WAIT_MS = 1000;

/** Both names of each context event: an offscreen canvas and a canvas element name them apart. */
export const LOST_EVENTS = ['contextlost', 'webglcontextlost'];
export const RESTORED_EVENTS = ['contextrestored', 'webglcontextrestored'];

type ContextCanvas = OffscreenCanvas | HTMLCanvasElement;

/** The key of the thread's canvas contexts on its global object. */
const CONTEXTS = Symbol.for('null3d.canvasContexts');
/** A canvas's own WebGL2 context, as the engine made it on this thread. */
interface CanvasContext {
	readonly gl: WebGL2RenderingContext;
	/**
	 * Set while an engine has given the context up. It gives the extension that brings the context
	 * back, once the browser has run the loss event: a restore before that event fails.
	 */
	givenUp?: Promise<WEBGL_lose_context>;
	/**
	 * Set while an engine that stopped during a loss waits to give the context up as the browser
	 * brings it back. Aborting it ends the wait, as the next engine on the canvas does.
	 */
	lateRestore?: AbortController;
}
/** The thread's global object, which holds the contexts for every copy of this module. */
const thread = globalThis as { [CONTEXTS]?: WeakMap<ContextCanvas, CanvasContext> };
/**
 * Each canvas's context, from the engine's first request for it on this thread. Later engines on
 * the canvas and the release take it from here and never ask the canvas again: Firefox's offscreen
 * canvas in a worker throws on every `getContext` call after the first ("Cannot update created
 * context to different thread"). The entry holds only the canvas's own context, never an engine's
 * renderer, memory or workers, and goes with the canvas.
 */
const contexts = thread[CONTEXTS] ?? new WeakMap<ContextCanvas, CanvasContext>();
thread[CONTEXTS] = contexts;

/**
 * The canvas's WebGL2 context. The engine draws into its own multisampled targets and resolves or
 * tone maps them into the canvas, so the canvas needs no antialiasing, depth or stencil. It has
 * alpha only when it is `transparent`, and then holds premultiplied color, as the engine writes it.
 * A canvas keeps the settings of its first request, so a later engine on the canvas gets the same
 * context, as it does after a loss and a restore.
 */
export function webgl2Context(
	canvas: OffscreenCanvas | HTMLCanvasElement,
	powerPreference: PowerPreference | undefined,
	transparent = false,
): WebGL2RenderingContext {
	const known = contexts.get(canvas);
	if (known) return known.gl;
	const gl = canvas.getContext('webgl2', {
		antialias: false,
		alpha: transparent,
		premultipliedAlpha: true,
		depth: false,
		stencil: false,
		powerPreference,
	}) as WebGL2RenderingContext | null;
	if (!gl) throw new Error('the canvas has no WebGL2 context');
	contexts.set(canvas, { gl });
	return gl;
}

/** One simulated loss in flight, from the loss call to the restore or the release. */
interface SimulatedLoss {
	readonly gl: WebGL2RenderingContext;
	readonly lose: WEBGL_lose_context;
	readonly canvas: ContextCanvas;
	stage: 'waiting-loss' | 'waiting-restore' | 'restoring';
	timer?: ReturnType<typeof setTimeout>;
	restoreWait?: ReturnType<typeof setTimeout>;
	onLost?: (event: Event) => void;
	onRestored?: () => void;
	release: boolean;
}
/** The simulation in flight for each context, so a repeated call shares its restore. */
const simulatedLosses = new WeakMap<WebGL2RenderingContext, SimulatedLoss>();

/** Stops hearing the loss event that a simulation waits for. */
function detachLost(sim: SimulatedLoss): void {
	if (!sim.onLost) return;
	for (const name of LOST_EVENTS) sim.canvas.removeEventListener(name, sim.onLost);
	sim.onLost = undefined;
}

/** Stops hearing the restore event that a simulation waits for. */
function detachRestored(sim: SimulatedLoss): void {
	if (!sim.onRestored) return;
	for (const name of RESTORED_EVENTS) sim.canvas.removeEventListener(name, sim.onRestored);
	sim.onRestored = undefined;
}

/**
 * Ends a simulation, either after its restore event or after a release stopped it. A release that
 * happens while the context is lost records it as given up, so a later engine can bring it back; a
 * release after a restore gives the live context up as any engine stop does.
 */
function finishSimulated(sim: SimulatedLoss, restored: boolean): void {
	if (simulatedLosses.get(sim.gl) !== sim) return;
	detachLost(sim);
	detachRestored(sim);
	if (sim.timer !== undefined) clearTimeout(sim.timer);
	if (sim.restoreWait !== undefined) clearTimeout(sim.restoreWait);
	simulatedLosses.delete(sim.gl);
	if (!sim.release) return;
	if (restored && !sim.gl.isContextLost()) {
		releaseContext(sim.gl);
		return;
	}
	const own = contexts.get(sim.canvas);
	if (own && own.givenUp === undefined) own.givenUp = Promise.resolve(sim.lose);
}

/** Asks the browser for a lost context back and ends the simulation on its restored event. */
function beginRestore(sim: SimulatedLoss): void {
	if (simulatedLosses.get(sim.gl) !== sim) return;
	sim.stage = 'restoring';
	if (!sim.gl.isContextLost()) {
		finishSimulated(sim, true);
		return;
	}
	sim.onRestored = () => finishSimulated(sim, true);
	for (const name of RESTORED_EVENTS) sim.canvas.addEventListener(name, sim.onRestored);
	sim.restoreWait = setTimeout(
		() => finishSimulated(sim, !sim.gl.isContextLost()),
		RESTORE_WAIT_MS,
	);
	sim.lose.restoreContext();
}

/** Loses the context as a driver reset would, and gives it back after a moment, as drivers do. */
export function simulateContextLoss(gl: WebGL2RenderingContext): void {
	const lose = gl.getExtension('WEBGL_lose_context');
	if (!lose || simulatedLosses.has(gl)) return;
	const canvas = gl.canvas as ContextCanvas;
	const sim: SimulatedLoss = {
		gl,
		lose,
		canvas,
		stage: gl.isContextLost() ? 'waiting-restore' : 'waiting-loss',
		release: false,
	};
	simulatedLosses.set(gl, sim);
	const waitForRestore = () => {
		sim.timer = setTimeout(() => {
			sim.timer = undefined;
			beginRestore(sim);
		}, SIMULATED_RESTORE_MS);
	};
	if (sim.stage === 'waiting-restore') {
		waitForRestore();
		return;
	}
	sim.onLost = (event: Event) => {
		// The browser offers a lost context back only when its loss event is cancelled. This listener
		// owns that cancellation, even if the renderer's own listener ends before the event runs.
		event.preventDefault();
		detachLost(sim);
		if (simulatedLosses.get(gl) !== sim) return;
		if (sim.release) {
			finishSimulated(sim, false);
			return;
		}
		sim.stage = 'waiting-restore';
		waitForRestore();
	};
	for (const name of LOST_EVENTS) canvas.addEventListener(name, sim.onLost);
	lose.loseContext();
}

/**
 * True once the GPU has finished every command given so far, false when the context was lost before
 * that. A fence counts as signaled on a lost context too. So the GPU copies a known value that is not
 * zero, and a lost context leaves the zero that the thread's own array starts with (D-485). `over`
 * aborts once the renderer lost or gave up the context. The wait then ends with false and leaves its
 * objects, which went with the context.
 */
export async function contextFinished(
	gl: WebGL2RenderingContext,
	over?: AbortSignal,
): Promise<boolean> {
	if (over?.aborted) return false;
	const from = gl.createBuffer();
	const to = gl.createBuffer();
	gl.bindBuffer(gl.COPY_READ_BUFFER, from);
	gl.bufferData(gl.COPY_READ_BUFFER, Uint32Array.of(1), gl.STATIC_DRAW);
	gl.bindBuffer(gl.COPY_WRITE_BUFFER, to);
	gl.bufferData(gl.COPY_WRITE_BUFFER, 4, gl.STREAM_READ);
	gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, 0, 4);
	gl.bindBuffer(gl.COPY_READ_BUFFER, null);
	gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
	const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
	gl.flush();
	// Checked on a timer, never waited on, so the thread stays free (hard rule 4).
	while (
		fence &&
		!gl.isContextLost() &&
		gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED
	) {
		await new Promise((resolve) => setTimeout(resolve, 1));
		if (over?.aborted) return false;
	}
	const copied = new Uint32Array(1);
	gl.bindBuffer(gl.COPY_READ_BUFFER, to);
	gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, copied);
	gl.bindBuffer(gl.COPY_READ_BUFFER, null);
	gl.deleteSync(fence);
	gl.deleteBuffer(from);
	gl.deleteBuffer(to);
	return !gl.isContextLost() && copied[0] === 1;
}

/**
 * Gives the context up, unless the browser already took it, so the GPU frees its memory at once. A
 * canvas keeps its context for good, so the next engine on the canvas gets this one, lost, and
 * `reclaimContext` brings it back. The browser offers a context back only when the loss event was
 * cancelled, so this cancels it. `gl` may wrap the canvas's context, as call timing does, so the
 * canvas's own context is the one given up. The browser may still bring back a context that it took
 * itself. With no engine to hear it, a further loss would go uncancelled and the context would stay
 * lost for good, so that context is given up as it comes back.
 */
export function releaseContext(gl: WebGL2RenderingContext): void {
	const canvas = gl.canvas as ContextCanvas;
	const own = contexts.get(canvas);
	if (!own) return;
	const simulated = simulatedLosses.get(gl) ?? simulatedLosses.get(own.gl);
	if (simulated) {
		simulated.release = true;
		if (simulated.stage === 'waiting-restore') finishSimulated(simulated, false);
		return;
	}
	if (own.gl.isContextLost()) {
		if (!own.givenUp && !own.lateRestore) releaseWhenBack(canvas, own);
		return;
	}
	// A lost context has no extensions, so the extension is kept from before the loss.
	const lose = own.gl.getExtension('WEBGL_lose_context');
	if (!lose) return;
	own.givenUp = new Promise((resolve) => {
		const heard = new AbortController();
		const onLost = (event: Event) => {
			event.preventDefault();
			heard.abort();
			resolve(lose);
		};
		for (const name of LOST_EVENTS) canvas.addEventListener(name, onLost, { signal: heard.signal });
	});
	lose.loseContext();
}

/** Gives a lost context up once the browser brings it back, unless an engine takes it first. */
function releaseWhenBack(canvas: ContextCanvas, own: CanvasContext): void {
	const late = new AbortController();
	own.lateRestore = late;
	const onRestored = () => {
		late.abort();
		own.lateRestore = undefined;
		releaseContext(own.gl);
	};
	for (const name of RESTORED_EVENTS)
		canvas.addEventListener(name, onRestored, { signal: late.signal });
}

/**
 * Asks the browser for the canvas's context back when an earlier engine gave it up. The context
 * then comes back as after any loss, with the restore event. The new engine now holds the context, so
 * an earlier engine no longer waits to give it up.
 */
export async function reclaimContext(canvas: ContextCanvas): Promise<void> {
	const own = contexts.get(canvas);
	own?.lateRestore?.abort();
	if (own) own.lateRestore = undefined;
	const givenBack = own?.givenUp;
	if (!own || !givenBack) return;
	own.givenUp = undefined;
	const lose = await givenBack;
	if (own.gl.isContextLost()) lose.restoreContext();
}
