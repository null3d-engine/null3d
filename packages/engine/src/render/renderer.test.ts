import { describe, expect, it, spyOn } from 'bun:test';
import {
	LIMIT_MAX_USEFUL_BINDING_BYTES,
	LIMIT_PORTABLE_BUFFER_BYTES,
	LIMIT_PORTABLE_STORAGE_BINDING_BYTES,
} from '../generated/core';
import { FORMAT_RG11B10_UFLOAT, PERMUTATION_HALF } from '../generated/gpu';
import { releaseContext, webgl2Context } from '../gpu/webgl2/context';
import { A12X_LIMITS } from '../page/a12x-limits';
import { type CoreDevice, storageBindingBytes } from '../page/limits';
import { createMetricsBuffer, headerTimes, MetricsReader } from '../shared/metrics';
import {
	createRenderer,
	EarlyStart,
	type PathShaders,
	pathOf,
	type RenderCanvas,
} from './renderer';
import { timeFence } from './webgl2-renderers';
import { timeEmpty } from './webgpu-renderers';

type ContextRequest = { type: string; settings: unknown };

/**
 * A canvas that records each request for a context. Like a browser's canvas, it keeps the first
 * request's context, whose settings later requests cannot change. `loseContext` and
 * `restoreContext` act out a loss as a browser does: the context counts as lost at once, and the
 * event follows. The context's `WEBGL_lose_context` acts as a browser's does: its loss event runs
 * in a later task, and a restore works only after that event ran and was cancelled. With
 * `refuseLater`, it refuses every request after the first, as Firefox's offscreen canvas in a worker
 * does.
 */
