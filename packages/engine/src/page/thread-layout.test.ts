import { describe, expect, it } from 'bun:test';
import type { EngineMode } from './engine';
import type { CanvasHold } from './ownership';
import { drawnByPage, type Placement, placement, threadLayout } from './thread-layout';

type Canvas = Pick<CanvasHold, 'pageContext' | 'movedTo'>;

const FRESH: Canvas = { pageContext: false, movedTo: undefined };
const DRAWN_BY_PAGE: Canvas = { pageContext: true, movedTo: undefined };
const heldBy = (movedTo: CanvasHold['movedTo']): Canvas => ({ pageContext: false, movedTo });

const SINGLE = placement(false, undefined);
const WORKERS = placement(true, undefined);
const SKETCH_ON_PAGE = placement(true, 'main');

/** The threads that run the sketch and draw, and the latency, as one line. */
function layoutOf(
	place: Placement,
	latency: EngineMode['latency'] | undefined,
	canvas = FRESH,
	onPage = false,
): string {
	const layout = threadLayout(place, { latency, onPage }, canvas);
	return `${layout.sketchThread} ${layout.renderThread} ${layout.latency}`;
}

describe('placement', () => {
	it('runs the sketch in a worker where memory can be shared, unless the page asks for its own thread', () => {
		expect(placement(true, undefined)).toEqual({ build: 'threaded', sketchThread: 'worker' });
		expect(placement(true, 'worker')).toEqual({ build: 'threaded', sketchThread: 'worker' });
		expect(placement(true, 'main')).toEqual({ build: 'threaded', sketchThread: 'main' });
	});

	it('runs the single-threaded build on the page without shared memory, whatever the page asks', () => {
		for (const thread of [undefined, 'worker', 'main'] as const)
			expect(placement(false, thread)).toEqual({ build: 'single', sketchThread: 'main' });
	});
});

describe('threadLayout', () => {
	it('draws in a worker of its own by default, and on the sketch’s thread in low latency', () => {
		expect(layoutOf(WORKERS, undefined)).toBe('worker render-worker pipelined');
		expect(layoutOf(WORKERS, 'pipelined')).toBe('worker render-worker pipelined');
		expect(layoutOf(WORKERS, 'low')).toBe('worker sketch-worker low');
		expect(layoutOf(SKETCH_ON_PAGE, 'pipelined')).toBe('main render-worker pipelined');
		expect(layoutOf(SKETCH_ON_PAGE, 'low')).toBe('main main low');
	});

	it('does everything on the page in the single-threaded build', () => {
		for (const latency of [undefined, 'pipelined', 'low'] as const)
			for (const canvas of [FRESH, DRAWN_BY_PAGE])
				expect(layoutOf(SINGLE, latency, canvas)).toBe('main main single');
	});

	it('names the latency that the threads give when the page must draw', () => {
		for (const latency of ['pipelined', 'low'] as const) {
			// The sketch steps in its worker, so its frames wait for the page, whatever the page asked.
			expect(layoutOf(WORKERS, latency, FRESH, true)).toBe('worker main pipelined');
			expect(layoutOf(WORKERS, latency, DRAWN_BY_PAGE)).toBe('worker main pipelined');
			expect(layoutOf(SKETCH_ON_PAGE, latency, FRESH, true)).toBe('main main low');
			expect(layoutOf(SKETCH_ON_PAGE, latency, DRAWN_BY_PAGE)).toBe('main main low');
		}
	});

	it('keeps the worker that a canvas moved to', () => {
		expect(layoutOf(WORKERS, 'pipelined', heldBy('render'))).toBe('worker render-worker pipelined');
		expect(layoutOf(WORKERS, 'low', heldBy('render'))).toBe('worker render-worker pipelined');
		expect(layoutOf(WORKERS, 'low', heldBy('sketch'))).toBe('worker sketch-worker low');
	});

	it('refuses a canvas whose worker cannot draw for this engine, and names the thread that would', () => {
		const refusal = (
			place: Placement,
			latency: 'pipelined' | 'low',
			movedTo: 'render' | 'sketch',
		) => expect(() => layoutOf(place, latency, heldBy(movedTo)));
		refusal(SINGLE, 'low', 'render').toThrow(
			/^E1419: .*whose render worker drew .* draws on the page\./,
		);
		refusal(SKETCH_ON_PAGE, 'low', 'render').toThrow(/draws on the page\./);
		refusal(WORKERS, 'pipelined', 'sketch').toThrow(
			/whose sketch worker drew .* draws in its render worker\./,
		);
	});

	it('names the part of the thread that draws', () => {
		const roleOf = (place: Placement, latency: 'pipelined' | 'low') =>
			threadLayout(place, { latency, onPage: false }, FRESH).role;
		expect(roleOf(WORKERS, 'pipelined')).toBe('render');
		expect(roleOf(WORKERS, 'low')).toBe('sketch');
		expect(roleOf(SKETCH_ON_PAGE, 'low')).toBe('page');
	});
});

describe('drawnByPage', () => {
	it('moves the drawing to the page, and keeps the sketch where it runs', () => {
		for (const latency of ['pipelined', 'low'] as const)
			expect(drawnByPage(threadLayout(WORKERS, { latency, onPage: false }, FRESH))).toEqual({
				build: 'threaded',
				sketchThread: 'worker',
				renderThread: 'main',
				latency: 'pipelined',
				role: 'page',
			});
		const onPage = threadLayout(SKETCH_ON_PAGE, { latency: 'pipelined', onPage: false }, FRESH);
		expect(drawnByPage(onPage)).toMatchObject({ sketchThread: 'main', latency: 'low' });
	});
});
