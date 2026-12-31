// The stall of the texture uploads, found from the frames that fail for engine memory.
import { describe, expect, it } from 'bun:test';
import { UPLOAD_STALL_SECONDS, UploadStall } from './upload-stall';

const LONG = UPLOAD_STALL_SECONDS;

describe('the check for an upload stall', () => {
	it('finds a stall once, when it has lasted the limit', () => {
		const stall = new UploadStall();
		expect(stall.check({ now: 1 }, 2, true)).toBe(false);
		expect(stall.check({ now: LONG }, 2, true)).toBe(false);
		expect(stall.check({ now: 1 + LONG }, 2, true)).toBe(true);
		expect(stall.check({ now: 2 + LONG }, 2, true)).toBe(false);
	});

	it('starts again after a frame that records, an upload, or an empty queue', () => {
		for (const [waiting, failed] of [
			[2, false],
			[1, true],
			[0, true],
		] as const) {
			const stall = new UploadStall();
			stall.check({ now: 0 }, 2, true);
			expect(stall.check({ now: LONG - 1 }, waiting, failed)).toBe(false);
			expect(stall.check({ now: LONG }, 2, true)).toBe(false);
			expect(stall.check({ now: 2 * LONG }, 2, true)).toBe(true);
		}
	});

	it('forgets the stall of the scene before', () => {
		const stall = new UploadStall();
		stall.check({ now: 100 }, 2, true);
		stall.beginScene();
		expect(stall.check({ now: 0 }, 2, true)).toBe(false);
		expect(stall.check({ now: LONG }, 2, true)).toBe(true);
	});
});