function fakeCanvas({ refuseLater = false } = {}) {
	const requests: ContextRequest[] = [];
	let lost = false;
	let restorable = false;
	const canvas = Object.assign(new EventTarget(), {
		width: 300,
		height: 150,
		getContext(type: string, settings?: unknown) {
			requests.push({ type, settings });
			if (refuseLater && requests.length > 1)
				throw new DOMException(
					'OffscreenCanvas.getContext: Cannot update created context to different thread',
					'InvalidStateError',
				);
			return context;
		},
	});
	const extension = {
		loseContext() {
			lost = true;
			setTimeout(() => {
				const event = new Event('webglcontextlost', { cancelable: true });
				canvas.dispatchEvent(event);
				restorable = event.defaultPrevented;
			}, 0);
		},
		restoreContext() {
			if (!lost || !restorable) return;
			restorable = false;
			setTimeout(() => {
				lost = false;
				canvas.dispatchEvent(new Event('webglcontextrestored'));
			}, 0);
		},
	};
	const context = {
		canvas,
		isContextLost: () => lost,
		// A lost context has no extensions.
		getExtension: (name: string) => (name === 'WEBGL_lose_context' && !lost ? extension : null),
	};
	return {
		canvas: canvas as unknown as RenderCanvas,
		requests,
		/** Loses the context, and returns the loss event, which a listener may cancel. */
		loseContext() {
			lost = true;
			const event = new Event('webglcontextlost', { cancelable: true });
			canvas.dispatchEvent(event);
			return event;
		},
		restoreContext() {
			lost = false;
			canvas.dispatchEvent(new Event('webglcontextrestored'));
		},
	};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the WebGL2 renderer', () => {
	it('asks the canvas for its context once, with the engine settings, before anything else', async () => {
		const { canvas, requests } = fakeCanvas();
		const renderer = await createRenderer(canvas, {
			tier: 'webgl2',
			device: {} as CoreDevice,
			powerPreference: 'low-power',
		});
		expect(renderer.tier).toBe('webgl2');
		expect(requests).toEqual([
			{
				type: 'webgl2',
				settings: {
					antialias: false,
					alpha: false,
					premultipliedAlpha: true,
					depth: false,
					stencil: false,
					powerPreference: 'low-power',
				},
			},
		]);
	});

	it('asks for alpha on a transparent canvas', async () => {
		const { canvas, requests } = fakeCanvas();
		await createRenderer(canvas, {
			tier: 'webgl2',
			device: { transparent: true } as CoreDevice,
		});
		expect(requests[0]?.settings).toMatchObject({ alpha: true, premultipliedAlpha: true });
	});

	it('keeps a context lost while it starts, waits for it to come back, and hears only later losses', async () => {
		const { canvas, loseContext, restoreContext } = fakeCanvas();
		const starting = createRenderer(canvas, { tier: 'webgl2', device: {} as CoreDevice });
		let started = false;
		void starting.then(() => {
			started = true;
		});
		// Without a cancelled loss event, the browser never offers the context back.
		expect(loseContext().defaultPrevented).toBe(true);
		await settle();
		expect(started).toBe(false);
		restoreContext();
		const renderer = await starting;
		let heard = false;
		void renderer.lost.then(() => {
			heard = true;
		});
		await settle();
		expect(heard).toBe(false);
		expect(loseContext().defaultPrevented).toBe(true);
		await settle();
		expect(heard).toBe(true);
	});

	it('gives the context up when destroyed, and a later renderer on the canvas takes it back', async () => {
		const { canvas } = fakeCanvas();
		const options = { tier: 'webgl2', device: {} as CoreDevice } as const;
		const first = await createRenderer(canvas, options);
		let heard = false;
		void first.lost.then(() => {
			heard = true;
		});
		first.destroy();
		const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
		expect(gl.isContextLost()).toBe(true);
		const second = await createRenderer(canvas, options);
		expect(gl.isContextLost()).toBe(false);
		// The first renderer gave the context up itself, so it heard no loss.
		expect(heard).toBe(false);
		second.destroy();
		expect(gl.isContextLost()).toBe(true);
	});

	it('gives up a context that came back after a loss, and the next renderer takes it back', async () => {
		const { canvas, loseContext, restoreContext } = fakeCanvas();
		const options = { tier: 'webgl2', device: {} as CoreDevice } as const;
		const first = await createRenderer(canvas, options);
		const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
		loseContext();
		await settle();
		restoreContext();
		expect(gl.isContextLost()).toBe(false);
		first.giveUp?.();
		expect(gl.isContextLost()).toBe(true);
		await createRenderer(canvas, options);
		expect(gl.isContextLost()).toBe(false);
	});

	it('gives up a context that comes back only after the stop', async () => {
		const { canvas, loseContext, restoreContext } = fakeCanvas();
		const options = { tier: 'webgl2', device: {} as CoreDevice } as const;
		const first = await createRenderer(canvas, options);
		const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
		loseContext();
		await settle();
		first.giveUp?.();
		first.destroy();
		restoreContext();
		expect(gl.isContextLost()).toBe(true);
		await createRenderer(canvas, options);
		expect(gl.isContextLost()).toBe(false);
	});

	it('leaves a context that comes back late to the renderer that waits for it', async () => {
		const { canvas, loseContext, restoreContext } = fakeCanvas();
		const options = { tier: 'webgl2', device: {} as CoreDevice } as const;
		const first = await createRenderer(canvas, options);
		const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
		loseContext();
		await settle();
		first.destroy();
		const next = createRenderer(canvas, options);
		restoreContext();
		await next;
		expect(gl.isContextLost()).toBe(false);
	});

	it('gives up the canvas own context when the renderer drew through a wrapper of it', async () => {
		const { canvas } = fakeCanvas();
		const gl = webgl2Context(canvas, undefined);
		// A stand-in like call timing's: it reads the canvas, and its extensions are its own.
		releaseContext({ canvas, getExtension: () => null } as unknown as WebGL2RenderingContext);
		expect(gl.isContextLost()).toBe(true);
		await createRenderer(canvas, { tier: 'webgl2', device: {} as CoreDevice });
		expect(gl.isContextLost()).toBe(false);
	});

	it('asks a canvas for its context once, for every renderer on it and every release', async () => {
		const { canvas, requests } = fakeCanvas({ refuseLater: true });
		const options = { tier: 'webgl2', device: {} as CoreDevice } as const;
		const first = await createRenderer(canvas, options);
		first.destroy();
		const second = await createRenderer(canvas, options);
		second.destroy();
		expect(requests.length).toBe(1);
	});
});

