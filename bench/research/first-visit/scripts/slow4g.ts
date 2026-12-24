// Loads builds of the first-visit page cold over a simulated Slow 4G link (1.44 Mbit/s with 560 ms
// of latency) and prints when each file was asked for and arrived, grouped into rounds, with the
// times of the core, the setup and the first frame. The link's delay decides these times, so a
// desktop can measure them. `serve.ts` must run.
//   bun bench/research/first-visit/scripts/slow4g.ts <build,build,…> [query] [runs]
import { join } from 'node:path';
import { launchChromium } from '../../../../packages/cli/src/browser.js';
import { repoBrowserOptions } from '../../../../tests/lib/chrome-for-testing.ts';

const [builds = 'hold', query = 'gpu=webgpu&threads=off', runs = '1'] = process.argv.slice(2);
/** Requests that start within this time of the one before belong to the same round, in ms. */
const ROUND_GAP_MS = 150;
const probe = await Bun.file(join(import.meta.dirname, '../pages/public/probe.js')).text();

interface Entry {
	name: string;
	from: number;
	to: number;
	bytes: number;
}

async function load(build: string): Promise<string> {
	const browser = await launchChromium(repoBrowserOptions('chrome-real-gpu'));
	try {
		const page = await browser.newPage({
			ignoreHTTPSErrors: true,
			viewport: { width: 390, height: 844 },
		});
		const link = await page.context().newCDPSession(page);
		await link.send('Network.enable');
		await link.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: 560,
			downloadThroughput: (1.44e6 / 8) | 0,
			uploadThroughput: (0.675e6 / 8) | 0,
		});
		await page.addInitScript(probe);
		await page.goto(`https://localhost:6480/${build}/scene.html?${query}`);
		await page.waitForFunction('window.__firstVisit?.result', undefined, { timeout: 90_000 });
		const { marks, files } = JSON.parse(
			(await page.evaluate(
				"JSON.stringify({ marks: window.__firstVisit.marks, files: performance.getEntriesByType('resource').map((r) => ({ name: r.name.split('/').pop().split('?')[0], from: r.startTime, to: r.responseEnd, bytes: r.encodedBodySize })) })",
			)) as string,
		) as { marks: { name: string; at: number }[]; files: Entry[] };
		const at = (name: string) => marks.find((mark) => mark.name === name)?.at ?? Number.NaN;
		const seconds = (ms: number) => (ms / 1000).toFixed(2);
		const setup = at('sketch setup done');
		const frame = at('firstFrame');
		const core = files.find((file) => file.name.endsWith('.wasm'))?.to ?? Number.NaN;
		const rounds: Entry[][] = [];
		for (const file of files.filter((f) => f.from < frame).sort((a, b) => a.from - b.from)) {
			const round = rounds.at(-1);
			if (round && file.from - (round.at(-1) as Entry).from < ROUND_GAP_MS) round.push(file);
			else rounds.push([file]);
		}
		const late = rounds.filter((round) => (round[0] as Entry).from > core).length;
		const kb = files.reduce((sum, file) => sum + (file.from < frame ? file.bytes : 0), 0) / 1024;
		return [
			`${build}: core ${seconds(core)}, setup ${seconds(at('sketch setup'))}-${seconds(setup)}, first frame ${seconds(frame)}, ${rounds.length} rounds, ${late} after the core, ${kb.toFixed(0)} KB`,
			...rounds.map(
				(round) =>
					`   ${seconds((round[0] as Entry).from)}-${seconds(Math.max(...round.map((f) => f.to)))}  ${round.map((f) => `${f.name.replace(/[-.][\w-]{8,16}(?=\.\w+$)/, '')} ${(f.bytes / 1024).toFixed(0)}`).join(', ')}`,
			),
		].join('\n');
	} finally {
		await browser.close();
	}
}

const loads = builds.split(',').flatMap((build) => Array(Number(runs)).fill(build) as string[]);
console.log((await Promise.all(loads.map(load))).join('\n'));
