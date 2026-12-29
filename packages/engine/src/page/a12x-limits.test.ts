import { describe, expect, it } from 'bun:test';
import { ANTIALIAS_FXAA, LIMIT_INSTANCE_STRIDE } from '../generated/core';
import { A12X_LIMITS, a12xReport } from './a12x-limits';
import {
	type CoreDevice,
	coreDevice,
	type DeviceOptions,
	maxCanvasSize,
	maxInstances,
} from './limits';

/** The options of a page that asks for nothing special. */
const PLAIN: DeviceOptions = {
	copyUploads: false,
	depth: undefined,
	parallelCompile: true,
	freshShaders: false,
	compression: undefined,
	cells: true,
	join: true,
	skinning: 'vertex',
	indexInstances: false,
	direct: 'auto',
	shadowDepthBits: 16,
	hdr: true,
	hdrDisplay: undefined,
	sceneFormat: undefined,
	half: undefined,
	antialias: 'msaa',
	transparent: false,
	depthPrepass: false,
	prepassColor: undefined,
	mirrorPrepass: false,
	largeWorld: false,
	expectedObjects: 0,
	gpuOcclusion: false,
	derivedCache: true,
	occlusionBuffer: undefined,
	occlusionCheck: true,
	permutations: undefined,
	mobile: true,
};

describe('the A12X iPad limits', () => {
	const report = a12xReport();
	const device: CoreDevice = coreDevice('webgpu', report, PLAIN);
	const maxBuffer = A12X_LIMITS.maxBufferSize as number;
	const maxBinding = A12X_LIMITS.maxStorageBufferBindingSize as number;

	it('sizes the largest storage binding inside both the binding and the buffer', () => {
		expect(device.storageBindingBytes).toBe(256 * 1024 * 1024);
		expect(device.storageBindingBytes).toBeLessThanOrEqual(Math.min(maxBuffer, maxBinding));
	});

	it('counts the most objects that the binding holds', () => {
		expect(maxInstances(device)).toBe(device.storageBindingBytes / LIMIT_INSTANCE_STRIDE);
		expect(maxInstances(device) * LIMIT_INSTANCE_STRIDE).toBeLessThanOrEqual(maxBuffer);
	});

	it('keeps the canvas inside the largest 2D texture', () => {
		expect(maxCanvasSize('webgpu', report)).toBeLessThanOrEqual(
			A12X_LIMITS.maxTextureDimension2D as number,
		);
	});

	it('takes the fallback that the device supports', () => {
		// A phone or tablet without transient attachments takes FXAA, whose targets are one sample.
		expect(device.antialias).toBe(ANTIALIAS_FXAA);
		expect(device.storageBindingBytes).toBeLessThanOrEqual(maxBuffer);
	});
});
