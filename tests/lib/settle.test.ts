// The settle check compares two readbacks: they settle a picture only when the second comes from a
// later frame and holds the same pixels. The control here is a pair of one frame, which must be
// rejected, so two replays of an unsettled frame cannot pass for a settled scene.
import { describe, expect, it } from 'bun:test';
import { settledBy } from './settle';

/** A readback of `frame` whose pixels are `at` and zeros elsewhere. */
function readback(frame: number, at = -1) {
	const pixels = new Uint8Array(16);
	if (at >= 0) pixels[at] = 255;
	return { frame, pixels };
}

describe('settledBy', () => {
	it('settles two readbacks from different frames that hold the same pixels', () => {
		expect(settledBy(readback(12, 3), readback(14, 3))).toBe(true);
	});

	it('rejects two readbacks of one frame, even when their pixels are equal', () => {
		expect(settledBy(readback(12, 3), readback(12, 3))).toBe(false);
		// A readback of an earlier frame is not a later frame either.
		expect(settledBy(readback(14, 3), readback(12, 3))).toBe(false);
	});

	it('rejects later frames whose pixels differ', () => {
		expect(settledBy(readback(12, 3), readback(14, 4))).toBe(false);
		expect(settledBy(readback(12), readback(14, 4))).toBe(false);
	});
});
