// The release asset's tar: the plugin reads it itself, so a header it misreads would leave a
// project with the wrong shaders or none. These tests build archives by hand and read them back.
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test';
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { scaledBudget } from '../../../tests/lib/run-budget.ts';
import {
	engineShadersRoot,
	ensureEngineShaders,
	partialPath,
	readArtifact,
	type ShaderArtifact,
	TarReader,
	tarEntries,
	unpackInto,
} from './engine-shaders.ts';

const folders: string[] = [];

const HOUR = 60 * 60 * 1000;

function scratch(): string {
	const folder = mkdtempSync(join(tmpdir(), 'null3d-shaders-'));
	folders.push(folder);
	return folder;
}

afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** One tar header: the ustar form that GNU tar writes for these names. */
function header(name: string, size: number, type: string): Buffer {
	const block = Buffer.alloc(512);
	block.write(name, 0, 'utf8');
	block.write('0000644\0', 100, 'ascii');
	block.write('0000000\0', 108, 'ascii');
	block.write('0000000\0', 116, 'ascii');
	block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
	block.write('00000000000\0', 136, 'ascii');
	block.write('        ', 148, 'ascii');
	block.write(type, 156, 'ascii');
	block.write('ustar\0', 257, 'ascii');
	block.write('00', 263, 'ascii');
	let sum = 0;
	for (const byte of block) sum += byte;
	block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
	return block;
}

/** One entry's header and data, padded to a block. */
function entry(name: string, data: Buffer, type: string): Buffer[] {
	const padding = (512 - (data.length % 512)) % 512;
	return [header(name, data.length, type), data, Buffer.alloc(padding)];
}

/**
 * A tar holding the given files, with the ending an archive needs. A name over 100 bytes goes in
 * the long-name entry of `long`'s kind before its file, and the file's own header holds it cut
 * short, as GNU tar and the release's archive write it.
 */
function tarOf(files: Readonly<Record<string, string>>, long: 'gnu' | 'pax' = 'gnu'): Buffer {
	const parts: Buffer[] = [];
	for (const [name, text] of Object.entries(files)) {
		if (Buffer.byteLength(name) > 100) {
			const record = (body: string) => {
				// A pax record's length counts its own digits.
				let length = body.length + 3;
				while (`${length} ${body}\n`.length !== length) length++;
				return `${length} ${body}\n`;
			};
			parts.push(
				...(long === 'gnu'
					? entry('././@LongLink', Buffer.from(`${name}\0`), 'L')
					: entry('PaxHeader', Buffer.from(record(`path=${name}`)), 'x')),
			);
		}
		parts.push(...entry(name.slice(0, 100), Buffer.from(text, 'utf8'), '0'));
	}
	parts.push(Buffer.alloc(1024));
	return Buffer.concat(parts);
}

describe('tarEntries', () => {
	it('reads every file with its bytes', () => {
		const entries = [...tarEntries(tarOf({ 'a.ts': 'one', 'b.js': 'two' }))];
		expect(entries.map((entry) => entry.name)).toEqual(['a.ts', 'b.js']);
		expect(entries.map((entry) => entry.bytes.toString('utf8'))).toEqual(['one', 'two']);
	});

	it('reads a file longer than one block', () => {
		const long = 'x'.repeat(1500);
		const [entry] = [...tarEntries(tarOf({ 'long.js': long }))];
		expect(entry?.bytes.toString('utf8')).toBe(long);
	});

	it('reads a name over 100 bytes from its long-name entry, GNU or pax', () => {
		const long = `shaders-${'area-lights-and-'.repeat(8)}glsl.js`;
		const sibling = `${long.slice(0, 100)}-other.js`;
		for (const kind of ['gnu', 'pax'] as const) {
			const entries = [
				...tarEntries(tarOf({ [long]: 'one', [sibling]: 'two', 'b.js': 'three' }, kind)),
			];
			expect(entries.map((entry) => entry.name)).toEqual([long, sibling, 'b.js']);
			expect(entries.map((entry) => entry.bytes.toString('utf8'))).toEqual(['one', 'two', 'three']);
		}
	});

	it('stops at the empty blocks that end an archive', () => {
		const tar = tarOf({ 'a.ts': 'one' });
		const withJunk = Buffer.concat([tar, Buffer.from('not a header')]);
		expect([...tarEntries(withJunk)].map((entry) => entry.name)).toEqual(['a.ts']);
	});

	it('refuses an archive that stops inside a file', () => {
		const tar = tarOf({ 'a.ts': 'x'.repeat(2000) });
		expect(() => tarEntries(tar.subarray(0, 1024))).toThrow(/ends inside a\.ts/);
	});
});

