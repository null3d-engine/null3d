// The engine's shader modules come from the release's asset, not from the package: the built set is
// hundreds of megabytes, which no npm package can carry. A project downloads one Brotli-compressed
// tar, checks it against the hash the installed package names, and unpacks it into a cache that the
// whole machine shares. The archive streams to a file while it is hashed, and once the hash matches
// it streams from that file through the decompressor to the modules' files. So the build never holds
// the archive, which unpacked is gigabytes that a build machine's memory cannot spare beside the
// bundle, and it decompresses nothing that failed the check. A failed download falls back to
// building the modules locally, so this is an accelerator and never a dependency.

import { createHash, randomUUID } from 'node:crypto';
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createBrotliDecompress } from 'node:zlib';

/** What a release asset holds, and what the installed package says about it. */
export interface ShaderArtifact {
	/** The release tag, such as `v0.1.0`. */
	readonly tag: string;
	/** The asset's file name, such as `v0.1.0-shaders.tar.br`. */
	readonly file: string;
	/** The asset's address. */
	readonly url: string;
	/** The SHA-256 of the compressed asset, in lowercase hexadecimal. */
	readonly sha256: string;
}

/** The file in the engine package that names the release's asset. */
export const ARTIFACT_FILE = 'shader-artifact.json';

/** The folder that holds each unpacked set, one for each hash, inside the machine's cache. */
export function engineShadersRoot(): string {
	return join(
		process.env.NULL3D_BUILD_CACHE ?? join(homedir(), '.cache', 'null3d'),
		'engine-shaders',
	);
}

/**
 * A folder of the engine's generated modules to use as they are, named by `NULL3D_ENGINE_SHADERS`.
 * A build of the engine's sources writes the same modules to `packages/engine/src/generated`, so a
 * checkout that has them, and CI's package test, need neither the download nor a build.
 */
export const ENGINE_SHADERS_ENV = 'NULL3D_ENGINE_SHADERS';

/**
 * The record of a set that a project may use. Its name carries the version of the archive reader,
 * so a set that another version of the reader unpacked is downloaded and unpacked again.
 */
const MARKER = '.complete-2';

/**
 * The size of the pieces that the archive's file and the decompressor hand on. Larger pieces than a
 * stream's default take fewer steps through the reader, and the build holds one piece at a time.
 */
const UNPACK_CHUNK = 1 << 20;

/** How the folder of an engine's modules is found: fetched from the release, or built here. */
export interface ShaderSources {
	/** The folder of the release asset's modules, or nothing when it cannot be had. */
	fetch(artifact: ShaderArtifact): Promise<string | undefined>;
	/** The folder of modules built from the engine's own sources. */
	build(): Promise<string | undefined>;
}

/** The answer for each engine package, so the download and the build happen once per build. */
const folders = new Map<string, Promise<string | undefined>>();

/**
 * The folder that holds one engine package's built shader modules. The release asset is used when
 * it can be had; otherwise the modules are built here, so a project without a network still works.
 */
export function engineShaderFolder(
	lib: string,
	sources: ShaderSources,
): Promise<string | undefined> {
	let folder = folders.get(lib);
	if (!folder) {
		folder = (async () => {
			const named = process.env[ENGINE_SHADERS_ENV];
			if (named) {
				const given = resolve(named);
				if (existsSync(join(given, 'shaders.ts'))) return given;
			}
			const artifact = readArtifact(lib);
			if (artifact) {
				const fetched = await sources.fetch(artifact);
				if (fetched) return fetched;
			}
			return sources.build();
		})();
		folders.set(lib, folder);
	}
	return folder;
}

/** Reads the artifact record beside an engine package's `lib` folder, or nothing when it has none. */
export function readArtifact(libFolder: string): ShaderArtifact | undefined {
	const path = join(libFolder, ARTIFACT_FILE);
	try {
		const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<ShaderArtifact>;
		if (
			typeof parsed.tag === 'string' &&
			typeof parsed.file === 'string' &&
			typeof parsed.url === 'string' &&
			typeof parsed.sha256 === 'string' &&
			/^[a-f0-9]{64}$/.test(parsed.sha256)
		)
			return parsed as ShaderArtifact;
	} catch {
		// No record, or one that cannot be read: the caller builds the modules locally instead.
	}
	return undefined;
}

