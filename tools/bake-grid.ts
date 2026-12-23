// Writes the light probe grid file of a demo: `bun tools/bake-grid.ts <page> <file>`, with the dev server
// running. The page is the demo's address, and the demo lights itself with `bounceGrid` of
// `examples/lib/bounce-grid.ts`. Run it again when the demo's geometry or colors change. The sun,
// the sky and the hour need no new bake.
import { BAKED_END, BAKED_PART } from '../examples/lib/bounce-grid-words';
import { launchRepoBrowser } from '../tests/lib/chrome-for-testing';

/** How long a demo may take to load and bake, in milliseconds. */
const LONGEST = 300_000;

const [address, file] = process.argv.slice(2);
if (!address || !file) {
	console.error('Usage: bun tools/bake-grid.ts <page address> <file to write>');
	process.exit(1);
}
const url = new URL(address);
url.searchParams.set('bake-grid', '');
const browser = await launchRepoBrowser('chrome-real-gpu');
try {
	const page = await browser.newPage();
	const parts: string[] = [];
	const text = await new Promise<string>((resolve, reject) => {
		setTimeout(() => reject(new Error(`${url} gave no grid in ${LONGEST / 1000} s`)), LONGEST);
		page.on('pageerror', reject);
		page.on('console', (message) => {
			const line = message.text();
			if (line.startsWith(BAKED_PART)) parts.push(line.slice(BAKED_PART.length));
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