describe('TarReader', () => {
	it('reads an empty file and a folder whose headers each end a piece', () => {
		const pieces = [
			header('empty.ts', 0, '0'),
			header('folder/', 0, '5'),
			Buffer.concat([...entry('folder/a.ts', Buffer.from('one'), '0'), Buffer.alloc(1024)]),
		];
		const reader = new TarReader();
		const read = pieces.flatMap((piece) =>
			reader
				.push(piece)
				.map((found) => [found.name, found.directory, found.bytes.toString('utf8')]),
		);
		reader.end();
		expect(read).toEqual([
			['empty.ts', false, ''],
			['folder', true, ''],
			['folder/a.ts', false, 'one'],
		]);
	});

	it('reads the same entries from pieces of any size as from the whole archive', () => {
		const long = `shaders-${'area-lights-and-'.repeat(8)}glsl.js`;
		const tar = tarOf({ [long]: 'y'.repeat(1300), 'a.ts': 'one', 'b.js': 'z'.repeat(511) });
		const whole = tarEntries(tar).map((entry) => [entry.name, entry.bytes.toString('utf8')]);
		for (const size of [1, 7, 512, 513, 4096]) {
			const reader = new TarReader();
			const read: string[][] = [];
			for (let at = 0; at < tar.length; at += size)
				for (const entry of reader.push(tar.subarray(at, at + size)))
					read.push([entry.name, entry.bytes.toString('utf8')]);
			reader.end();
			expect(read).toEqual(whole);
		}
	});
});

/** The bytes of `tar` in pieces of `size` bytes, as a download hands them over. */
async function* pieces(tar: Buffer, size = 700): AsyncGenerator<Uint8Array> {
	for (let at = 0; at < tar.length; at += size) yield tar.subarray(at, at + size);
}

describe('unpackInto', () => {
	it('writes every file of the archive', async () => {
		const folder = join(scratch(), 'set');
		await unpackInto(folder, pieces(tarOf({ 'shaders.ts': 'main', 'shaders-wgsl.js': 'device' })));
		expect(readFileSync(join(folder, 'shaders.ts'), 'utf8')).toBe('main');
		expect(readFileSync(join(folder, 'shaders-wgsl.js'), 'utf8')).toBe('device');
	});

	it('writes each file with a long name under its whole name, and no long-name entry', async () => {
		const folder = join(scratch(), 'set');
		const long = `shaders-${'coverage-and-'.repeat(9)}wgsl.js`;
		await unpackInto(folder, [tarOf({ [long]: 'device', 'shaders.ts': 'main' })]);
		expect(readFileSync(join(folder, long), 'utf8')).toBe('device');
		expect(existsSync(join(folder, '@LongLink'))).toBe(false);
	});

	it('refuses a name that leaves the folder', async () => {
		const folder = join(scratch(), 'set');
		await expect(unpackInto(folder, [tarOf({ '../escape.ts': 'no' })])).rejects.toThrow(
			/leaves its folder/,
		);
	});

	it('puts no file in place when the archive stops inside a file', async () => {
		const folder = join(scratch(), 'set');
		const tar = tarOf({ 'shaders.ts': 'main', 'shaders-wgsl.js': 'd'.repeat(3000) });
		await expect(unpackInto(folder, pieces(tar.subarray(0, 2048)))).rejects.toThrow(/ends inside/);
		expect(existsSync(folder)).toBe(false);
		expect(readdirSync(join(folder, '..')).filter((name) => name.includes('.incoming-'))).toEqual(
			[],
		);
	});
});

