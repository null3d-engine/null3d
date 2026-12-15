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

/** True when this context offers decompression, or a named format when given. */
export function decompressionAvailable(format?: string): boolean {
	const Constructor = (globalThis as { DecompressionStream?: new (format: string) => unknown })
		.DecompressionStream;
	if (typeof Constructor !== 'function') return false;
	if (format === undefined) return true;
	try {
		new Constructor(format);
		return true;
	} catch {
		return false;
	}
}

/** True when this context offers compression. */
export function compressionAvailable(): boolean {
	return typeof (globalThis as { CompressionStream?: unknown }).CompressionStream === 'function';
}

/** Limits the plain bytes that a decompression keeps. */
export interface DecompressLimit {
	/** Largest plain byte count, or a function of the first `headBytes` plain bytes. */
	limit: number | ((head: Uint8Array) => number);
	/** Plain bytes the limit function reads first. The default is 16. */
	headBytes?: number;
}

/** A decompression's plain bytes, and true when the limit stopped the stream early. */
export interface DecompressResult {
	bytes: Uint8Array;
	more: boolean;
}

function joined(parts: readonly Uint8Array[], length: number): Uint8Array {
	if (parts.length === 1 && (parts[0] as Uint8Array).length >= length)
		return (parts[0] as Uint8Array).subarray(0, length);
	const out = new Uint8Array(length);
	let at = 0;
	for (const part of parts) {
		if (at >= length) break;
		const take = part.subarray(0, length - at);
		out.set(take, at);
		at += take.length;
	}
	return out;
}

/** Decompresses `bytes` with `format`, up to `limit` when given. */
export async function decompress(
	format: string,
	bytes: Uint8Array,
	limit?: DecompressLimit,
): Promise<DecompressResult> {
	if (!decompressionAvailable())
		throw new Error(`null3D: this context has no DecompressionStream.`);
	const Constructor = (
		globalThis as {
			DecompressionStream: new (format: string) => TransformStream<Uint8Array, Uint8Array>;
		}
	).DecompressionStream;
	let stream: ReadableStream<Uint8Array>;
	try {
		stream = new globalThis.Blob([bytes as unknown as string])
			.stream()
			.pipeThrough(new Constructor(format));
	} catch {
		throw new Error(`null3D: this context cannot decompress ${format}.`);
	}
	const reader = stream.getReader();
	const parts: Uint8Array[] = [];
	const limitOf = typeof limit?.limit === 'function' ? limit.limit : undefined;
	const headBytes = limit?.headBytes ?? 16;
	let measured = limitOf === undefined;
	let total = 0;
	let most = typeof limit?.limit === 'number' ? limit.limit : Number.POSITIVE_INFINITY;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			parts.push(value);
			total += value.length;
			if (!measured && limitOf !== undefined && total >= headBytes) {
				most = limitOf(joined(parts, headBytes));
				measured = true;
			}
			if (total > most) {
				await reader.cancel();
				return { bytes: joined(parts, most), more: true };
			}
		}
	} catch (error) {
		await reader.cancel().catch(() => undefined);
		throw error;
	}
	return { bytes: joined(parts, total), more: false };
}

/** Compresses `bytes` with `format`. */
export async function compress(format: string, bytes: Uint8Array): Promise<Uint8Array> {
	const Constructor = (
		globalThis as {
			CompressionStream?: new (format: string) => TransformStream<Uint8Array, Uint8Array>;
		}
	).CompressionStream;
	if (typeof Constructor !== 'function')
		throw new Error('null3D: this context has no CompressionStream.');
	const stream = new globalThis.Blob([bytes as unknown as string])
		.stream()
		.pipeThrough(new Constructor(format));
	const reader = stream.getReader();
	const parts: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		parts.push(value);
		total += value.length;
	}
	return joined(parts, total);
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
			return decompressionAvailable() || compressionAvailable();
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