/**
 * How long a download may go without a byte before it fails, well under the age at which another
 * build removes its file as a killed build's.
 */
const DOWNLOAD_IDLE_MS = 5 * 60 * 1000;

/**
 * The folder that holds the modules of `artifact`, downloading and unpacking them when the cache
 * has none. It returns nothing when the download fails, stalls for `idleMs` without a byte, or
 * brings bytes that do not match the hash, and the caller then builds the modules itself.
 */
export async function ensureEngineShaders(
	artifact: ShaderArtifact,
	report: (message: string) => void,
	idleMs = DOWNLOAD_IDLE_MS,
): Promise<string | undefined> {
	const root = engineShadersRoot();
	const folder = join(root, artifact.sha256);
	if (existsSync(join(folder, MARKER))) return folder;
	removeStalePartials(root);
	const archive = partialPath(folder, 'download');
	const stall = new AbortController();
	let idle: ReturnType<typeof setTimeout> | undefined;
	/** Starts the wait for the next byte again. */
	const waitForBytes = () => {
		clearTimeout(idle);
		idle = setTimeout(
			() => stall.abort(new Error(`no bytes arrived for ${Math.round(idleMs / 1000)} s`)),
			idleMs,
		);
	};
	try {
		report(`null3D: fetching the engine's shaders from ${artifact.url}`);
		const started = performance.now();
		waitForBytes();
		const response = await fetch(artifact.url, { redirect: 'follow', signal: stall.signal });
		if (!response.ok || response.body === null)
			throw new Error(`the server answered ${response.status}`);
		const body = response.body;
		const hash = createHash('sha256');
		mkdirSync(join(folder, '..'), { recursive: true });
		await pipeline(async function* () {
			for await (const chunk of body) {
				waitForBytes();
				hash.update(chunk);
				yield chunk;
			}
		}, createWriteStream(archive));
		clearTimeout(idle);
		const digest = hash.digest('hex');
		if (digest !== artifact.sha256)
			throw new Error(`the bytes hash to ${digest}, not ${artifact.sha256}`);
		const fetched = performance.now();
		await pipeline(
			createReadStream(archive, { highWaterMark: UNPACK_CHUNK }),
			createBrotliDecompress({ chunkSize: UNPACK_CHUNK }),
			(tar: AsyncIterable<Uint8Array>) => unpackInto(folder, tar, [archive]),
		);
		const seconds = (from: number, to: number) => ((to - from) / 1000).toFixed(1);
		report(
			`null3D: downloaded the engine's shaders in ${seconds(started, fetched)} s and unpacked them in ${seconds(fetched, performance.now())} s, into ${folder}.`,
		);
		return folder;
	} catch (error) {
		report(
			`null3D: could not fetch the engine's shaders (${(error as Error).message}). Building them from the engine's sources instead, which takes longer.`,
		);
		return undefined;
	} finally {
		clearTimeout(idle);
		rmSync(archive, { force: true });
	}
}

/**
 * The path of a fetch's partial file beside `folder`: its download, or the folder it unpacks into.
 * Builds on several machines or containers can share one cache, and neither a host name nor a
 * process id is unique across them, so each name holds a random part of its own.
 */
export function partialPath(folder: string, kind: 'download' | 'incoming'): string {
	return `${folder}.${kind}-${randomUUID()}`;
}

/** A partial file's name, in this form or in a form that an earlier plugin wrote. */
const PARTIAL = /\.(?:download|incoming)-[^/]+$/;

/**
 * How long a partial file may go unchanged before a fetch removes it. A fetch takes seconds, and a
 * live one changes its files far more often than this.
 */
const PARTIAL_AGE_MS = 60 * 60 * 1000;

/** How often a long unpack marks its partial files as changed, well inside the age above. */
const TOUCH_MS = 60 * 1000;

