import { EngineError } from '../errors/engine-error';
import type { EngineMode } from './engine';
import type { CanvasHold, DrawingRole } from './ownership';

/** Where the engine runs: its build, and the thread that runs the sketch and the core. */
export type Placement = Pick<EngineMode, 'build' | 'sketchThread'>;

/** Which threads the engine uses, and which one of them draws. */
export interface ThreadLayout extends Placement, Pick<EngineMode, 'latency' | 'renderThread'> {
	/** The part that the thread that draws plays: the page, or the worker that owns the canvas. */
	role: DrawingRole | 'page';
}

/** The part that each thread plays when it draws. */
const ROLES = {
	main: 'page',
	'sketch-worker': 'sketch',
	'render-worker': 'render',
} as const satisfies Record<EngineMode['renderThread'], ThreadLayout['role']>;

/**
 * Picks the build and the sketch's thread from facts the page has at once, so the core downloads
 * and compiles while the probe tests the GPU paths. The threaded build needs shared memory, and the
 * single-threaded build runs the sketch on the page's thread.
 */
export function placement(
	canShareMemory: boolean,
	sketchThread: EngineMode['sketchThread'] | undefined,
): Placement {
	return {
		build: canShareMemory ? 'threaded' : 'single',
		sketchThread: canShareMemory && sketchThread !== 'main' ? 'worker' : 'main',
	};
}

/**
 * The layout whose frames `renderThread` draws. The latency follows from the threads: a thread that
 * runs the sketch and draws steps the sketch right before each draw, which is low latency, and two
 * threads work on two frames at once.
 */
function drawnBy(place: Placement, renderThread: EngineMode['renderThread']): ThreadLayout {
	const { build, sketchThread } = place;
	const together = renderThread === (sketchThread === 'main' ? 'main' : 'sketch-worker');
	return {
		build,
		sketchThread,
		renderThread,
		latency: build === 'single' ? 'single' : together ? 'low' : 'pipelined',
		role: ROLES[renderThread],
	};
}

/**
 * Picks the thread that draws. In low-latency mode the thread that runs the sketch draws too. A
 * canvas that an engine before drew on keeps the thread that drew: the page, whose context it has,
 * or the worker that it moved to, which the page can never take it back from.
 */
export function threadLayout(
	place: Placement,
	wanted: { latency: EngineMode['latency'] | undefined; onPage: boolean },
	canvas: Pick<CanvasHold, 'pageContext' | 'movedTo'>,
): ThreadLayout {
	const { movedTo } = canvas;
	const low = wanted.latency === 'low';
	const onPage =
		place.build === 'single' ||
		wanted.onPage ||
		canvas.pageContext ||
		(low && place.sketchThread === 'main');
	const layout = drawnBy(
		place,
		onPage ? 'main' : low && movedTo !== 'render' ? 'sketch-worker' : 'render-worker',
	);
	if (movedTo && movedTo !== layout.role)
		throw new EngineError(
			'E1419',
			`createEngine() got a canvas whose ${movedTo} worker drew for an engine before, and this engine draws ${layout.role === 'page' ? 'on the page' : `in its ${layout.role} worker`}. Start it with the same options as that engine, or on a new canvas element`,
		);
	return layout;
}

/** The layout for a browser that cannot draw in a worker: the page draws the sketch's frames. */
export const drawnByPage = (layout: ThreadLayout): ThreadLayout => drawnBy(layout, 'main');