describe('unpackInto over a long unpack', () => {
	afterEach(() => setSystemTime());

	it('marks its unpacking folder and its sources as changed, so no build takes them for stale', async () => {
		const root = scratch();
		const folder = join(root, 'set');
		const source = join(root, 'set.download-source');
		writeFileSync(source, '');
		const old = (Date.now() - 2 * HOUR) / 1000;
		utimesSync(source, old, old);
		const later = Date.now() + 2 * 60 * 1000;
		const seen: number[] = [];
		const tar = tarOf({ 'shaders.ts': 'main', 'shaders-wgsl.js': 'd'.repeat(3000) });
		async function* slow(): AsyncGenerator<Uint8Array> {
			yield tar.subarray(0, 1024);
			// Minutes pass before the next piece arrives.
			setSystemTime(new Date(later));
			yield tar.subarray(1024, 2048);
			const staging = readdirSync(root).find((name) => name.includes('.incoming-')) as string;
			seen.push(statSync(join(root, staging)).mtimeMs, statSync(source).mtimeMs);
			yield tar.subarray(2048);
		}
		await unpackInto(folder, slow(), [source]);
		expect(seen.map((time) => Math.abs(time - later) < 1000)).toEqual([true, true]);
		expect(readFileSync(join(folder, 'shaders.ts'), 'utf8')).toBe('main');
	});
});

