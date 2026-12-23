import { describe, expect, it } from 'bun:test';
import type { GpuPath } from '../shared/tier';
import { expectedPath, type PathWishes } from './core-path';

/** A browser that gives `adapter`, and counts how often the page asked it. */
function browser(adapter: unknown) {
	const asked = { count: 0 };
	const requestAdapter = async () => {
		asked.count++;
		return adapter;
	};
	return { asked, gpu: { requestAdapter } as unknown as GPU };
}

const BOTH = (_: GpuPath) => true;
const wishes = (own: Partial<PathWishes> = {}): PathWishes => ({
	wanted: 'auto',
	webgl2First: false,
	ships: BOTH,
	...own,
});

describe('expectedPath', () => {
	it('follows the adapter that the browser gives', async () => {
		expect(await expectedPath(wishes(), browser({}).gpu)).toBe('webgpu');
		expect(await expectedPath(wishes(), browser(null).gpu)).toBe('webgl2');
		const failing = { requestAdapter: () => Promise.reject(new Error('lost')) } as unknown as GPU;
		expect(await expectedPath(wishes(), failing)).toBe('webgl2');
	});

	it('asks for no adapter where a switch, an earlier failure or the build decides', async () => {
		const { asked, gpu } = browser({});
		const only = (path: GpuPath) => (other: GpuPath) => other === path;
		expect(await expectedPath(wishes({ wanted: 'webgl2' }), gpu)).toBe('webgl2');
		expect(await expectedPath(wishes({ wanted: 'webgpu' }), gpu)).toBe('webgpu');
		expect(await expectedPath(wishes({ wanted: 'compat' }), gpu)).toBe('webgpu');
		expect(await expectedPath(wishes({ webgl2First: true }), gpu)).toBe('webgl2');
		expect(await expectedPath(wishes({ ships: only('webgpu') }), gpu)).toBe('webgpu');
		expect(await expectedPath(wishes({ ships: only('webgl2') }), gpu)).toBe('webgl2');
		expect(asked.count).toBe(0);
	});
});
