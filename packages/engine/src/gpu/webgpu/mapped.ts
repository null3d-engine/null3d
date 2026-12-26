// The memory of a mapped GPU buffer. Safari asks its GPU process for it with a message that waits
// behind the pipeline builds before it, and it gives up after a fixed time. The device lives on. The
// call then throws for a buffer that was mapped again, and gives an empty range, with no error, for
// one that was mapped at its creation. Every caller of this module treats both as memory that it did
// not get, and keeps its data.

/** How long, in ms, a read that got no memory waits before it asks again. */
export const RETRY_MS = 100;

/** The times that a read asks for its bytes before it gives up. */
export const READ_TRIES = 3;

/**
 * How long, in ms, a failed call for the mapped bytes may hold the thread for the read to try again.
 * Safari can hold it for many seconds before it fails, and another try could hold it as long.
 */
export const LONG_CALL_MS = 1000;

/**
 * The `size` bytes of the mapped `buffer` from `offset`. It throws when the browser refuses them or
 * gives fewer, so an empty range never passes for data. The buffer stays mapped for the caller to
 * unmap or destroy.
 */
export function mappedRange(buffer: GPUBuffer, size: number, offset = 0): ArrayBuffer {
	const range = buffer.getMappedRange(offset, size);
	if (range.byteLength < size)
		throw new Error(
			`the browser gave ${range.byteLength} of the ${size} bytes of a mapped GPU buffer`,
		);
	return range;
}

/** Resolves after the wait between two tries. */
export const retryWait = (): Promise<void> => new Promise((wake) => setTimeout(wake, RETRY_MS));

/**
 * Maps `buffer` for reading, and gives its first `size` bytes. Where the browser maps it and then
 * refuses the bytes, it maps the buffer again a little later. The bytes live until the caller unmaps
 * or destroys the buffer. A map that fails is not tried again.
 */
export async function readMapped(buffer: GPUBuffer, size: number): Promise<ArrayBuffer> {
	for (let failures = 1; ; failures++) {
		await buffer.mapAsync(GPUMapMode.READ);
		const asked = performance.now();
		try {
			return mappedRange(buffer, size);
		} catch (error) {
			buffer.unmap();
			if (failures === READ_TRIES || performance.now() - asked > LONG_CALL_MS) throw error;
			await retryWait();
		}
	}
}
