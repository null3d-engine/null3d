import { describe, expect, it } from 'bun:test';
import { EngineError } from '../errors/engine-error';
import type { Engine } from './engine';
import { PathStore } from './path-store';
import { startWithFallback } from './start-fallback';

/** A canvas in a page that keeps the canvas that stands there now. */
function page() {
	const shown: { canvas?: HTMLCanvasElement } = {};
	const make = (name: string): HTMLCanvasElement => {
		const canvas = {
			name,
			cloneNode: () => make(`${name} copy`),
			replaceWith: (next: HTMLCanvasElement) => {
				shown.canvas = next;
			},
		} as unknown as HTMLCanvasElement;
		return canvas;
	};
	shown.canvas = make('first');
	return shown as { canvas: HTMLCanvasElement };
}

const refused = () => new EngineError('E1309', 'the GPU refused a shader of the engine.');

/** An engine whose first frame draws, or fails with `error`, and the log of its destroys. */
const engine = (log: string[], error?: EngineError) =>
	({
		firstFrame: error ? Promise.reject(error) : Promise.resolve(),
		destroy: async () => void log.push('destroyed'),
	}) as unknown as Engine;

describe('startWithFallback', () => {
	it('starts once where the first frame draws', async () => {
		const shown = page();
		const log: string[] = [];
		const good = engine(log);
		expect(await startWithFallback(shown.canvas, async () => good)).toBe(good);
		expect((shown.canvas as unknown as { name: string }).name).toBe('first');
		expect(log).toEqual([]);
	});

	it('fails at once for another failure, and where the page names the GPU path', async () => {
		const other = new EngineError('E1404', 'the render worker failed.');
		// No engine of this page has chosen WebGPU by itself yet, so nothing moves the next start.
		for (const error of [other, refused()]) {
			const shown = page();
			const log: string[] = [];
			const starts: HTMLCanvasElement[] = [];
			const start = async (canvas: HTMLCanvasElement) => {
				starts.push(canvas);
				return engine(log, error);
			};
			await expect(startWithFallback(shown.canvas, start)).rejects.toBe(error);
			expect(starts).toHaveLength(1);
			expect(log).toEqual(['destroyed']);
		}
	});

	it('fails at once for another failure in a page whose GPU refused a shader before', async () => {
		new PathStore('sketch.js', '', null).fail(refused().message, true);
		const shown = page();
		const other = new EngineError('E1404', 'the render worker failed.');
		const log: string[] = [];
		await expect(startWithFallback(shown.canvas, async () => engine(log, other))).rejects.toBe(
			other,
		);
		expect(log).toEqual(['destroyed']);
	});

	it('starts once more on a copy of the canvas after a refused shader, and not a third time', async () => {
		// The engine that failed leaves this in the page's memory.
		new PathStore('sketch.js', '', null).fail(refused().message, true);
		for (const second of [undefined, 'a program did not link'])
			for (const early of [true, false]) {
				const shown = page();
				const log: string[] = [];
				const start = async (canvas: HTMLCanvasElement) => {
					log.push((canvas as unknown as { name: string }).name);
					if (log.length === 1) {
						if (early) throw refused();
						return engine(log, refused());
					}
					expect(shown.canvas).toBe(canvas);
					return engine(log, second ? new EngineError('E1404', second) : undefined);
				};
				const started = startWithFallback(shown.canvas, start);
				if (second) {
					const error = await started.catch((reason: EngineError) => reason);
					expect(error).toMatchObject({ code: 'E1404' });
					// The message names both failures, each with its fix.
					const { message } = error as EngineError;
					expect(message).toStartWith(`E1404: ${second}`);
					expect(message).toContain('E1309: the GPU refused a shader of the engine.');
					expect(message.match(/ See http/g)).toHaveLength(2);
				} else await started;
				const once = early ? ['first'] : ['first', 'destroyed'];
				expect(log).toEqual([...once, 'first copy', ...(second ? ['destroyed'] : [])]);
			}
	});
});