/**
 * Removes the partial files in `root` that no fetch still writes, such as those of a build that was
 * killed while it fetched: a download of tens of megabytes and a folder of up to a few gigabytes.
 * No build can see whether a build in another container still runs, so a file goes only once it
 * has not changed for longer than any fetch takes, whoever made it.
 */
export function removeStalePartials(root: string): void {
	let names: string[];
	try {
		names = readdirSync(root);
	} catch {
		return;
	}
	const cutoff = Date.now() - PARTIAL_AGE_MS;
	for (const name of names) {
		if (!PARTIAL.test(name)) continue;
		const path = join(root, name);
		try {
			if (statSync(path).mtimeMs < cutoff) rmSync(path, { recursive: true, force: true });
		} catch {
			// Another build removed it first, or holds it open where the system refuses a removal.
		}
	}
}

/**
 * Writes the files of a tar, whose bytes arrive in `chunks`, into `folder`, which appears whole or
 * not at all: the files go to a folder beside it first, and one rename puts them in place after the
 * last chunk. A file whose name leaves the folder is refused, so an archive can never write outside
 * it. Only the file being read is held in memory. A long unpack marks the folder beside `folder`
 * and the `sources` it reads from as changed now and then, so no other build takes them for a
 * killed build's files.
 */
export async function unpackInto(
	folder: string,
	chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
	sources: readonly string[] = [],
): Promise<void> {
	const staging = partialPath(folder, 'incoming');
	mkdirSync(staging, { recursive: true });
	let touched = Date.now();
	try {
		const reader = new TarReader();
		const write = (entry: TarEntry) => {
			const target = join(staging, entry.name);
			if (!target.startsWith(`${staging}/`) && target !== staging)
				throw new Error(`the archive holds ${entry.name}, which leaves its folder`);
			if (entry.directory) {
				mkdirSync(target, { recursive: true });
				return;
			}
			mkdirSync(join(target, '..'), { recursive: true });
			writeFileSync(target, entry.bytes);
		};
		for await (const chunk of chunks) {
			for (const entry of reader.push(chunk)) write(entry);
			const now = Date.now();
			if (now - touched < TOUCH_MS) continue;
			touched = now;
			for (const path of [staging, ...sources]) utimesSync(path, now / 1000, now / 1000);
		}
		reader.end();
		writeFileSync(join(staging, MARKER), '');
		rmSync(folder, { recursive: true, force: true });
		mkdirSync(join(folder, '..'), { recursive: true });
		renameSync(staging, folder);
	} catch (error) {
		rmSync(staging, { recursive: true, force: true });
		throw error;
	}
}

/** One file or folder of a tar archive. */
export interface TarEntry {
	/** The path inside the archive, with `/` between its parts. */
	readonly name: string;
	/** The file's bytes, empty for a folder. */
	readonly bytes: Buffer;
	/** True for a folder: an entry whose type names one, or one whose name ends with `/`. */
	readonly directory: boolean;
}

const BLOCK = 512;

/** The number in a tar header field: octal digits and spaces, or empty for zero. */
function octal(header: Buffer, offset: number, length: number): number {
	const text = header
		.subarray(offset, offset + length)
		.toString('ascii')
		.replace(/\0.*$/, '')
		.trim();
	return text === '' ? 0 : Number.parseInt(text, 8);
}

/** The text in a tar header field, up to its first zero byte. */
function text(header: Buffer, offset: number, length: number): string {
	const field = header.subarray(offset, offset + length);
	const end = field.indexOf(0);
	return field.subarray(0, end < 0 ? field.length : end).toString('utf8');
}

/** A header that a reader has read, whose data it waits for. */
interface PendingEntry {
	readonly name: string;
	readonly size: number;
	readonly type: string;
}

/**
 * Reads a tar archive from its bytes as they arrive, in pieces of any size. The reader takes the
 * ustar form, with a long path in the prefix field. A name over 100 bytes comes in an entry of its
 * own before its file's header: GNU's long-name entry, which the release's archive writes, or a pax
 * header's `path`. Without them, every file whose name passes 100 bytes would take its name cut
 * short. It keeps the bytes that no entry has taken yet, so a piece that ends inside a file holds
 * that file alone, and an entry's bytes are a view of the piece that holds them when one does.
 */
