// The release asset's tar: the plugin reads it itself, so a header it misreads would leave a
// project with the wrong shaders or none. These tests build archives by hand and read them back.
import { afterEach, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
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
		expect(existsSync(partialPath(folder, 'incoming'))).toBe(false);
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

	it("removes the partial files of a fetch whose process ended, and keeps a running fetch's", async () => {
		const archive = brotliCompressSync(tarOf({ 'shaders.ts': 'main' }));
		const sha256 = createHash('sha256').update(archive).digest('hex');
		const artifact = served(archive, sha256);
		const root = engineShadersRoot();
		const other = join(root, 'b'.repeat(64));
		// A process that has ended stands for a killed build, and this test's parent for a build that
		// still fetches.
		const ended = Bun.spawnSync(['true']).pid;
		const live = process.ppid;
		const endedFolder = partialPath(other, 'incoming', undefined, ended);
		mkdirSync(join(endedFolder, 'nested'), { recursive: true });
		writeFileSync(join(endedFolder, 'nested', 'shaders.ts'), 'part');
		writeFileSync(partialPath(other, 'download', undefined, ended), 'part');
		const kept = [partialPath(other, 'incoming', undefined, live)];
		mkdirSync(kept[0] as string);
		kept.push(partialPath(other, 'download', undefined, live));
		writeFileSync(kept[1] as string, 'part');
		// This host sees no process of another host, so another host's fresh files stay whatever
		// their process id is here, and its files older than a day go even when the id runs here.
		const foreign = partialPath(other, 'download', 'another-host', ended);
		writeFileSync(foreign, 'part');
		kept.push(foreign);
		const old = partialPath(other, 'incoming', 'another-host', live);
		mkdirSync(old);
		const twoDaysAgo = (Date.now() - 2 * 24 * 60 * 60 * 1000) / 1000;
		utimesSync(old, twoDaysAgo, twoDaysAgo);
		expect(await ensureEngineShaders(artifact, () => {})).toBe(join(root, sha256));
		expect(readdirSync(root).sort()).toEqual(
			[sha256, ...kept.map((path) => path.slice(root.length + 1))].sort(),
		);
	});

	it('gives two builds with the same process id on two hosts their own partial files', () => {
		const folder = join(scratch(), 'a'.repeat(64));
		for (const kind of ['download', 'incoming'] as const)
			expect(partialPath(folder, kind, 'host-a', 7)).not.toBe(
				partialPath(folder, kind, 'host-b', 7),
			);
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
