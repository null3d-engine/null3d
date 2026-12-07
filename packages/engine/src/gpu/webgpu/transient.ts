// Whether a device accepts the transient attachment usage. A browser can expose the usage constant
// without accepting it, so the engine asks the device to make a texture with it rather than reading
// the constant alone. A texture marked transient wrongly is an invalid render target, and every
// view and pass made from it fails.

import {
	TEXTURE_USAGE_RENDER_ATTACHMENT,
	TEXTURE_USAGE_TRANSIENT_ATTACHMENT,
} from '../../generated/gpu';

/**
 * True when `device` accepts a 1 x 1 texture with the render attachment and transient attachment
 * usages. A browser without the usage, or whose device refuses it, gets false.
 */
export async function probeTransientAttachments(device: GPUDevice): Promise<boolean> {
	const usage = (globalThis.GPUTextureUsage as unknown as Record<string, number> | undefined)
		?.TRANSIENT_ATTACHMENT;
	if (usage !== TEXTURE_USAGE_TRANSIENT_ATTACHMENT) return false;
	device.pushErrorScope('validation');
	let threw = false;
	try {
		const texture = device.createTexture({
			size: [1, 1, 1],
			format: 'rgba8unorm',
			usage: TEXTURE_USAGE_TRANSIENT_ATTACHMENT | TEXTURE_USAGE_RENDER_ATTACHMENT,
		});
		texture.destroy();
	} catch {
		// A lost device throws here; its error scope still ends below.
		threw = true;
	}
	const error = await device.popErrorScope();
	return !threw && error === null;
}