export class TarReader {
	/** The bytes that no entry has taken yet, in their order, and their length. */
	private readonly waiting: Buffer[] = [];
	private length = 0;
	/** The entry whose data the reader waits for, after its header. */
	private entry: PendingEntry | undefined;
	/** The name that a long-name entry gives the entry after it. */
	private longName: string | undefined;
	/** True once the archive has ended: the bytes after its end are not read. */
	private ended = false;

	/** The entries that the bytes so far complete, in the archive's order. */
	push(chunk: Uint8Array): TarEntry[] {
		const entries: TarEntry[] = [];
		if (this.ended) return entries;
		this.waiting.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
		this.length += chunk.byteLength;
		for (;;) {
			const entry = this.entry;
			if (entry === undefined) {
				if (this.length < BLOCK) return entries;
				const header = this.take(BLOCK);
				// Two zero blocks end an archive; a block that cannot hold a name ends it too.
				const name = text(header, 0, 100);
				if (name === '' || header.every((byte) => byte === 0)) {
					this.ended = true;
					this.waiting.length = 0;
					this.length = 0;
					return entries;
				}
				const prefix = text(header, 345, 155);
				this.entry = {
					name: prefix === '' ? name : `${prefix}/${name}`,
					size: octal(header, 124, 12),
					type: String.fromCharCode(header[156] ?? 0),
				};
				continue;
			}
			const padded = entry.size + ((BLOCK - (entry.size % BLOCK)) % BLOCK);
			if (this.length < padded) return entries;
			const data = this.take(padded).subarray(0, entry.size);
			this.entry = undefined;
			if (entry.type === 'L' || entry.type === 'x') {
				const body = data.toString('utf8');
				const path = entry.type === 'L' ? body.replace(/\0.*$/s, '') : paxPath(body);
				if (path !== undefined) this.longName = path;
				continue;
			}
			const named = this.longName ?? entry.name;
			this.longName = undefined;
			const directory = entry.type === '5' || named.endsWith('/');
			entries.push({
				name: named.replace(/^\.\//, '').replace(/\/$/, ''),
				bytes: directory ? Buffer.alloc(0) : data,
				directory,
			});
		}
	}

	/** Throws when the bytes stopped inside an entry, which a cut download gives. */
	end(): void {
		if (this.entry !== undefined) throw new Error(`the archive ends inside ${this.entry.name}`);
	}

	/**
	 * The next `count` bytes, which the caller has checked are waiting. An empty file or a folder
	 * asks for none, and when its header ended a piece, no piece waits.
	 */
	private take(count: number): Buffer {
		if (count === 0) return Buffer.alloc(0);
		const first = this.waiting[0] as Buffer;
		let taken: Buffer;
		if (first.length >= count) {
			taken = first.subarray(0, count);
			if (first.length === count) this.waiting.shift();
			else this.waiting[0] = first.subarray(count);
		} else {
			taken = Buffer.allocUnsafe(count);
			let at = 0;
			while (at < count) {
				const piece = this.waiting[0] as Buffer;
				const used = Math.min(piece.length, count - at);
				piece.copy(taken, at, 0, used);
				at += used;
				if (used === piece.length) this.waiting.shift();
				else this.waiting[0] = piece.subarray(used);
			}
		}
		this.length -= count;
		return taken;
	}
}

/** The entries of a whole tar archive, in its order, as `TarReader` reads them. */
export function tarEntries(tar: Buffer): TarEntry[] {
	const reader = new TarReader();
	const entries = reader.push(tar);
	reader.end();
	return entries;
}

/** The `path` record of a pax header's data, whose records each read `<length> <key>=<value>\n`. */
function paxPath(data: string): string | undefined {
	for (const record of data.split('\n')) {
		const match = /^\d+ path=(.*)$/s.exec(record);
		if (match) return match[1];
	}
	return undefined;
}
