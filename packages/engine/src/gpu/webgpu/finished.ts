// Proves that a WebGPU device is alive behind the frames drawn so far. The queue's own promise for
// finished work also resolves for a device that was lost with the frame. So the GPU copies a known
// value after the frame, and the thread that draws reads it back: a lost device never returns it
// (D-485). It runs once for a device and once after each return of the player, not for each frame.

import { mappedRange, retryWait } from './mapped';

const PROOF = 1;

/**
 * The times that the proof asks a device that is not lost. The browser can fail a map, or refuse
 * the mapped bytes, while its GPU process is busy for long, and the device then still lives.
 */
export const PROOF_TRIES = 20;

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
		return new Uint32Array(mappedRange(to, 4))[0] === PROOF;
	};
	let lost = false;
	const loss = device.lost.then(() => {
		lost = true;
		return false;
	});
	try {
		for (let tries = 1; ; tries++) {
			try {
				// A host may leave the read of a lost device without an answer, so the loss ends the
				// wait too.
				return await Promise.race([read(), loss]);
			} catch {
				await Promise.race([retryWait(), loss]);
				if (lost || tries === PROOF_TRIES) return false;
				to.unmap();
			}
		}
	} finally {
		from.destroy();
		to.destroy();
	}
}
