import { afterEach, describe, expect, test } from 'bun:test';
import { probeDeviceOnPage } from './gpu-probe.native.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const NAMES = ['GPUTextureUsage', 'navigator'] as const;
const SAVED = new Map<string, PropertyDescriptor | undefined>();

afterEach(() => {
	for (const name of NAMES) {
		const previous = SAVED.get(name);
		if (previous === undefined) Reflect.deleteProperty(GLOBALS, name);
		else Object.defineProperty(GLOBALS, name, previous);
	}
	SAVED.clear();
});

function define(name: (typeof NAMES)[number], value: unknown): void {
	if (!SAVED.has(name)) SAVED.set(name, Object.getOwnPropertyDescriptor(GLOBALS, name));
	Object.defineProperty(GLOBALS, name, { value, writable: true, configurable: true });
}

interface FakeGpu {
	/** The adapter offers no device at all. */
	noAdapter?: boolean;
	/** The device request fails. */
	refusesDevice?: boolean;
	/** The device reports a validation error for a transient texture. */
	refusesTransient?: boolean;
}

/** Installs a GPU whose one adapter offers no packed small float target, and what it saw. */
function fakeGpu(fake: FakeGpu) {
	const seen = { devices: 0, destroyed: 0, usages: [] as number[] };
	define('GPUTextureUsage', { RENDER_ATTACHMENT: 16, TRANSIENT_ATTACHMENT: 32 });
	const device = {
		features: new Set<string>(),
		pushErrorScope() {},
		createTexture(descriptor: { usage: number }) {
			seen.usages.push(descriptor.usage);
			return { destroy() {} };
		},
		popErrorScope: async () => (fake.refusesTransient ? { message: 'invalid usage' } : null),
		destroy() {
			seen.destroyed += 1;
		},
	};
	const adapter = {
		features: new Set<string>(),
		async requestDevice() {
			seen.devices += 1;
			if (fake.refusesDevice) throw new Error('no device');
			return device;
		},
	};
	define('navigator', { gpu: { requestAdapter: async () => (fake.noAdapter ? null : adapter) } });
	return seen;
}

describe('the device probe on the native page thread', () => {
	test('measures memoryless targets on a short-lived device, and releases it', async () => {
		const seen = fakeGpu({});
		expect(await probeDeviceOnPage()).toEqual({
			transientAttachments: true,
			sceneColorRounding: null,
		});
		expect(seen).toEqual({ devices: 1, destroyed: 1, usages: [48] });
	});

	test('reports no memoryless targets where the device refuses them', async () => {
		const seen = fakeGpu({ refusesTransient: true });
		expect(await probeDeviceOnPage()).toEqual({
			transientAttachments: false,
			sceneColorRounding: null,
		});
		expect(seen.destroyed).toBe(1);
	});

	test('answers null without an adapter or a device', async () => {
		fakeGpu({ noAdapter: true });
		expect(await probeDeviceOnPage()).toBeNull();
		fakeGpu({ refusesDevice: true });
		expect(await probeDeviceOnPage()).toBeNull();
	});
});
