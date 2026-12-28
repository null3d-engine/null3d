import { afterEach, describe, expect, it } from 'bun:test';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { tarEntries } from '../../packages/vite-plugin/src/engine-shaders';
import {
	createShaderArchive,
	hashFile,
	shaderArtifactFile,
	shaderArtifactRecord,
	shaderArtifactUrl,
	unpackShaderArchive,
	writeShaderArtifact,
} from './shader-artifact';
import { MODULE_DIR } from './shader-modules';

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A folder of shader modules, as the shader build writes them. */
function fixture(files: Readonly<Record<string, string>>): string {
	const root = mkdtempSync(join(tmpdir(), 'null3d-shader-artifact-'));
	roots.push(root);
	mkdirSync(join(root, MODULE_DIR), { recursive: true });
	for (const [name, text] of Object.entries(files))
		writeFileSync(join(root, MODULE_DIR, name), text);
	return root;
}

/**
 * The files of a tar, by their path at the archive root, as the Vite plugin reads them when it
 * unpacks a release's set. Reading with the plugin's own reader holds the writer and the reader to
 * one form, long names included.
 */
function tarFiles(bytes: Buffer): Map<string, Buffer> {
	const files = new Map<string, Buffer>();
	for (const entry of tarEntries(bytes))
		if (!entry.directory) files.set(entry.name, Buffer.from(entry.bytes));
	return files;
}

const LONG = `shaders-${'area-lights-and-'.repeat(8)}wgsl.js`;

