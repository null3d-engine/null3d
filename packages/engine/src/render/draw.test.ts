import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { controlViews, createControlBuffer, Slot } from '../shared/control';
import { createMetricsBuffer } from '../shared/metrics';
import { captureFrame, startDrawing } from './draw';
import type { FrameInput, Renderer, RendererOptions } from './renderer';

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

const thread = globalThis as { requestAnimationFrame?: (callback: () => void) => unknown };
const browserFrames = thread.requestAnimationFrame;
beforeAll(() => {
	thread.requestAnimationFrame = () => 0;
});
afterAll(() => {
	thread.requestAnimationFrame = browserFrames;
});

/** A renderer whose loss the test triggers, and which draws nothing. */
function lostRenderer(): Renderer & { lose(reason: string): void } {
	let lose: (reason: string) => void = () => {};
	const lost = new Promise<string>((resolve) => {
		lose = resolve;
	});
	return {
		tier: 'webgpu',
		canvas: { width: 1, height: 1 },
		lost,
		lose,
		building: false,
		firstFramePipelines: 0,
		prepare: () => true,
		drawFrame() {},
		drawBlank() {},
		resize() {},
		simulateLoss() {
			lose('simulated');
		},
		finished: () => Promise.resolve(),
		destroy() {},
	} as unknown as Renderer & { lose(reason: string): void };
}

describe('startDrawing', () => {
	it("gives the first renderer the start's list listener, and a renderer after a loss none", async () => {
		const made: RendererOptions[] = [];
		const renderers: ReturnType<typeof lostRenderer>[] = [];
		const make = async (_canvas: unknown, options: RendererOptions) => {
			made.push(options);
			const renderer = lostRenderer();
			renderers.push(renderer);
			return renderer;
		};
		const drawing = await startDrawing(
			{
				canvas: {} as OffscreenCanvas,
				control: createControlBuffer(false),
				metrics: createMetricsBuffer(false, 0),
				tier: 'webgpu',
				device: {} as RendererOptions['device'],
				fail: () => {},
				listBuilds: () => {},
			},
			make as Parameters<typeof startDrawing>[1],
		);
		renderers[0]?.lose('driver reset');
		await new Promise((resolve) => setTimeout(resolve, 0));
		// The new device draws the scene as it is after the loss, which is not the start's first
		// frame, so its list would replace the stored one with another scene's.
		expect(made).toHaveLength(2);
		expect(made[0]?.listBuilds).toBeDefined();
		expect(made[1]?.listBuilds).toBeUndefined();
		await drawing.stop();
	});
});