describe('the WebGPU renderer', () => {
	/** Gives the thread a WebGPU adapter with `features`, and lists what each device asks for. */
	function fakeGpu(features: string[], reported: Record<string, number | null> = {}) {
		const requests: string[][] = [];
		const limits: Record<string, number>[] = [];
		const adapter = {
			features: new Set(features),
			limits: reported,
			async requestDevice(descriptor: GPUDeviceDescriptor) {
				requests.push([...(descriptor.requiredFeatures ?? [])]);
				limits.push((descriptor.requiredLimits ?? {}) as Record<string, number>);
				throw new Error('the fake adapter makes no device');
			},
		};
		const scope = navigator as { gpu?: unknown };
		const before = scope.gpu;
		Object.defineProperty(navigator, 'gpu', {
			configurable: true,
			value: { requestAdapter: async () => adapter },
		});
		const restore = () =>
			Object.defineProperty(navigator, 'gpu', { configurable: true, value: before });
		return { requests, limits, restore };
	}

	/**
	 * The engine's own buffers follow the device's largest buffer, and the engine asks for that
	 * largest buffer here: the portable limit at least, and the storage binding where a device
	 * offers more. A request that stopped at the portable limit would leave a device with a larger
	 * binding holding buffers it rejects.
	 */
	it('asks the A12X iPad for no limit above its adapter', async () => {
		const { limits, restore } = fakeGpu(['core-features-and-limits'], A12X_LIMITS);
		try {
			const options = {
				tier: 'webgpu' as const,
				device: {
					capabilities: 0,
					storageBindingBytes: storageBindingBytes(A12X_LIMITS),
				} as CoreDevice,
			};
			await expect(createRenderer(fakeCanvas().canvas, options)).rejects.toThrow(
				'the fake adapter makes no device',
			);
			expect(limits[0]?.maxStorageBufferBindingSize).toBeLessThanOrEqual(
				A12X_LIMITS.maxStorageBufferBindingSize as number,
			);
			expect(limits[0]?.maxBufferSize).toBeLessThanOrEqual(A12X_LIMITS.maxBufferSize as number);
			expect(limits[0]?.maxBufferSize).toBeGreaterThanOrEqual(
				limits[0]?.maxStorageBufferBindingSize as number,
			);
		} finally {
			restore();
		}
	});

	it('asks for a largest buffer of at least the engine sizes', async () => {
		for (const binding of [LIMIT_PORTABLE_STORAGE_BINDING_BYTES, LIMIT_MAX_USEFUL_BINDING_BYTES]) {
			const { requests, limits, restore } = fakeGpu(['core-features-and-limits']);
			try {
				const options = {
					tier: 'webgpu' as const,
					device: { capabilities: 0, storageBindingBytes: binding } as CoreDevice,
				};
				await expect(createRenderer(fakeCanvas().canvas, options)).rejects.toThrow(
					'the fake adapter makes no device',
				);
				expect(requests).toHaveLength(1);
				expect(limits[0]?.maxBufferSize).toBeGreaterThanOrEqual(
					Math.max(binding, LIMIT_PORTABLE_BUFFER_BYTES),
				);
			} finally {
				restore();
			}
		}
	});

	for (const [feature, device] of [
		['shader-f16', { shaderBits: PERMUTATION_HALF }],
		['rg11b10ufloat-renderable', { shaderBits: 0, effectsSceneColor: FORMAT_RG11B10_UFLOAT }],
	] as const) {
		it(`fails with a clear message when the adapter lacks ${feature}, which the engine chose`, async () => {
			const { requests, restore } = fakeGpu(['core-features-and-limits']);
			try {
				const options = {
					tier: 'webgpu' as const,
					device: { capabilities: 0, storageBindingBytes: 1 << 27, ...device } as CoreDevice,
				};
				await expect(createRenderer(fakeCanvas().canvas, options)).rejects.toThrow(
					`the GPU adapter lacks the WebGPU feature ${feature}`,
				);
				expect(requests).toEqual([]);
			} finally {
				restore();
			}
		});
	}
});

