import { describe, expect, it } from 'bun:test';
import { reclaimContext, releaseContext, simulateContextLoss, webgl2Context } from './context';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A canvas and WebGL2 context whose loss extension follows the browser's rules. */
function fakeContext(
	options: { alreadyLost?: boolean; restoreFails?: boolean; defer?: boolean } = {},
) {
	let lost = options.alreadyLost === true;
	let restoreFails = options.restoreFails === true;
	let restoreWaiting = false;
	const calls: string[] = [];
	const canvas = new EventTarget() as EventTarget & {
		width: number;
		height: number;
		getContext: (type: string) => WebGL2RenderingContext | null;
	};
	canvas.width = 4;
	canvas.height = 4;
	const lose = {
		loseContext() {
			calls.push('lose');
			lost = true;
		},
		restoreContext() {
			calls.push('restore');
			if (restoreFails) return;
			if (options.defer) {
				restoreWaiting = true;
				return;
			}
			if (!lost) return;
			lost = false;
			canvas.dispatchEvent(new Event('webglcontextrestored'));
		},
	};
	const gl = {
		canvas,
		isContextLost: () => lost,
		getExtension: (name: string) => (name === 'WEBGL_lose_context' ? lose : null),
	} as unknown as WebGL2RenderingContext;
	canvas.getContext = () => gl;
	const fire = (name: string, cancelable = true) => {
		const event = new Event(name, { cancelable });
		canvas.dispatchEvent(event);
		return event;
	};
	return {
		canvas: canvas as unknown as HTMLCanvasElement,
		gl,
		calls,
		fire,
		completeRestore() {
			if (!restoreWaiting) return;
			restoreWaiting = false;
			lost = false;
			canvas.dispatchEvent(new Event('webglcontextrestored'));
		},
		setRestoreFails(value: boolean) {
			restoreFails = value;
		},
		get lost() {
			return lost;
		},
	};
}

describe('simulateContextLoss', () => {
	it('restores the context only after the cancelable loss event is handled', async () => {
		const fake = fakeContext();
		simulateContextLoss(fake.gl);
		expect(fake.calls).toEqual(['lose']);
		await pause(80);
		expect(fake.calls).toEqual(['lose']);
		const lost = fake.fire('webglcontextlost');
		expect(lost.defaultPrevented).toBe(true);
		await pause(80);
		expect(fake.calls).toEqual(['lose', 'restore']);
		expect(fake.lost).toBe(false);
	});

	it('handles the contextlost event name of an offscreen canvas', async () => {
		const fake = fakeContext();
		simulateContextLoss(fake.gl);
		const lost = fake.fire('contextlost');
		expect(lost.defaultPrevented).toBe(true);
		await pause(80);
		expect(fake.calls).toEqual(['lose', 'restore']);
	});

	it('shares one restore between repeated calls while a loss is pending', async () => {
		const fake = fakeContext();
		simulateContextLoss(fake.gl);
		simulateContextLoss(fake.gl);
		expect(fake.calls).toEqual(['lose']);
		fake.fire('webglcontextlost');
		simulateContextLoss(fake.gl);
		await pause(80);
		expect(fake.calls).toEqual(['lose', 'restore']);
	});

	it('restores a context that was already lost, and ignores a missing extension', async () => {
		const missing = {
			canvas: new EventTarget(),
			isContextLost: () => false,
			getExtension: () => null,
		};
		expect(() => simulateContextLoss(missing as unknown as WebGL2RenderingContext)).not.toThrow();
		const fake = fakeContext({ alreadyLost: true });
		simulateContextLoss(fake.gl);
		expect(fake.calls).toEqual([]);
		await pause(80);
		expect(fake.calls).toEqual(['restore']);
		expect(fake.lost).toBe(false);
	});

	it('keeps the loss event cancelled and records the context as given up when released before it', async () => {
		const fake = fakeContext();
		webgl2Context(fake.canvas, undefined);
		simulateContextLoss(fake.gl);
		releaseContext(fake.gl);
		const lost = fake.fire('webglcontextlost');
		expect(lost.defaultPrevented).toBe(true);
		await pause(80);
		expect(fake.calls).toEqual(['lose']);
		expect(fake.lost).toBe(true);
		await reclaimContext(fake.canvas);
		expect(fake.calls).toEqual(['lose', 'restore']);
	});

	it('does not restore when released after the loss event and before the restore timer', async () => {
		const fake = fakeContext();
		webgl2Context(fake.canvas, undefined);
		simulateContextLoss(fake.gl);
		fake.fire('webglcontextlost');
		releaseContext(fake.gl);
		await pause(80);
		expect(fake.calls).toEqual(['lose']);
		await reclaimContext(fake.canvas);
		expect(fake.calls).toEqual(['lose', 'restore']);
	});

	it('gives the context up after a restore that was already in flight', async () => {
		const fake = fakeContext({ defer: true });
		webgl2Context(fake.canvas, undefined);
		simulateContextLoss(fake.gl);
		fake.fire('webglcontextlost');
		await pause(80);
		expect(fake.calls).toEqual(['lose', 'restore']);
		releaseContext(fake.gl);
		fake.completeRestore();
		await pause(20);
		expect(fake.calls).toEqual(['lose', 'restore', 'lose']);
		expect(fake.lost).toBe(true);
	});

	it('stops waiting for a restore that never comes, so a later loss can be restored', async () => {
		const fake = fakeContext({ restoreFails: true });
		simulateContextLoss(fake.gl);
		fake.fire('webglcontextlost');
		await pause(80);
		expect(fake.calls).toEqual(['lose', 'restore']);
		await pause(1100);
		fake.setRestoreFails(false);
		simulateContextLoss(fake.gl);
		await pause(100);
		expect(fake.calls).toEqual(['lose', 'restore', 'restore']);
		expect(fake.lost).toBe(false);
	});
});
