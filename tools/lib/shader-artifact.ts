// The built shader set as one release asset, and the record that the engine package carries so that
// the Vite plugin can find and verify it. The asset is a tar of the shader modules at the archive
// root, Brotli-compressed at the highest quality. Every field of each tar header is fixed and the
// names are sorted, and the cores compress pieces of a fixed size, so the same module set always gives
// the same bytes and the same SHA-256.
//
// The tar uses GNU long-name entries for the module names that ustar's 100-byte name field cannot
// hold. Those names are flat, so a ustar prefix cannot carry them. GNU tar, bsdtar and the tar
// libraries that plugins use read the long-name entry.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	closeSync,
	createReadStream,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { constants, createBrotliCompress, createBrotliDecompress } from 'node:zlib';
import { isShaderModule, MODULE_DIR } from './shader-modules';

/** A tar block, and the size of each field of its header. */
const BLOCK = 512;
/** The name that a GNU long-name entry carries, before the real entry's header. */
const LONG_NAME = '././@LongLink';

/** The file name of a release's shader set. */
export function shaderArtifactFile(tag: string): string {
	return `${tag}-shaders.tar.br`;
}

/** The address from which a release serves its shader set. */
export function shaderArtifactUrl(repo: string, tag: string, file: string): string {
	return `https://github.com/${repo}/releases/download/${tag}/${file}`;
}

/** What the engine package records about the release's shader set. */
export interface ShaderArtifact {
	readonly tag: string;
	readonly file: string;
	readonly url: string;
	readonly sha256: string;
}

/**
 * The record that the engine package carries. It gives the fields in a fixed order, so the file's
 * text depends only on its values.
 */
export function shaderArtifactRecord(options: {
	readonly tag: string;
	readonly repo: string;
	readonly sha256: string;
}): ShaderArtifact {
	const file = shaderArtifactFile(options.tag);
	if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(options.tag))
		throw new Error(`the tag "${options.tag}" is not a version or a branch name`);
	if (!/^[^/\s]+\/[^/\s]+$/.test(options.repo))
		throw new Error(`the repository "${options.repo}" is not in the form owner/name`);
	if (!/^[0-9a-f]{64}$/.test(options.sha256))
		throw new Error(`the SHA-256 "${options.sha256}" is not 64 lowercase hexadecimal digits`);
	return {
		tag: options.tag,
		file,
		url: shaderArtifactUrl(options.repo, options.tag, file),
		sha256: options.sha256,
	};
}

