import { describe, expect, it } from 'bun:test';
import type { NativeGpuReplayHooks } from '../types';
import { useNativeReplay } from './gpu-replay.native';

const hooks = (abi: number): NativeGpuReplayHooks => ({
	abi,
	create: () => {
		throw new Error('not called');
	},
});
const plain = 'https://appassets.androidplatform.net/';

describe('native replay selection', () => {
	it('uses the native backend only with the supported ABI', () => {
		expect(useNativeReplay(hooks(1), undefined, plain)).toBe(true);
		expect(useNativeReplay(hooks(2), undefined, plain)).toBe(false);
		expect(useNativeReplay(undefined, undefined, plain)).toBe(false);
	});

	it('keeps the TypeScript backend for the rollback switch and query', () => {
		expect(useNativeReplay(hooks(1), 'ts', plain)).toBe(false);
		expect(useNativeReplay(hooks(1), false, plain)).toBe(false);
		expect(useNativeReplay(hooks(1), undefined, `${plain}?gpu-replay=ts`)).toBe(false);
		expect(useNativeReplay(hooks(1), undefined, `${plain}?a=1&gpu-replay=ts&b=2`)).toBe(false);
		expect(useNativeReplay(hooks(1), undefined, `${plain}?gpu-replay=tsx`)).toBe(true);
	});

	it('lets the global flag force the native backend', () => {
		expect(useNativeReplay(hooks(1), 'native', `${plain}?gpu-replay=ts`)).toBe(true);
		expect(useNativeReplay(hooks(1), true, `${plain}?gpu-replay=ts`)).toBe(true);
		expect(useNativeReplay(hooks(2), 'native', plain)).toBe(false);
	});
});
