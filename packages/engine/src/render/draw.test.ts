import { describe, expect, it } from 'bun:test';
import { controlViews, createControlBuffer, Slot } from '../shared/control';
import { captureFrame } from './draw';
import type { FrameInput } from './renderer';

/**
 * A drawing whose renderer replays a frame taken after the one that `captureFrame` read, as a scene
 * renderer does when frames go on while its pipelines build. It records the input it was given and
 * returns the frame that it drew.
 */
function drawing(replayed: number) {
	const control = createControlBuffer(false);
	const { slots } = controlViews(control);
	Atomics.store(slots, Slot.FramesTaken, 3);
	const inputs: number[] = [];
	const fake = {
		nextFrame: async () => {},
		renderer: {
			capture: async (input: FrameInput) => {
				inputs.push(input.frame);
				return { width: 1, height: 1, pixels: new Uint8Array(4), frame: replayed };
			},
		},
	};
	return { drawing: fake as unknown as Parameters<typeof captureFrame>[0], slots, inputs };
}

describe('captureFrame', () => {
	it('names the frame that the renderer drew, not the one it read before the wait', async () => {
		const { drawing: fake, slots, inputs } = drawing(4);
		const captured = await captureFrame(fake, slots);
		// The frame taken before the capture fed the empty renderer's background. The renderer then
		// drew a later frame, whose pixels the capture returned, so the capture must name that frame.
		expect(inputs).toEqual([3]);
		expect(captured.frame).toBe(4);
	});
});
