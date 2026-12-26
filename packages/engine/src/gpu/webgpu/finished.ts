// Proves that a WebGPU device is alive behind the frames drawn so far. The queue's own promise for
// finished work also resolves for a device that was lost with the frame. So the GPU copies a known
// value after the frame, and the thread that draws reads it back: a lost device never returns it
// (D-485). It runs once for a device and once after each return of the player, not for each frame.

import { LONG_CALL_MS, mappedRange, RETRY_MS, retryWait } from './mapped';

const PROOF = 1;

/**
 * How long, in ms, the refused requests of one proof and the waits after them may last together. The
 * browser can fail a map, or refuse the mapped bytes, while its GPU process is busy for long, and the
 * device then still lives. A refusal can hold the thread that asks for many seconds, so a proof has
 * room for two of those.
 */
export const PROOF_LIMIT_MS = 20_000;

/** The devices whose browser held a thread for long in a refused request, while pipelines built. */
const busy = new WeakSet<GPUDevice>();

/**
 * True when the WebGPU device has finished every command given so far, false when it was lost, or
 * when the browser refused the proof for too long. After a refusal that held the thread for long, no
 * proof asks again while `building` says that pipelines build, as the next request would wait behind
 * them too.
 */
export async function deviceFinished(
	device: GPUDevice,
	building: () => boolean = () => false,
): Promise<boolean> {
	const { COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
	const from = device.createBuffer({ size: 4, usage: COPY_SRC | COPY_DST });
	const to = device.createBuffer({ size: 4, usage: COPY_DST | MAP_READ });
	let lost = false;
	const loss = device.lost.then(() => {
		lost = true;
		return false;
	});
	/** The time that refused requests and the waits after them took, in ms. */
	let refusedMs = 0;
	const read = async () => {
		device.queue.writeBuffer(from, 0, Uint32Array.of(PROOF));
		const encoder = device.createCommandEncoder();
		encoder.copyBufferToBuffer(from, 0, to, 0, 4);
		device.queue.submit([encoder.finish()]);
		await to.mapAsync(GPUMapMode.READ);
		while (!lost && busy.has(device) && building()) await retryWait();
		busy.delete(device);
		const asked = performance.now();
		try {
			return new Uint32Array(mappedRange(to, 4))[0] === PROOF;
		} catch (error) {
			const heldMs = performance.now() - asked;
			refusedMs += heldMs;
			if (heldMs > LONG_CALL_MS) busy.add(device);
			throw error;
		}
	};
	try {
		for (;;) {
			try {
				// A host may leave the read of a lost device without an answer, so the loss ends the
				// wait too.
				return await Promise.race([read(), loss]);
			} catch {
				await Promise.race([retryWait(), loss]);
				refusedMs += RETRY_MS;
				if (lost || refusedMs > PROOF_LIMIT_MS) return false;
				to.unmap();
			}
		}
	} finally {
		from.destroy();
		to.destroy();
	}
}
