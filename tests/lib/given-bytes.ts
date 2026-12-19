// What an object that a page makes from a buffer reads after the page changes the buffer or gives
// it away. The native page's own classes and a browser's must answer the same, so one function
// asks both: the unit test runs it on the native page scope, and the browser test in a page.

/** The classes and calls of a page that the function reads. */
export interface GivenBytesScope {
	Blob: new (
		parts: (ArrayBuffer | Uint8Array<ArrayBuffer> | GivenBytes)[],
	) => { arrayBuffer(): Promise<ArrayBuffer>; slice(start: number, end: number): GivenBytes };
	/** The engine's public service function, which a game calls in place of the class. */
	createBlob(parts: ArrayBuffer[]): GivenBytes;
	Response: new (body: ArrayBuffer | Uint8Array<ArrayBuffer>) => GivenBytes;
	ImageData: new (
		pixels: Uint8ClampedArray<ArrayBuffer>,
		width: number,
	) => { data: Uint8ClampedArray<ArrayBuffer> };
	createImageBitmap(image: unknown): Promise<unknown>;
	structuredClone(value: ArrayBuffer, options: { transfer: ArrayBuffer[] }): ArrayBuffer;
	/** Reads a browser's bitmap back. The native bitmap gives its own pixels, so the app has none. */
	OffscreenCanvas?: new (
		width: number,
		height: number,
	) => {
		getContext(kind: '2d'): {
			drawImage(image: unknown, x: number, y: number): void;
			getImageData(x: number, y: number, width: number, height: number): Pixels;
		};
	};
}

interface Pixels {
	data: Uint8ClampedArray;
}

interface GivenBytes {
	arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * The bytes that each object reads, by what it is and what happened to its buffer. A page runs the
 * function from its source, so it names nothing outside itself.
 */
export async function readGivenBytes(
	scope = globalThis as unknown as GivenBytesScope,
): Promise<Record<string, number[]>> {
	const reads: Record<string, number[]> = {};
	const afterwards: Record<string, (buffer: ArrayBuffer) => void> = {
		changed: (buffer) => new Uint8Array(buffer).fill(99),
		'given away': (buffer) => scope.structuredClone(buffer, { transfer: [buffer] }),
	};
	const makers: Record<string, (buffer: ArrayBuffer) => GivenBytes> = {
		blob: (buffer) => new scope.Blob([buffer]),
		'blob of a view': (buffer) => new scope.Blob([new Uint8Array(buffer, 1, 2)]),
		'slice of a blob': (buffer) => new scope.Blob([buffer]).slice(1, 3),
		'blob of the service': (buffer) => scope.createBlob([buffer]),
		'blob of a service blob': (buffer) => new scope.Blob([scope.createBlob([buffer])]),
		response: (buffer) => new scope.Response(buffer),
		'response of a view': (buffer) => new scope.Response(new Uint8Array(buffer, 1, 2)),
	};
	for (const [what, happens] of Object.entries(afterwards)) {
		for (const [name, make] of Object.entries(makers)) {
			const { buffer } = new Uint8Array([1, 2, 3, 4]);
			const made = make(buffer);
			happens(buffer);
			// An object that lost its bytes reads none, so one answer lists every case that fails.
			const bytes = await made.arrayBuffer().catch(() => new ArrayBuffer(0));
			reads[`${name}, ${what}`] = [...new Uint8Array(bytes)];
		}
		const pixels = new Uint8ClampedArray([10, 20, 30, 255]);
		const asked = scope.createImageBitmap(new scope.ImageData(pixels, 1));
		happens(pixels.buffer);
		const bitmap = await asked;
		const context = scope.OffscreenCanvas && new scope.OffscreenCanvas(1, 1).getContext('2d');
		context?.drawImage(bitmap, 0, 0);
		const { data } = context?.getImageData(0, 0, 1, 1) ?? (bitmap as Pixels);
		reads[`image bitmap, ${what}`] = [...data];
	}
	const pixels = new Uint8ClampedArray([1, 2, 3, 4]);
	const image = new scope.ImageData(pixels, 1);
	pixels.fill(99);
	reads['image data, changed'] = [...image.data];
	return reads;
}

/**
 * What a browser answers: each object keeps the first bytes, but for an ImageData, which shares the
 * pixels that it is made from.
 */
export const GIVEN_BYTES_READ: Record<string, number[]> = {
	...Object.fromEntries(
		['changed', 'given away'].flatMap((what) => [
			[`blob, ${what}`, [1, 2, 3, 4]],
			[`blob of a view, ${what}`, [2, 3]],
			[`slice of a blob, ${what}`, [2, 3]],
			[`blob of the service, ${what}`, [1, 2, 3, 4]],
			[`blob of a service blob, ${what}`, [1, 2, 3, 4]],
			[`response, ${what}`, [1, 2, 3, 4]],
			[`response of a view, ${what}`, [2, 3]],
			[`image bitmap, ${what}`, [10, 20, 30, 255]],
		]),
	),
	'image data, changed': [99, 99, 99, 99],
};
