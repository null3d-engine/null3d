// The WebGL2 context of the canvas the engine draws on, and what every WebGL2 renderer does with it:
// act out a loss, wait for the GPU, give the context up, and take back a context that an earlier
// engine gave up.

import type { PowerPreference } from '../../page/capabilities';

/** How long a simulated loss keeps the context away. */
const SIMULATED_RESTORE_MS = 50;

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

/** Loses the context as a driver reset would, and gives it back after a moment, as drivers do. */
export function simulateContextLoss(gl: WebGL2RenderingContext): void {
	const lose = gl.getExtension('WEBGL_lose_context');
	if (!lose) return;
	const restore = () => lose.restoreContext();
	// A restore asked for before the loss event was handled is refused, which leaves the context
	// lost for good. Wait for the event, then give the context back after the simulated moment.
	if (gl.isContextLost()) {
		setTimeout(restore, SIMULATED_RESTORE_MS);
		return;
	}
	const canvas = gl.canvas as ContextCanvas;
	const heard = new AbortController();
	const onLost = () => {
		heard.abort();
		setTimeout(restore, SIMULATED_RESTORE_MS);
	};
	for (const name of LOST_EVENTS) canvas.addEventListener(name, onLost, { signal: heard.signal });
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
 * canvas's own context is the one given up.
 */
export function releaseContext(gl: WebGL2RenderingContext): void {
	const canvas = gl.canvas as ContextCanvas;
	const own = contexts.get(canvas);
	if (!own || own.gl.isContextLost()) return;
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

/**
 * Asks the browser for the canvas's context back when an earlier engine gave it up. The context
 * then comes back as after any loss, with the restore event.
 */
export async function reclaimContext(canvas: ContextCanvas): Promise<void> {
	const own = contexts.get(canvas);
	const givenBack = own?.givenUp;
	if (!own || !givenBack) return;
	own.givenUp = undefined;
	(await givenBack).restoreContext();
}
