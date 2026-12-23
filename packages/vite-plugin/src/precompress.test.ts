import { describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { writePackedCopies } from './precompress.ts';

describe('writePackedCopies', () => {
	it('writes a Brotli copy beside each file that shrinks, and leaves the rest', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'null3d-packed-'));
		try {
			mkdirSync(join(folder, 'assets'));
			const text = 'fn surface(input: SurfaceInput) -> Surface {}\n'.repeat(100);
			const noise = crypto.getRandomValues(new Uint8Array(4096));
			writeFileSync(join(folder, 'assets/core.wasm'), text);
			writeFileSync(join(folder, 'assets/noise.glb'), noise);
			writeFileSync(join(folder, 'assets/small.js'), 'export {};');
			writeFileSync(join(folder, 'assets/picture.png'), text);
			writeFileSync(join(folder, 'index.html'), text);
			const names = ['core.wasm', 'core.wasm', 'noise.glb', 'small.js', 'picture.png'];
			const made = await writePackedCopies(folder, [
				...names.map((name) => `assets/${name}`),
				'index.html',
			]);
			const packed = readFileSync(join(folder, 'assets/core.wasm.br'));
			expect(brotliDecompressSync(packed).toString()).toBe(text);
			expect(made).toEqual({ files: 1, bytes: text.length, packed: packed.length });
			for (const name of [
				'assets/noise.glb',
				'assets/small.js',
				'assets/picture.png',
				'index.html',
			])
				expect(existsSync(join(folder, `${name}.br`))).toBe(false);
		} finally {
			rmSync(folder, { recursive: true });
		}
	});
});