describe('ensureEngineShaders', () => {
	const fetched = globalThis.fetch;
	const cache = process.env.NULL3D_BUILD_CACHE;

	afterEach(() => {
		globalThis.fetch = fetched;
		if (cache === undefined) delete process.env.NULL3D_BUILD_CACHE;
		else process.env.NULL3D_BUILD_CACHE = cache;
	});

	/** An artifact whose server answers `bytes`, in pieces, and whose record names `sha256`. */
	function served(bytes: Buffer, sha256: string): ShaderArtifact {
		process.env.NULL3D_BUILD_CACHE = scratch();
		globalThis.fetch = (async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						for (let at = 0; at < bytes.length; at += 100)
							controller.enqueue(bytes.subarray(at, at + 100));
						controller.close();
					},
				}),
			)) as unknown as typeof fetch;
		return { tag: 'v0', file: 'v0-shaders.tar.br', url: 'https://example.test/v0', sha256 };
	}

	it('unpacks the archive into the cache once its hash matches, and keeps no download', async () => {
		const archive = brotliCompressSync(
			tarOf({ 'shaders.ts': 'main', 'shaders-wgsl.js': 'device' }),
		);
		const sha256 = createHash('sha256').update(archive).digest('hex');
		const reports: string[] = [];
		const folder = await ensureEngineShaders(served(archive, sha256), (message) =>
			reports.push(message),
		);
		expect(folder).toBe(join(engineShadersRoot(), sha256));
		// The build says how long the download and the unpack each took, so a slow one shows which.
		expect(reports.at(-1)).toMatch(
			/downloaded the engine's shaders in [\d.]+ s and unpacked them in [\d.]+ s/,
		);
		expect(readFileSync(join(folder ?? '', 'shaders-wgsl.js'), 'utf8')).toBe('device');
		expect(readdirSync(engineShadersRoot())).toEqual([sha256]);
	});

	it('unpacks nothing from an archive with another hash, and says which hash it got', async () => {
		const archive = brotliCompressSync(tarOf({ 'shaders.ts': 'main' }));
		const reports: string[] = [];
		const folder = await ensureEngineShaders(served(archive, 'a'.repeat(64)), (message) =>
			reports.push(message),
		);
		expect(folder).toBeUndefined();
		expect(reports.at(-1)).toContain(createHash('sha256').update(archive).digest('hex'));
		expect(readdirSync(engineShadersRoot())).toEqual([]);
	});

	it('removes partial files that have not changed for an hour, whoever made them, and keeps fresh ones', async () => {
		const archive = brotliCompressSync(tarOf({ 'shaders.ts': 'main' }));
		const sha256 = createHash('sha256').update(archive).digest('hex');
		const artifact = served(archive, sha256);
		const root = engineShadersRoot();
		const other = join(root, 'b'.repeat(64));
		mkdirSync(root, { recursive: true });
		// Names in this plugin's form and in the forms of earlier plugins, which held a process id
		// and a host name. A build in another container may still write any of them.
		const names = [
			partialPath(other, 'download'),
			partialPath(other, 'incoming'),
			`${other}.download-4242`,
			`${other}.incoming-buildkitsandbox-4242`,
		];
		const [fresh, old] = [names.slice(0, 2), names.slice(2)];
		const almost = (Date.now() - 50 * 60 * 1000) / 1000;
		const stale = (Date.now() - 2 * HOUR) / 1000;
		for (const [k, path] of names.entries()) {
			if (path.includes('.incoming-')) mkdirSync(join(path, 'nested'), { recursive: true });
			else writeFileSync(path, 'part');
			const time = k < 2 ? (k === 0 ? almost : Date.now() / 1000) : stale;
			utimesSync(path, time, time);
		}
		expect(await ensureEngineShaders(artifact, () => {})).toBe(join(root, sha256));
		const left = readdirSync(root);
		expect(left.sort()).toEqual(
			[sha256, ...fresh.map((path) => path.slice(root.length + 1))].sort(),
		);
		for (const path of old) expect(existsSync(path)).toBe(false);
	});

	it(
		'fails a download that stalls without a byte, and keeps no download file',
		async () => {
			const archive = brotliCompressSync(tarOf({ 'shaders.ts': 'main' }));
			const sha256 = createHash('sha256').update(archive).digest('hex');
			const artifact = served(archive, sha256);
			// The server sends a first piece and then nothing, until the fetch gives up.
			globalThis.fetch = (async (_url: string, init?: RequestInit) =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(archive.subarray(0, 10));
							init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
						},
					}),
				)) as unknown as typeof fetch;
			const reports: string[] = [];
			const started = performance.now();
			const folder = await ensureEngineShaders(artifact, (message) => reports.push(message), 100);
			expect(folder).toBeUndefined();
			expect(performance.now() - started).toBeLessThan(scaledBudget(1000));
			expect(reports.at(-1)).toContain('no bytes arrived');
			expect(readdirSync(engineShadersRoot())).toEqual([]);
		},
		scaledBudget(3000),
	);

	it(
		'keeps a slow download that sends a byte within each wait, however long it takes in all',
		async () => {
			const archive = brotliCompressSync(tarOf({ 'shaders.ts': 'main', 'b.js': 'b'.repeat(4000) }));
			const sha256 = createHash('sha256').update(archive).digest('hex');
			const artifact = served(archive, sha256);
			// Eight pieces, each a quarter of the wait apart, take twice the wait in all.
			const idle = scaledBudget(300);
			const pieces = 8;
			const size = Math.ceil(archive.length / pieces);
			globalThis.fetch = (async (_url: string, init?: RequestInit) => {
				let at = 0;
				return new Response(
					new ReadableStream({
						start(controller) {
							init?.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
						},
						async pull(controller) {
							await new Promise((done) => setTimeout(done, idle / 4));
							if (at >= archive.length) return controller.close();
							controller.enqueue(archive.subarray(at, at + size));
							at += size;
						},
					}),
				);
			}) as unknown as typeof fetch;
			const reports: string[] = [];
			const started = performance.now();
			const folder = await ensureEngineShaders(artifact, (message) => reports.push(message), idle);
			expect(performance.now() - started).toBeGreaterThan(idle);
			expect(reports.at(-1)).toMatch(/downloaded the engine's shaders/);
			expect(folder).toBe(join(engineShadersRoot(), sha256));
		},
		scaledBudget(10_000),
	);

	it('gives two builds with the same host name and process id their own partial files', () => {
		const folder = join(scratch(), 'a'.repeat(64));
		for (const kind of ['download', 'incoming'] as const)
			expect(partialPath(folder, kind)).not.toBe(partialPath(folder, kind));
	});
});

describe('readArtifact', () => {
	function record(value: unknown): string {
		const lib = scratch();
		writeFileSync(join(lib, 'shader-artifact.json'), JSON.stringify(value));
		return lib;
	}

	it('reads a record the release writes', () => {
		const artifact = readArtifact(
			record({
				tag: 'v0.1.0',
				file: 'v0.1.0-shaders.tar.br',
				url: 'https://example.test/v0.1.0-shaders.tar.br',
				sha256: 'a'.repeat(64),
			}),
		);
		expect(artifact?.tag).toBe('v0.1.0');
	});

	it('gives nothing for a missing record', () => {
		expect(readArtifact(scratch())).toBeUndefined();
	});

	it('gives nothing for a record whose hash is not a SHA-256', () => {
		const artifact = readArtifact(
			record({ tag: 'v0.1.0', file: 'f', url: 'https://example.test/f', sha256: 'abc' }),
		);
		expect(artifact).toBeUndefined();
	});
});