/** Writes the record as one line, which is the form that the plugin's schema reads. */
export function writeShaderArtifact(path: string, record: ShaderArtifact): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(record)}\n`);
}

/** The SHA-256 of a file, in lowercase hexadecimal. */
export function hashFile(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** The names of the shader modules in this checkout, in the order that the archive holds them. */
export function shaderModuleNames(root: string): string[] {
	return readdirSync(join(root, MODULE_DIR)).filter(isShaderModule).sort();
}

/** An octal field of a tar header: its digits, then the terminator byte. */
function octal(value: number, width: number): string {
	const digits = value.toString(8);
	if (digits.length > width - 1) throw new Error(`${value} does not fit a ${width}-byte tar field`);
	return `${digits.padStart(width - 1, '0')}\0`;
}

/** A name in the two fields of a header: a flat name, or one that a slash splits. */
function headerName(name: string): { name: string; prefix: string } {
	if (Buffer.byteLength(name) <= 100) return { name, prefix: '' };
	for (let at = name.indexOf('/'); at !== -1; at = name.indexOf('/', at + 1)) {
		const prefix = name.slice(0, at);
		const rest = name.slice(at + 1);
		if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(rest) <= 100)
			return { name: rest, prefix };
	}
	return { name, prefix: '' };
}

/**
 * A tar header with every value that a build's tree does not decide fixed: the owner and the group
 * are zero, the modification time is the epoch, and the device numbers are zero. The mode is the
 * file's own, as GNU tar records it without a mode option. A name too long for the field keeps its
 * first 100 bytes here and travels in a long-name entry before this header.
 */
function tarHeader(name: string, size: number, mode: number, type = '0'): Buffer {
	const header = Buffer.alloc(BLOCK);
	const split = headerName(name);
	header.write(split.name.slice(0, 100), 0, 100, 'utf8');
	header.write(octal(mode, 8), 100, 8, 'latin1');
	header.write(octal(0, 8), 108, 8, 'latin1');
	header.write(octal(0, 8), 116, 8, 'latin1');
	header.write(octal(size, 12), 124, 12, 'latin1');
	header.write(octal(0, 12), 136, 12, 'latin1');
	// The checksum sums the header with its own field read as spaces.
	header.write('        ', 148, 8, 'latin1');
	header.write(type, 156, 1, 'latin1');
	header.write('ustar\0', 257, 6, 'latin1');
	header.write('00', 263, 2, 'latin1');
	header.write(split.prefix, 345, 155, 'utf8');
	let sum = 0;
	for (const byte of header) sum += byte;
	header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
	return header;
}

/** The zero bytes that fill a block past `size` bytes of data. */
function padding(size: number): Buffer {
	const rest = size % BLOCK;
	return rest === 0 ? Buffer.alloc(0) : Buffer.alloc(BLOCK - rest);
}

/** The header of one file, and the long-name entry that a name over 100 bytes needs. */
function* fileHeader(name: string, size: number, mode: number): Generator<Buffer> {
	if (Buffer.byteLength(name) > 100) {
		const long = Buffer.from(`${name}\0`, 'utf8');
		yield tarHeader(LONG_NAME, long.length, 0o644, 'L');
		yield long;
		yield padding(long.length);
	}
	yield tarHeader(name, size, mode);
}

/**
 * Called as each piece of the archive is compressed, with the bytes of the tar compressed so far
 * and the tar's size.
 */
export type ArchiveProgress = (done: number, total: number) => void;

/**
 * How much of the tar each compressor takes. A piece starts with an empty window, so a smaller piece
 * packs a little worse. The size is fixed, so the archive's bytes never depend on the machine.
 */
const PIECE = 64 << 20;
/**
 * Brotli's parameter for a compressor that goes on with a stream that another one started
 * (`BROTLI_PARAM_STREAM_OFFSET` in brotli/encode.h). Its value is the bytes that came before, at
 * most 2^30: the compressor then writes no stream header, and never refers to what it did not see.
 * `node:zlib` has no name for it. Node refuses the number, and Bun, which runs the tools, takes it.
 */
const STREAM_OFFSET = 9;
const MOST_OFFSET = 1 << 30;

/**
 * Compresses one piece of a Brotli stream, whose data starts at `offset`. The pieces of a stream,
 * joined in order, are one stream that every Brotli decoder reads. Each piece but the last ends on
 * a whole byte and leaves the stream open.
 */
export function compressPiece(data: Buffer, offset: number, last: boolean): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const params: Record<number, number> = {
			[constants.BROTLI_PARAM_QUALITY]: 11,
			[constants.BROTLI_PARAM_LGWIN]: 22,
		};
		if (offset > 0) params[STREAM_OFFSET] = Math.min(offset, MOST_OFFSET);
		const compressor = createBrotliCompress({ params });
		const out: Buffer[] = [];
		compressor.on('data', (chunk: Buffer) => out.push(chunk));
		compressor.on('error', reject);
		if (last) {
			compressor.on('end', () => resolve(Buffer.concat(out)));
			compressor.end(data);
			return;
		}
		compressor.write(data);
		compressor.flush(constants.BROTLI_OPERATION_FLUSH, () => {
			resolve(Buffer.concat(out));
			compressor.destroy();
		});
	});
}

/**
 * Cuts a stream of blocks into pieces of `size` bytes, the last one shorter or as long. A piece goes
 * out only when more data follows it, so the last is never empty: an empty one would add a byte
 * after the end of the Brotli stream, on which a streaming decoder can stop.
 */
async function* pieces(blocks: AsyncIterable<Buffer>, size: number): AsyncGenerator<Buffer> {
	let held: Buffer[] = [];
	let length = 0;
	for await (let block of blocks) {
		while (length + block.length > size) {
			const take = size - length;
			yield Buffer.concat([...held, block.subarray(0, take)]);
			block = block.subarray(take);
			held = [];
			length = 0;
		}
		held.push(block);
		length += block.length;
	}
	yield Buffer.concat(held);
}

/**
 * Writes the tar of the shader modules in `root` into `out` and returns its SHA-256. The tar is cut
 * into pieces that every core compresses at once: one core takes three quarters of an hour for the
 * set at this quality. Only the pieces in work rest in memory. The finished archive is unpacked and
 * compared with the tar, so a runtime that joins the pieces wrongly stops the release.
 */
export async function createShaderArchive(
	root: string,
	out: string,
	onProgress?: ArchiveProgress,
	pieceSize = PIECE,
): Promise<string> {
	mkdirSync(dirname(out), { recursive: true });
	const folder = join(root, MODULE_DIR);
	const files = shaderModuleNames(root).map((name) => {
		const stat = statSync(join(folder, name));
		return { name, size: stat.size, mode: stat.mode & 0o777 };
	});
	if (files.length === 0) throw new Error(`${MODULE_DIR} holds no shader modules`);
	const blocks = async function* (): AsyncGenerator<Buffer> {
		for (const { name, size, mode } of files) {
			for (const block of fileHeader(name, size, mode)) yield block;
			// A file's data fills whole blocks, and its header already names its true size.
			for await (const chunk of createReadStream(join(folder, name), { highWaterMark: 1 << 20 }))
				yield chunk as Buffer;
			const rest = padding(size);
			if (rest.length > 0) yield rest;
		}
		// The archive ends with two empty blocks.
		yield Buffer.alloc(BLOCK * 2);
	};
	// The tar's size: each file's header, its long-name entry and its data, and the two last blocks.
	const total = files.reduce(
		(sum, { name, size, mode }) =>
			sum +
			[...fileHeader(name, size, mode)].reduce((length, block) => length + block.length, 0) +
			size +
			padding(size).length,
		BLOCK * 2,
	);
	const packed = createHash('sha256');
	const tar = createHash('sha256');
	const file = openSync(out, 'w');
	try {
		let offset = 0;
		let done = 0;
		const waiting: { size: number; compressed: Promise<Buffer> }[] = [];
		const writeFirst = async () => {
			const first = waiting.shift();
			if (!first) return;
			const compressed = await first.compressed;
			packed.update(compressed);
			writeSync(file, compressed);
			done += first.size;
			onProgress?.(done, total);
		};
		for await (const piece of pieces(blocks(), pieceSize)) {
			tar.update(piece);
			const at = offset;
			offset += piece.length;
			const compressed = compressPiece(piece, at, offset === total);
			// The pieces are awaited in order, so a later one may fail before its turn.
			compressed.catch(() => {});
			waiting.push({ size: piece.length, compressed });
			if (waiting.length >= availableParallelism()) await writeFirst();
		}
		while (waiting.length > 0) await writeFirst();
	} finally {
		closeSync(file);
	}
	const unpacked = createHash('sha256');
	await pipeline(
		createReadStream(out),
		createBrotliDecompress(),
		new Writable({
			write(chunk: Buffer, _encoding, written) {
				unpacked.update(chunk);
				written();
			},
		}),
	);
	if (unpacked.digest('hex') !== tar.digest('hex'))
		throw new Error(`${out} does not unpack to the shader modules it was made from`);
	return packed.digest('hex');
}

/**
 * Unpacks an archive that `createShaderArchive` wrote into the shader module folder of `root`, in
 * place of the shader modules there. The set is several gigabytes once unpacked, so the archive
 * streams through the Brotli decoder into the system's tar, and no part of it rests in memory.
 */
export async function unpackShaderArchive(root: string, archive: string): Promise<void> {
	const folder = join(root, MODULE_DIR);
	mkdirSync(folder, { recursive: true });
	for (const name of shaderModuleNames(root)) rmSync(join(folder, name), { force: true });
	const tar = spawn('tar', ['-x', '-f', '-', '-C', folder], {
		stdio: ['pipe', 'inherit', 'inherit'],
	});
	const exited = new Promise<number | null>((resolve, reject) => {
		tar.on('error', reject);
		tar.on('close', resolve);
	});
	const [, status] = await Promise.all([
		pipeline(createReadStream(archive), createBrotliDecompress(), tar.stdin),
		exited,
	]);
	if (status !== 0) throw new Error(`tar could not unpack ${archive}; its output is above`);
}
