// Reads the frame's mean triangles on the card comparison page, with thinning on and off, for each
// plant and distance, with shadows off, so the drawn leaf levels show in the counts.
//   bun figures-check.ts <server> <kind:d,d,d;kind:d,d> <out.jsonl>
import { appendFileSync, writeFileSync } from 'node:fs';

const REPO = '/Users/ram/orca/workspaces/null3d/encantado';
const { launchBrowser } = await import(`${REPO}/packages/cli/src/browser.js`);
const [server, planText, out] = process.argv.slice(2) as [string, string, string];
writeFileSync(out, '');
const browser = await launchBrowser('chrome-real-gpu', ['--ignore-certificate-errors']);
const page = await browser.newPage();
let last = '';
let thinLine = '';
page.on('console', (m: { text(): string }) => {
	const text = m.text();
	if (text.startsWith('thin figures:')) last = text;
	else if (text.startsWith('thin ')) thinLine = text;
});
for (const part of planText.split(';')) {
	const [kind, dists] = part.split(':') as [string, string];
	for (const dist of dists.split(',').map(Number))
		for (const thin of ['on', 'off']) {
			last = '';
			thinLine = '';
			await page.goto(
				`${server}/tests/pages/card-pair.html?mode=mesh&kind=${kind}&dist=${dist}&tilt=8&shadows=off&pixels=on&preset=high&figures=on&thin=${thin}`,
			);
			await page.waitForFunction(
				() => (globalThis as { __null3dResult?: unknown }).__null3dResult !== undefined,
				undefined,
				{ timeout: 120_000 },
			);
			await new Promise((r) => setTimeout(r, 4000));
			const match = /(\d+) triangles, (\d+) draws/.exec(last);
			const row = {
				kind,
				dist,
				thin,
				triangles: match ? Number(match[1]) : null,
				draws: match ? Number(match[2]) : null,
				log: thinLine.slice(0, 80),
			};
			console.log(JSON.stringify(row));
			appendFileSync(out, `${JSON.stringify(row)}\n`);
		}
}
await browser.close();
