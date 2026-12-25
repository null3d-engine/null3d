// Proves that a WebGPU device is alive behind the frames drawn so far. The queue's own promise for
// finished work also resolves for a device that was lost with the frame. So the GPU copies a known
// value after the frame, and the thread that draws reads it back: a lost device never returns it
// (D-485). It runs once for a device and once after each return of the player, not for each frame.

import { GPUBufferUsage, GPUMapMode } from '../../host/services/gpu';

const PROOF = 1;

/** True when the WebGPU device has finished every command given so far, false when it was lost. */
export async function deviceFinished(device: GPUDevice): Promise<boolean> {
	const { COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
	const from = device.createBuffer({ size: 4, usage: COPY_SRC | COPY_DST });
	const to = device.createBuffer({ size: 4, usage: COPY_DST | MAP_READ });
	const read = async () => {
		device.queue.writeBuffer(from, 0, Uint32Array.of(PROOF));
		const encoder = device.createCommandEncoder();
		encoder.copyBufferToBuffer(from, 0, to, 0, 4);
		device.queue.submit([encoder.finish()]);
		await to.mapAsync(GPUMapMode.READ);
		return new Uint32Array(to.getMappedRange())[0] === PROOF;
	};
	try {
		// A host may leave the read of a lost device without an answer, so the loss ends the wait too.
		return await Promise.race([read(), device.lost.then(() => false)]);
	} catch {
		return false;
	} finally {
		from.destroy();
		to.destroy();
	}
}
