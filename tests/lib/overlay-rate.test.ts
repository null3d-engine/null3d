import { describe, expect, it } from 'bun:test';
import { closeWithOverlayRate, overlayRate } from '../pages/lib/overlay-rate.ts';

/** An engine whose overlay shows `text` until the page hides the overlay or destroys the engine. */
function engineShowing(text: string): {
	engine: { stats(show: boolean): void; destroy(): Promise<void> };
	read: () => string | null;
	calls: string[];
} {
	const calls: string[] = [];
	let shown = true;
	return {
		engine: {
			stats(show) {
				calls.push(`stats ${show}`);
				shown = show;
			},
			async destroy() {
				calls.push('destroy');
				shown = false;
			},
		},
		read: () => {
			calls.push('read');
			return shown ? text : null;
		},
		calls,
	};
}

describe("the overlay's frame rate on the device page", () => {
	it('reads the rate before it hides the overlay and destroys the engine', async () => {
		const { engine, read, calls } = engineShowing('12 fps');
		expect(await closeWithOverlayRate(engine, read)).toBe(12);
		expect(calls).toEqual(['read', 'stats false', 'destroy']);
	});

	it('reads the header as the overlay writes it: the number, with its unit kept for screen readers', () => {
		expect(overlayRate('58 fps')).toBe(58);
		expect(overlayRate('7.5 fps')).toBe(7.5);
		expect(overlayRate('-- fps')).toBe(0);
		expect(overlayRate(null)).toBe(0);
	});

	it('leaves the overlay alone and gives no rate when the page shows none', async () => {
		const { engine, calls } = engineShowing('12 fps');
		expect(await closeWithOverlayRate(engine, undefined)).toBeUndefined();
		expect(calls).toEqual(['destroy']);
	});
});
