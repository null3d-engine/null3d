import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { PIPELINE_REFUSED, SHADER_REFUSED } from '../shared/tier';
import { DeviceLossState, deviceLossText, GpuErrorWatch, GpuReports } from './loss';

/** Stand-ins for the browser's error classes, which Bun lacks. */
class FakeGpuError {
	constructor(readonly message: string) {}
}
class FakeOutOfMemoryError extends FakeGpuError {}

const scope = globalThis as { GPUOutOfMemoryError?: unknown };
beforeAll(() => {
	scope.GPUOutOfMemoryError = FakeOutOfMemoryError;
});
afterAll(() => {
	delete scope.GPUOutOfMemoryError;
});

/** A device whose uncaptured errors the test fires. */
function fakeDevice() {
	const device = {
		onuncapturederror: null as ((event: { error: FakeGpuError }) => void) | null,
		fire(error: FakeGpuError) {
			device.onuncapturederror?.({ error });
		},
	};
	return device;
}

describe('GpuErrorWatch', () => {
	it('reports the first error of each kind once, and counts the rest', () => {
		const device = fakeDevice();
		const reports: [string, string][] = [];
		const watch = new GpuErrorWatch(device as unknown as GPUDevice, (kind, message) =>
			reports.push([kind, message]),
		);
		const warn = console.warn;
		const warnings: unknown[] = [];
		console.warn = (...args: unknown[]) => warnings.push(args);
		try {
			device.fire(new FakeGpuError('Buffer size exceeds the max buffer size limit.'));
			device.fire(new FakeGpuError('Invalid BindGroup.'));
			device.fire(new FakeOutOfMemoryError('Not enough memory left.'));
			device.fire(new FakeOutOfMemoryError('Not enough memory left.'));
			device.fire(new FakeGpuError('Invalid CommandBuffer.'));
		} finally {
			console.warn = warn;
		}
		expect(reports).toEqual([
			['rejected', 'Buffer size exceeds the max buffer size limit.'],
			['memory', 'Not enough memory left.'],
		]);
		expect(watch.repeated).toBe(3);
		// Tests run as a development build, which says once that more errors came.
		expect(warnings).toHaveLength(1);
	});

	it('counts every error as rejected work where the browser lacks the out-of-memory class', () => {
		delete scope.GPUOutOfMemoryError;
		try {
			const device = fakeDevice();
			const reports: string[] = [];
			new GpuErrorWatch(device as unknown as GPUDevice, (kind) => reports.push(kind));
			device.fire(new FakeOutOfMemoryError('Not enough memory left.'));
			expect(reports).toEqual(['rejected']);
		} finally {
			scope.GPUOutOfMemoryError = FakeOutOfMemoryError;
		}
	});
});

describe('GpuReports', () => {
	it("reports a pipeline that the driver refused apart from the device's errors", () => {
		const reports: [string, string][] = [];
		const gpu = new GpuReports((kind, message) => reports.push([kind, message]));
		const warn = console.warn;
		console.warn = () => {};
		try {
			gpu.hear('rejected', 'Invalid BindGroup.');
			gpu.hear('pipeline', 'mesh lit: CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN');
			gpu.hear('pipeline', 'custom material 135: CreateGraphicsPipelines failed');
		} finally {
			console.warn = warn;
		}
		expect(reports).toEqual([
			['rejected', 'Invalid BindGroup.'],
			['pipeline', 'mesh lit: CreateGraphicsPipelines failed with VK_ERROR_UNKNOWN'],
		]);
		expect(gpu.repeated).toBe(1);
	});

	it('reports a refused shader of the engine after the failure of another pipeline', () => {
		const reports: string[] = [];
		const gpu = new GpuReports((_kind, message) => reports.push(message));
		const refused = `mesh lit: ${SHADER_REFUSED}: S0032`;
		gpu.hear('pipeline', 'custom material 135: CreateGraphicsPipelines failed');
		gpu.hear('pipeline', refused);
		expect(reports).toEqual(['custom material 135: CreateGraphicsPipelines failed', refused]);
	});
});

describe('deviceLossText', () => {
	it('recognises a call on a device that is gone, and no other failure', () => {
		for (const message of [
			'GPUTexture.createView: Unable to create view.',
			'GPUCommandEncoder.beginComputePass: Unable to begin compute pass.',
			'GPUDevice.createShaderModule: Unable to make shader module.',
			'Range consisting of offset and length are out of bounds.',
			'GPUDevice lost',
			'out of memory',
		])
			expect(deviceLossText(new Error(message))).toBe(true);
		expect(deviceLossText(new Error('the draw list is truncated at word 12'))).toBe(false);
		expect(deviceLossText('a string failure')).toBe(false);
	});
});

describe('DeviceLossState', () => {
	/** A device whose loss the test settles. */
	function device() {
		let settle: (info: { reason: string; message: string }) => void = () => {};
		const lost = new Promise<{ reason: string; message: string }>((resolve) => {
			settle = resolve;
		});
		return { state: new DeviceLossState({ lost } as GPUDevice), settle };
	}

	it('reports the reason once the browser gives it', async () => {
		const { state, settle } = device();
		const waiting = state.confirm(new Error('GPUTexture.createView: Unable to create view.'));
		settle({ reason: 'unknown', message: 'the GPU process died' });
		expect(await waiting).toBe('the GPU process died');
		expect(state.lost).toBe('the GPU process died');
	});

	it('counts a device the engine destroyed as no loss', async () => {
		const { state, settle } = device();
		settle({ reason: 'destroyed', message: '' });
		await Promise.resolve();
		expect(state.lost).toBeUndefined();
		expect(
			await state.confirm(new Error('GPUTexture.createView: Unable to create view.')),
		).toBeUndefined();
	});

	it('waits for a loss that explains a refused shader of the engine', async () => {
		for (const words of [SHADER_REFUSED, PIPELINE_REFUSED]) {
			const { state, settle } = device();
			const waiting = state.confirm(new Error(`mesh lit: ${words}: invalid pipeline`));
			settle({ reason: 'unknown', message: 'the GPU process died' });
			expect(await waiting).toBe('the GPU process died');
		}
	});

	it('keeps a failure that no loss explains', async () => {
		const { state } = device();
		expect(await state.confirm(new Error('the draw list is truncated at word 12'))).toBeUndefined();
	});
});
