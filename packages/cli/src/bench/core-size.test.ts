import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { brotliCompressSync } from 'node:zlib';
import { coreLines, measureCore } from './core-size.js';
import type { RequestRecord } from './requests.js';

const core = new TextEncoder().encode('a wasm core that repeats itself. '.repeat(500));
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
	server = Bun.serve({ port: 0, fetch: () => new Response(core) });
});
afterAll(() => server.stop(true));

const request = (path: string, transferBytes: number, cached = false) =>
	({ url: `${server.url}${path}`, encoding: 'br', transferBytes, cached }) as RequestRecord;

describe('measureCore', () => {
	it("compares the core's own download with Brotli's best level", async () => {
		const size = await measureCore([
			request('assets/page-1.js', 9_000_000),
			request('assets/null3d_bg-Ab12.wasm', 0, true),
			request('assets/null3d_bg-Ab12.wasm', 400),
		]);
		expect(size).toEqual({
			url: `${server.url}assets/null3d_bg-Ab12.wasm`,
			encoding: 'br',
			transferBytes: 400,
			bestBytes: brotliCompressSync(core).length,
		});
	});

	it('gives nothing for a start without a core', async () => {
		expect(await measureCore([request('assets/page-1.js', 100)])).toBeNull();
	});
});

describe('coreLines', () => {
	const size = { url: '', encoding: 'br', bestBytes: 640_000 };

	it('names how much more a host sends than it needs to', () => {
		const [line] = coreLines({ ...size, transferBytes: 800_000 });
		expect(line).toContain('came as 800 KB with br');
		expect(line).toContain('sends 25% more');
		expect(coreLines({ ...size, encoding: null, transferBytes: 2_000_000 })[0]).toContain(
			'with no compression',
		);
	});

	it('finds nothing to change at the best level', () => {
		expect(coreLines({ ...size, transferBytes: 641_000 })[0]).not.toContain('more');
	});
});
