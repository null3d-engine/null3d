// The streams host service, web side. Compression, decompression and writable sinks use the
// browser's stream classes when present.

import type { HostStreams, HostTransformStreamLike, HostWritableLike } from '../types.ts';
import { utf8Encode } from './text.ts';

type Chunk = ArrayBuffer | ArrayBufferView | string;

function chunkBuffer(chunk: Chunk): ArrayBuffer {
	if (chunk instanceof ArrayBuffer) return chunk;
	if (ArrayBuffer.isView(chunk)) {
		const view = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
		const copy = new Uint8Array(view.byteLength);
		copy.set(view);
		return copy.buffer;
	}
	if (typeof chunk === 'string') {
		const bytes = utf8Encode(chunk);
		const copy = new Uint8Array(bytes.byteLength);
		copy.set(bytes);
		return copy.buffer;
	}
	throw new TypeError('a writable sink chunk must be bytes or text.');
}

class WebWritableSink implements HostWritableLike {
	private writer: WritableStreamDefaultWriter<unknown> | undefined;

	constructor(private readonly stream: WritableStream<unknown>) {}

	private getWriter(): WritableStreamDefaultWriter<unknown> {
		if (this.writer === undefined) this.writer = this.stream.getWriter();
		return this.writer;
	}

	async write(chunk: Chunk): Promise<void> {
		await this.getWriter().write(chunk);
	}

	async close(): Promise<void> {
		await this.getWriter().close();
	}

	async abort(reason?: unknown): Promise<void> {
		await this.getWriter().abort(reason);
	}
}

/** Makes the web streams service. */
export function createWebStreamsService(): HostStreams {
	return {
		available(): boolean {
			const globals = globalThis as {
				DecompressionStream?: unknown;
				CompressionStream?: unknown;
			};
			return (
				typeof globals.DecompressionStream === 'function' ||
				typeof globals.CompressionStream === 'function'
			);
		},
		decompression(format: string): HostTransformStreamLike | undefined {
			const Constructor = (globalThis as { DecompressionStream?: new (format: string) => unknown })
				.DecompressionStream;
			if (typeof Constructor !== 'function') return undefined;
			return new Constructor(String(format)) as HostTransformStreamLike;
		},
		compression(format: string): HostTransformStreamLike | undefined {
			const Constructor = (globalThis as { CompressionStream?: new (format: string) => unknown })
				.CompressionStream;
			if (typeof Constructor !== 'function') return undefined;
			return new Constructor(String(format)) as HostTransformStreamLike;
		},
		createWritableSink(
			write: (chunk: ArrayBuffer) => void | Promise<void>,
		): HostWritableLike | undefined {
			if (typeof write !== 'function') throw new TypeError('a writable sink expects a function.');
			const WritableStreamType = (globalThis as { WritableStream?: typeof WritableStream })
				.WritableStream;
			if (typeof WritableStreamType !== 'function') return undefined;
			const stream = new WritableStreamType<unknown>({
				write(chunk: unknown) {
					return write(chunkBuffer(chunk as Chunk));
				},
			});
			return new WebWritableSink(stream);
		},
	};
}