describe('the shader archive', () => {
	it('holds the shader modules at the root, and the same bytes for the same tree', async () => {
		const root = fixture({
			'shaders.ts': 'export const A = 1;\n',
			'shaders-wgsl.js': 'export const B = 2;\n',
			[LONG]: 'export const C = 3;\n',
			// The engine's generated constants modules are not shader modules, so the archive skips them.
			'core.ts': 'export const CORE = 1;\n',
			'gpu.ts': 'export const GPU = 1;\n',
		});
		const first = join(root, 'first.tar.br');
		const second = join(root, 'second.tar.br');
		const firstHash = await createShaderArchive(root, first);
		const secondHash = await createShaderArchive(root, second);
		expect(secondHash).toBe(firstHash);
		expect(readFileSync(second).equals(readFileSync(first))).toBe(true);

		const files = tarFiles(brotliDecompressSync(readFileSync(first)));
		expect([...files.keys()].sort()).toEqual(['shaders-wgsl.js', 'shaders.ts', LONG].sort());
		expect(files.get('shaders.ts')?.toString()).toBe('export const A = 1;\n');
		expect(files.get('shaders-wgsl.js')?.toString()).toBe('export const B = 2;\n');
		expect(files.get(LONG)?.toString()).toBe('export const C = 3;\n');
	});

	it('unpacks into the module folder in place of the shader modules there', async () => {
		const built = fixture({
			'shaders.ts': 'export const A = 1;\n',
			'shaders-wgsl.js': 'export const B = 2;\n',
			[LONG]: 'export const C = 3;\n',
		});
		const archive = join(built, 'set.tar.br');
		await createShaderArchive(built, archive);
		const root = fixture({
			'shaders.ts': 'export const OLD = 1;\n',
			'shaders-stale.js': 'export {};\n',
			'core.ts': 'export const CORE = 1;\n',
		});
		await unpackShaderArchive(root, archive);
		const folder = join(root, MODULE_DIR);
		expect(readFileSync(join(folder, 'shaders.ts'), 'utf8')).toBe('export const A = 1;\n');
		expect(readFileSync(join(folder, 'shaders-wgsl.js'), 'utf8')).toBe('export const B = 2;\n');
		expect(readFileSync(join(folder, LONG), 'utf8')).toBe('export const C = 3;\n');
		// A shader module that the set does not hold goes; a generated file of another kind stays.
		expect(existsSync(join(folder, 'shaders-stale.js'))).toBe(false);
		expect(readFileSync(join(folder, 'core.ts'), 'utf8')).toBe('export const CORE = 1;\n');
	});

	it('stops when the file is not an archive of a set', async () => {
		const root = fixture({ 'shaders.ts': 'export {};\n' });
		const archive = join(root, 'broken.tar.br');
		writeFileSync(archive, 'not brotli');
		await expect(unpackShaderArchive(root, archive)).rejects.toThrow();
	});

	it('ends the archive with the last piece when the pieces fill the tar exactly', async () => {
		const root = fixture({ 'shaders.ts': 'export {};\n'.repeat(500) });
		const archive = join(root, 'out.tar.br');
		await createShaderArchive(root, archive);
		const { length } = brotliDecompressSync(readFileSync(archive));
		const whole = readFileSync(archive);
		for (const count of [1, 2]) {
			const reports: number[] = [];
			await createShaderArchive(root, archive, (done) => reports.push(done), length / count);
			expect(reports).toEqual(count === 1 ? [length] : [length / 2, length]);
			// One piece gives the archive that the usual size gives, with no byte after its end.
			if (count === 1) expect(readFileSync(archive)).toEqual(whole);
		}
	});

	it('packs in pieces that join into one archive, and reports each piece', async () => {
		const big = Array.from(
			{ length: 1 << 16 },
			(_, line) => `const v${line} = ${line * 7919};\n`,
		).join('');
		const root = fixture({ 'shaders.ts': big, 'shaders-wgsl.js': 'export {};\n' });
		const reports: [number, number][] = [];
		const archive = join(root, 'out.tar.br');
		// The piece's size is no multiple of a tar block, so the cuts fall anywhere in the data.
		const piece = 300_007;
		await createShaderArchive(root, archive, (done, of) => reports.push([done, of]), piece);
		const tar = brotliDecompressSync(readFileSync(archive));
		expect(reports).toHaveLength(Math.ceil(tar.length / piece));
		expect(reports.length).toBeGreaterThan(2);
		const total = tar.length;
		expect(reports.every(([, of]) => of === total)).toBe(true);
		const copy = fixture({});
		await unpackShaderArchive(copy, archive);
		expect(readFileSync(join(copy, MODULE_DIR, 'shaders.ts'), 'utf8')).toBe(big);
		const dones = reports.map(([done]) => done);
		expect(dones).toEqual([...dones].sort((a, b) => a - b));
		expect(dones.at(-1)).toBe(total);
	});

	it('records the same name, address and hash that the release serves', () => {
		const record = shaderArtifactRecord({
			tag: '0.1.0',
			repo: 'null3d-engine/null3d',
			sha256: 'a'.repeat(64),
		});
		expect(record).toEqual({
			tag: '0.1.0',
			file: '0.1.0-shaders.tar.br',
			url: 'https://github.com/null3d-engine/null3d/releases/download/0.1.0/0.1.0-shaders.tar.br',
			sha256: 'a'.repeat(64),
		});
		expect(shaderArtifactFile('0.1.0')).toBe('0.1.0-shaders.tar.br');
		expect(shaderArtifactUrl('null3d-engine/null3d', '0.1.0', record.file)).toBe(record.url);
	});

	it('writes the record as one line, and hashes the archive it is given', async () => {
		const root = fixture({ 'shaders.ts': 'export {};\n' });
		const archive = join(root, '0.1.0-shaders.tar.br');
		const hash = await createShaderArchive(root, archive);
		const out = join(root, 'lib/shader-artifact.json');
		const record = shaderArtifactRecord({
			tag: '0.1.0',
			repo: 'null3d-engine/null3d',
			sha256: hashFile(archive),
		});
		writeShaderArtifact(out, record);
		expect(hashFile(archive)).toBe(hash);
		expect(readFileSync(out, 'utf8')).toBe(`${JSON.stringify(record)}\n`);
		expect(statSync(out).size).toBe(JSON.stringify(record).length + 1);
	});

	it('refuses a hash that is not 64 hexadecimal digits, and a repository without an owner', () => {
		expect(() =>
			shaderArtifactRecord({ tag: '0.1.0', repo: 'null3d-engine/null3d', sha256: 'abc' }),
		).toThrow('64 lowercase hexadecimal digits');
		expect(() =>
			shaderArtifactRecord({ tag: '0.1.0', repo: 'null3d', sha256: 'a'.repeat(64) }),
		).toThrow('owner/name');
	});

	it('refuses a folder that holds no shader modules', async () => {
		const root = fixture({ 'core.ts': 'export {};\n' });
		await expect(createShaderArchive(root, join(root, 'out.tar.br'))).rejects.toThrow(
			'holds no shader modules',
		);
	});
});