describe('the early WebGPU device', () => {
	/** A device that the fake adapter made: whether it was destroyed, and a loss to act out. */
	interface FakeDevice {
		destroyed: boolean;
		lost: Promise<unknown>;
		destroy(): void;
		lose(): void;
	}

	/** Gives the thread a WebGPU adapter that makes fake devices, and counts the adapters asked for. */
	function fakeDevices() {
		const made: FakeDevice[] = [];
		const asked = { adapters: 0 };
		const makeDevice = (): FakeDevice => {
			let lose: (info: unknown) => void = () => {};
			const device: FakeDevice = {
				destroyed: false,
				lost: new Promise((resolve) => {
					lose = resolve;
				}),
				destroy() {
					device.destroyed = true;
					lose({ reason: 'destroyed' });
				},
				lose: () => lose({ reason: 'unknown' }),
			};
			made.push(device);
			return device;
		};
		const before = (navigator as { gpu?: unknown }).gpu;
		Object.defineProperty(navigator, 'gpu', {
			configurable: true,
			value: {
				requestAdapter: async () => {
					asked.adapters++;
					return {
						features: new Set(['core-features-and-limits', 'timestamp-query']),
						requestDevice: async () => makeDevice(),
					};
				},
			},
		});
		const restore = () =>
			Object.defineProperty(navigator, 'gpu', { configurable: true, value: before });
		return { made, asked, restore };
	}

	const device = { capabilities: 0, storageBindingBytes: 1 << 27, shaderBits: 0 } as CoreDevice;
	const request = { device, timestamps: true };

	it('gives its device to the first renderer that asks for the same one, once', async () => {
		const { made, asked, restore } = fakeDevices();
		try {
			const early = new EarlyStart();
			early.requestDevice(request);
			const taken = await early.takeDevice({ ...request, device: { ...device } });
			expect(taken?.device).toBe(made[0] as unknown as GPUDevice);
			expect(taken?.tier).toBe('webgpu');
			expect(early.takeDevice(request)).toBeUndefined();
			early.release();
			await settle();
			expect(made.map((d) => d.destroyed)).toEqual([false]);
			expect(asked.adapters).toBe(1);
		} finally {
			restore();
		}
	});

	it('destroys its device when the renderer asks for another one, or when no renderer takes it', async () => {
		const { made, restore } = fakeDevices();
		try {
			const other = new EarlyStart();
			other.requestDevice(request);
			expect(other.takeDevice({ ...request, powerPreference: 'low-power' })).toBeUndefined();
			const untaken = new EarlyStart();
			untaken.requestDevice(request);
			untaken.release();
			await settle();
			expect(made.map((d) => d.destroyed)).toEqual([true, true]);
		} finally {
			restore();
		}
	});

	it('asks again for a device that the browser took away before a renderer took it', async () => {
		const { made, asked, restore } = fakeDevices();
		try {
			const early = new EarlyStart();
			early.requestDevice(request);
			await settle();
			made[0]?.lose();
			await settle();
			const taken = await early.takeDevice(request);
			expect(taken?.device).toBe(made[1] as unknown as GPUDevice);
			expect(asked.adapters).toBe(2);
		} finally {
			restore();
		}
	});

	it('hands the renderer its early device, and destroys it when the renderer fails to start', async () => {
		const { made, asked, restore } = fakeDevices();
		try {
			const early = new EarlyStart();
			early.requestDevice(request);
			const metrics = createMetricsBuffer(true, 0);
			// The fake device has none of a device's calls, so the renderer fails as it starts.
			await expect(
				createRenderer(fakeCanvas().canvas, { tier: 'webgpu', device, metrics, early }),
			).rejects.toThrow();
			await settle();
			expect(asked.adapters).toBe(1);
			expect(made.map((d) => d.destroyed)).toEqual([true]);
			const reader = new MetricsReader(metrics);
			early.steps.publish(headerTimes(metrics));
			expect(reader.drawingStep('adapter')).toBeGreaterThan(0);
			expect(reader.drawingStep('device')).toBeGreaterThanOrEqual(reader.drawingStep('adapter'));
			expect(reader.drawingStep('renderer')).toBe(0);
		} finally {
			restore();
		}
	});
});

