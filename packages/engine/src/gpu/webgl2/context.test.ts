import { describe, expect, it } from 'bun:test';
import { simulateContextLoss } from './context';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('simulateContextLoss', () => {
	it('waits for the context lost event before restoring the context', async () => {
		const calls: string[] = [];
		let lost = false;
		const canvas = new EventTarget();
		const lose = {
			loseContext() {
				lost = true;
				calls.push('lose');
			},
			restoreContext() {
				lost = false;
				calls.push('restore');
			},
		};
		const gl = {
			canvas,
			isContextLost: () => lost,
			getExtension: (name: string) => (name === 'WEBGL_lose_context' ? lose : null),
		} as unknown as WebGL2RenderingContext;
		simulateContextLoss(gl);
		expect(calls).toEqual(['lose']);
		await pause(80);
		expect(calls).toEqual(['lose']);
		canvas.dispatchEvent(new Event('webglcontextlost'));
		await pause(80);
		expect(calls).toEqual(['lose', 'restore']);
	});
});
