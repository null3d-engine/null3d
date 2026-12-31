import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { PipelineList } from '../gpu/early-builds';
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
	const renderer = {
		capture: async (input: FrameInput) => {
			inputs.push(input.frame);
			return { width: 1, height: 1, pixels: new Uint8Array(4), frame: replayed };
		},
	};
	const fake = { capture: (take: (from: typeof renderer) => unknown) => take(renderer) };
	return { drawing: fake as unknown as Parameters<typeof captureFrame>[0], slots, inputs };
}

const FIRST_LIST: PipelineList = {
	commands: [{ op: 7, template: 1, operands: [1, 2, 1, 0, 3, 0, 0, 0] }],
};
const SECOND_LIST: PipelineList = {
	commands: [{ op: 7, template: 2, operands: [1, 2, 1, 0, 3, 0, 0, 0] }],
};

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
	/** Starts drawing with renderers that the test loses, and the lists that the start hears. */
	async function lossyStart() {
		const made: RendererOptions[] = [];
		const renderers: ReturnType<typeof lostRenderer>[] = [];
		const heard: PipelineList[] = [];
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
				listBuilds: (list) => heard.push(list),
			},
			make as Parameters<typeof startDrawing>[1],
		);
		const lose = async (k: number) => {
			renderers[k]?.lose('driver reset');
			await new Promise((resolve) => setTimeout(resolve, 0));
		};
		return { made, heard, drawing, lose };
	}

	it('gives a renderer after a loss no list listener once the start has its list', async () => {
		const { made, heard, drawing, lose } = await lossyStart();
		made[0]?.listBuilds?.(FIRST_LIST);
		await lose(0);
		// The new device draws the scene as it is after the loss, which is not the start's first
		// frame, so its list would replace the stored one with another scene's.
		expect(made).toHaveLength(2);
		expect(made[1]?.listBuilds).toBeUndefined();
		expect(heard).toEqual([FIRST_LIST]);
		await drawing.stop();
	});

	it('lets the renderer after a loss give the list when the lost one gave none', async () => {
		const { made, heard, drawing, lose } = await lossyStart();
		// The GPU was lost before the first frame drew, so the start has no list yet.
		await lose(0);
		made[1]?.listBuilds?.(SECOND_LIST);
		await lose(1);
		expect(made).toHaveLength(3);
		expect(made[2]?.listBuilds).toBeUndefined();
		expect(heard).toEqual([SECOND_LIST]);
		await drawing.stop();
	});
});
