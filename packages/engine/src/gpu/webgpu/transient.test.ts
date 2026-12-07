import { afterEach, describe, expect, it } from 'bun:test';
import {
	TEXTURE_USAGE_RENDER_ATTACHMENT,
	TEXTURE_USAGE_TRANSIENT_ATTACHMENT,
} from '../../generated/gpu';
import { probeTransientAttachments } from './transient';

const scope = globalThis as { GPUTextureUsage?: unknown };
const before = scope.GPUTextureUsage;
afterEach(() => {
	if (before === undefined) delete scope.GPUTextureUsage;
	else scope.GPUTextureUsage = before;
});

/** A device that makes the texture, refuses it, or throws. */
function fakeDevice(outcome: 'accepted' | 'rejected' | 'thrown') {
	const made: GPUTextureDescriptor[] = [];
	const device = {
		pushErrorScope() {},
		popErrorScope: () => Promise.resolve(outcome === 'rejected' ? new Error('validation') : null),
		createTexture(descriptor: GPUTextureDescriptor) {
			made.push(descriptor);
			if (outcome === 'thrown') throw new Error('the device is lost');
			return { destroy() {} };
		},
	};
	return { device: device as unknown as GPUDevice, made };
}

describe('the transient attachment probe', () => {
	it('asks the device to make a texture with the usage, and takes its answer', async () => {
		scope.GPUTextureUsage = { TRANSIENT_ATTACHMENT: TEXTURE_USAGE_TRANSIENT_ATTACHMENT };
		for (const outcome of ['accepted', 'rejected', 'thrown'] as const) {
			const { device, made } = fakeDevice(outcome);
			expect(await probeTransientAttachments(device)).toBe(outcome === 'accepted');
			if (outcome !== 'thrown')
				expect(made[0]?.usage).toBe(
					TEXTURE_USAGE_TRANSIENT_ATTACHMENT | TEXTURE_USAGE_RENDER_ATTACHMENT,
				);
		}
	});

	it('reports no transient attachments where the browser lacks the usage', async () => {
		scope.GPUTextureUsage = {
			RENDER_ATTACHMENT: TEXTURE_USAGE_RENDER_ATTACHMENT,
		};
		const { device, made } = fakeDevice('accepted');
		expect(await probeTransientAttachments(device)).toBe(false);
		expect(made).toEqual([]);
	});
});
