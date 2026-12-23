// Saves the GLSL of the programs that the first-visit scene draws with, for `compile.html`, which
// times their compiles on a phone. It loads the page once in the pinned Chrome for Testing.
//   bun bench/research/first-visit/scripts/sources.ts <address of a build's scene.html> <out.json>
import { writeFileSync } from 'node:fs';
import { launchChromium } from '../../../../packages/cli/src/browser.js';
import { repoBrowserOptions } from '../../../../tests/lib/chrome-for-testing.ts';

const [address = '', out = ''] = process.argv.slice(2);
/** Runs in the page before its scripts: keeps the sources of each program that it uses. */
const KEEP = `(() => {
	const gl = WebGL2RenderingContext.prototype, texts = new WeakMap(), parts = new WeakMap();
	const used = (window.__used = new Map());
	const { shaderSource, attachShader, useProgram } = gl;
	gl.shaderSource = function (s, t) { texts.set(s, t); shaderSource.call(this, s, t); };
	gl.attachShader = function (p, s) { parts.set(p, [...(parts.get(p) ?? []), texts.get(s)]); attachShader.call(this, p, s); };
	gl.useProgram = function (p) { if (p && !used.has(p)) used.set(p, parts.get(p)); useProgram.call(this, p); };
})()`;
const browser = await launchChromium(repoBrowserOptions('chrome-real-gpu'));
try {
	const page = await browser.newPage({ ignoreHTTPSErrors: true });
	await page.addInitScript(KEEP);
	await page.goto(address);
	await page.waitForFunction('window.__firstVisit?.result', undefined, { timeout: 60_000 });
	const text = (await page.evaluate('JSON.stringify([...window.__used.values()])')) as string;
	writeFileSync(out, text);
	const programs = JSON.parse(text) as string[][];
	console.log(programs.map((p) => p.map((s) => Math.round(s.length / 1000)).join('+')).join(' '));
} finally {
	await browser.close();
}
