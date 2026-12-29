// Writes the light probe grid file of a demo: `bun tools/bake-grid.ts <page> <file>`, with the dev server
// running. The page is the demo's address, and the demo lights itself with `bounceGrid` of
// `examples/lib/bounce-grid.ts`. Run it again when the demo's geometry or colors change. The sun,
// the sky and the hour need no new bake.
//
// `--check` also compares the grid with exact light. It prints the light at points on the demo's own
// surfaces under a white sky: by rays through every bounce, by a grid of one bounce, and by the grid
// of the file. `--software` runs with no GPU: the bake casts its rays on the processor, so the file is
// the same, and only the page's start takes longer.
import { parseArgs } from 'node:util';
import {
	BAKED_CHECK,
	BAKED_END,
	BAKED_PART,
	type BounceChecks,
} from '../examples/lib/bounce-grid-words';
import { launchRepoBrowser } from '../tests/lib/chrome-for-testing';

/** How long a demo may take to load and bake, in milliseconds. */
const LONGEST = 300_000;

const {
	values: { check, software },
	positionals: [address, file],
} = parseArgs({
	options: { check: { type: 'boolean' }, software: { type: 'boolean' } },
	allowPositionals: true,
});
if (!address || !file) {
	console.error(
		'Usage: bun tools/bake-grid.ts <page address> <file to write> [--check] [--software]',
	);
	process.exit(1);
}
/** Prints how close the bounced light of each grid comes to exact light, over each group of points. */
function tell(found: BounceChecks): void {
	for (const [name, { points, sky, once, later, grids }] of Object.entries(found)) {
		if (points === 0) {
			console.log(`${name}: no points.`);
			continue;
		}
		const exact = once + later;
		console.log(
			`${name}: ${points} points. Exact light: ${sky.toFixed(3)} from the sky, ${once.toFixed(3)} from one bounce, ${later.toFixed(3)} from later ones.`,
		);
		for (const [k, grid] of grids.entries())
			console.log(
				`  the grid of ${k === 0 ? 'one bounce' : 'every bounce'}: ${grid.sky.toFixed(3)} from the sky, ${grid.bounce.toFixed(3)} bounced, which is ${((100 * grid.bounce) / exact).toFixed(0)}% of the exact ${exact.toFixed(3)}, and ${(100 * grid.error).toFixed(0)}% away at a point`,
			);
	}
}

const url = new URL(address);
url.searchParams.set('bake-grid', '');
if (check) url.searchParams.set('bake-check', '');
const browser = await launchRepoBrowser(software ? 'chromium-swiftshader' : 'chrome-real-gpu');
try {
	const page = await browser.newPage();
	const parts: string[] = [];
	const text = await new Promise<string>((resolve, reject) => {
		setTimeout(() => reject(new Error(`${url} gave no grid in ${LONGEST / 1000} s`)), LONGEST);
		page.on('pageerror', reject);
		page.on('console', (message) => {
			const line = message.text();
			if (line.startsWith(BAKED_CHECK)) tell(JSON.parse(line.slice(BAKED_CHECK.length)));
			else if (line.startsWith(BAKED_PART)) parts.push(line.slice(BAKED_PART.length));
			else if (line.startsWith(BAKED_END)) {
				const whole = parts.join('');
				if (whole.length === Number(line.slice(BAKED_END.length))) resolve(whole);
				else reject(new Error(`${url} gave only a part of the grid`));
			} else if (message.type() === 'error') console.error(line);
		});
		page.goto(url.href).catch(reject);
	});
	await Bun.write(file, text);
	const packed = Bun.gzipSync(new TextEncoder().encode(text)).length;
	console.log(`${file}: ${text.length} bytes, ${packed} after gzip`);
} finally {
	await browser.close();
}
process.exit(0);
