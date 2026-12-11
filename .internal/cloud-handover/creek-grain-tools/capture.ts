// Opens the Creek clouds test page in the pinned Chrome for Testing on the real GPU, waits for its
// result, and saves the averaged frame as raw floats and a PNG, and the later frame when asked.
// Usage: bun capture.ts <port> <out-dir> <label>=<gpu>:<query> ...
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { encodePng } from '../wt-creek-grain/packages/cli/src/png.js';
import { launchRepoBrowser } from '../wt-creek-grain/tests/lib/chrome-for-testing.ts';

const LOCK =
	'/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-wobbegong/f1edd2aa-1ac9-4b37-862d-d6c012ea1ec5/scratchpad/timing/gpu.lock';

interface Report {
	tier?: string;
	drawn?: boolean;
	width?: number;
	height?: number;
	pixels?: string;
	again?: string;
}

const [port, out, ...runs] = process.argv.slice(2);
if (!port || !out) throw new Error('usage: bun capture.ts <port> <out-dir> <label>=<gpu>:<query> ...');
mkdirSync(out, { recursive: true });
for (const run of runs) {
	const at = run.indexOf('=');
	const label = run.slice(0, at);
	const rest = run.slice(at + 1);
	const colon = rest.indexOf(':');
	const gpu = rest.slice(0, colon);
	const query = rest.slice(colon + 1);
	if (existsSync(LOCK)) throw new Error('a timing run holds the GPU; wait until its lock is gone');
	const url = `http://localhost:${port}/tests/pages/creek-clouds.html?gpu=${gpu}&preset=high&render-scale=1&still-route&${query}`;
	const started = Date.now();
	const browser = await launchRepoBrowser('chrome-real-gpu');
	const log: string[] = [url];
	try {
		const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
		page.on('console', (m) => log.push(`[${m.type()}] ${m.text()}`));
		page.on('pageerror', (e) => log.push(`[pageerror] ${e.message}`));
		await page.goto(url);
		const handle = await page.waitForFunction(
			() => (window as { __null3dResult?: unknown }).__null3dResult,
			undefined,
			{ timeout: 600_000, polling: 1000 },
		);
		const report = (await handle.jsonValue()) as Report & Record<string, unknown>;
		const { pixels, again, ...rest2 } = report;
		log.push(`[report] ${JSON.stringify(rest2)}`);
		if (!pixels) throw new Error(`no pixels: ${JSON.stringify(rest2)}`);
		const width = report.width ?? 0;
		const height = report.height ?? 0;
		const floats = new Float32Array(new Uint8Array(Buffer.from(pixels, 'base64')).buffer);
		writeFileSync(join(out, `${label}.f32`), Buffer.from(floats.buffer));
		const bytes = new Uint8Array(floats.length);
		for (let i = 0; i < floats.length; i++) bytes[i] = Math.round(floats[i] ?? 0);
		writeFileSync(join(out, `${label}.png`), encodePng({ width, height, data: bytes }));
		if (again) {
			const later = new Uint8Array(Buffer.from(again, 'base64'));
			writeFileSync(join(out, `${label}-again.u8`), Buffer.from(later));
			writeFileSync(join(out, `${label}-again.png`), encodePng({ width, height, data: later }));
		}
		writeFileSync(join(out, `${label}.json`), JSON.stringify({ url, ...rest2 }));
		console.log(`${label}: ${JSON.stringify(rest2)} in ${((Date.now() - started) / 1000).toFixed(0)} s`);
	} catch (error) {
		console.log(`${label}: FAILED ${(error as Error).message}`);
	} finally {
		writeFileSync(join(out, `${label}.log`), `${log.join('\n')}\n`);
		await browser.close();
	}
}