describe("a GPU path's shader modules", () => {
	it('imports the device module and a module of first-use features once more after a failed download', async () => {
		const warn = spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const imports = { device: 0, feature: 0 };
			// Each module's first download fails, as a weak network can lose one, and its second arrives.
			const loader =
				<T>(name: keyof typeof imports) =>
				(): Promise<T> =>
					imports[name]++ === 0
						? Promise.reject(new TypeError('Importing a module script failed.'))
						: Promise.resolve({} as T);
			const path = pathOf(
				loader<Awaited<ReturnType<PathShaders['load']>>>('device'),
				loader<Awaited<ReturnType<PathShaders['loadFeature']>>>('feature'),
				() => [],
				{},
			);
			await path.load(0);
			await path.loadFeature('ao', 0);
			expect(imports).toEqual({ device: 2, feature: 2 });
			const notes = warn.mock.calls.map(([note]) => String(note));
			expect(
				notes.filter((note) => note.includes('did not load')).map((note) => note.split(' (')[0]),
			).toEqual([
				"null3D: the device's shaders did not load",
				'null3D: the shaders of ao did not load',
			]);
		} finally {
			warn.mockRestore();
		}
	});
});

describe("the stall probe's timers", () => {
	const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

	it("times an empty submit to the queue's report that the work finished", async () => {
		const submitted: unknown[][] = [];
		let done = (): Promise<unknown> => later(40);
		const device = {
			createCommandEncoder: () => ({ finish: () => 'commands' }),
			queue: {
				submit: (list: unknown[]) => submitted.push([...list]),
				onSubmittedWorkDone: () => {
					// The report covers the work submitted before it was asked for.
					expect(submitted).toEqual([['commands']]);
					return done();
				},
			},
		} as unknown as GPUDevice;
		const ms = await timeEmpty(device);
		expect(ms).toBeGreaterThanOrEqual(35);
		expect(ms).toBeLessThan(1000);
		// A lost device gives no time.
		submitted.length = 0;
		done = () => Promise.reject(new Error('the device was lost'));
		expect(await timeEmpty(device)).toBeUndefined();
	});

	it('times a fence to the first check that finds it signaled, each check in a task of its own', async () => {
		const SIGNALED = 0x9119;
		const calls: string[] = [];
		let signalAt = performance.now() + 40;
		let lost = false;
		const gl = {
			SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
			SYNC_STATUS: 0x9114,
			SIGNALED,
			fenceSync: () => {
				calls.push('fence');
				return {};
			},
			flush: () => calls.push('flush'),
			getSyncParameter: () => {
				calls.push('check');
				if (lost) throw new Error('the context was lost');
				return performance.now() >= signalAt ? SIGNALED : 0x9118;
			},
			deleteSync: () => calls.push('delete'),
		} as unknown as WebGL2RenderingContext;
		const timing = timeFence(gl);
		// The fence is sent to the GPU at once, and checked only in a later task.
		expect(calls).toEqual(['fence', 'flush']);
		const ms = await timing;
		expect(ms).toBeGreaterThanOrEqual(35);
		expect(ms).toBeLessThan(1000);
		expect(calls.filter((call) => call === 'check').length).toBeGreaterThan(1);
		expect(calls.at(-1)).toBe('delete');
		// A lost context gives no time.
		calls.length = 0;
		signalAt = Number.POSITIVE_INFINITY;
		lost = true;
		expect(await timeFence(gl)).toBeUndefined();
		// Nor does a context that makes no fence.
		const none = { ...gl, fenceSync: () => null } as unknown as WebGL2RenderingContext;
		expect(await timeFence(none)).toBeUndefined();
	});
});
