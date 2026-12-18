// Captures the small CI sketch reference picture in Chrome on this computer with no recorder. The
// page holds the sketch at the stated time on a 320 x 180 canvas at pixel ratio 1, on the WebGPU
// tier, with the narrowed adapter profile and the indirect draw path. Two fresh loads must agree.
//
//   node bench/native-h2/creek-frame/web/ci-reference.mjs --out <file.png> [options]
//
// Options:
//   --out <file.png>   where the reference picture goes
//   --hold <seconds>   the time that the page holds; default 1
//   --omit <draw>      leave that sketch draw out, for a missing-draw control
//   --base <url>       the dev server address; default NULL3D_BASE_URL or http://localhost:5193

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { writeJson } from '../../runner/lib/util.mjs';
import {
	CI_HEIGHT,
	CI_HOLD,
	CI_PAGE,
	CI_PRESET,
	CI_WIDTH,
	checkReferenceFacts,
	ciQuery,
} from './ci-shared.mjs';
import { canvasReadBackClass, compare, describe as describeCompare, judge } from './compare.mjs';
import { engineBuild, launch, loadPng, option, readBytes, repo, savePng } from './page.mjs';

const base = option('--base', process.env.NULL3D_BASE_URL ?? 'http://localhost:5193').replace(
	/\/+$/,
	'',
);
const out = resolve(option('--out') ?? '');
const hold = Number(option('--hold', String(CI_HOLD)));
const omit = option('--omit');
if (!option('--out')) throw new Error('--out names the reference picture');
if (!Number.isFinite(hold) || hold <= 0) throw new Error('--hold takes a positive time in seconds');
const query = ciQuery({ hold, omit });
const url = `${base}${CI_PAGE}?${query}`;

/** Captures the canvas as PNG bytes, with the page's toBlob as the phone reference does. */
async function captureCanvas(page, load) {
	const result = await page.evaluate(async () => {
		const canvas = document.querySelector('canvas');
		if (!canvas) throw new Error('the page has no canvas');
		const blob = await new Promise((resolve, reject) =>
			canvas.toBlob(
				(value) => (value ? resolve(value) : reject(new Error('the canvas gave no image'))),
				'image/png',
			),
		);
		const bytes = new Uint8Array(await blob.arrayBuffer());
		let binary = '';
		for (const byte of bytes) binary += String.fromCharCode(byte);
		return { width: canvas.width, height: canvas.height, data: btoa(binary) };
	});
	if (result.width !== CI_WIDTH || result.height !== CI_HEIGHT)
		throw new Error(
			`the canvas picture of load ${load} is ${result.width} by ${result.height}, not ${CI_WIDTH} by ${CI_HEIGHT}`,
		);
	return Buffer.from(result.data, 'base64');
}

const { browser, page, logs } = await launch(CI_WIDTH, CI_HEIGHT, 1);
let failure;
page.on('requestfailed', (request) => {
	failure ??= `${request.url()} did not load`;
});
page.on('response', (response) => {
	if (response.status() >= 400) failure ??= `${response.url()} answered ${response.status()}`;
});
page.on('pageerror', (error) => {
	failure ??= String(error);
});
try {
	const loads = [];
	let readBackPath = null;
	for (const load of [1, 2]) {
		failure = undefined;
		if (load > 1) await page.goto('about:blank');
		await page.goto(url, { timeout: 300_000 });
		const deadline = Date.now() + 600_000;
		let held;
		for (;;) {
			held = await page.evaluate(() => {
				const value = globalThis.__ciReference;
				return value
					? { ready: value.ready === true, error: value.error ?? null, facts: value.facts ?? null }
					: null;
			});
			if (held?.error) throw new Error(`the page did not hold: ${held.error}`);
			if (held?.ready) break;
			if (failure) throw new Error(`the page is broken: ${failure}`);
			if (Date.now() > deadline) throw new Error(`no held frame: ${logs.join('\n')}`);
			await page.waitForTimeout(200);
		}
		const checked = checkReferenceFacts(held.facts, hold);
		const png = await captureCanvas(page, load);
		let readBackPng;
		if (load === 1) {
			const [pixels] = await readBytes(page, '[__null3dHold.pixels]', [CI_WIDTH * CI_HEIGHT * 4]);
			if (pixels.length !== CI_WIDTH * CI_HEIGHT * 4)
				throw new Error(`the read-back picture has ${pixels.length} bytes`);
			const rgba = Buffer.from(pixels);
			for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
			readBackPath = resolve(`${out}.load-1-read-back.png`);
			savePng(readBackPath, CI_WIDTH, CI_HEIGHT, rgba);
			readBackPng = loadPng(readBackPath);
		}
		loads.push({ png, checked, facts: held.facts, readBackPng });
	}
	mkdirSync(dirname(out), { recursive: true });
	const firstPath = resolve(`${out}.load-1.png`);
	const secondPath = resolve(`${out}.load-2.png`);
	writeFileSync(firstPath, loads[0].png);
	writeFileSync(secondPath, loads[1].png);
	const firstPicture = loadPng(firstPath);
	const secondPicture = loadPng(secondPath);
	const difference = compare(firstPicture, secondPicture);
	const verdict = judge(firstPicture, secondPicture);
	const sameSession = canvasReadBackClass(firstPicture, loads[0].readBackPng);
	const figures = sameSession.canvasVsReadBack;
	const exactZero = Boolean(
		figures && figures.differPercent === 0 && figures.mean === 0 && figures.max === 0,
	);
	const classPassed = sameSession.passed || exactZero;
	const classification = sameSession.passed
		? sameSession.classification
		: exactZero
			? 'screen and read-back agree (identical on this computer)'
			: sameSession.classification;
	const metadata = {
		kind: 'ci-reference',
		page: CI_PAGE,
		url,
		query,
		hold,
		omit: omit ?? null,
		preset: CI_PRESET,
		width: CI_WIDTH,
		height: CI_HEIGHT,
		method: 'WebGPU canvas.toBlob after the held frame, two fresh loads, no recorder',
		held: loads[0].checked,
		adapter: loads[0].facts?.capabilities?.tier ?? null,
		browser: browser.version(),
		...engineBuild(),
		loads: loads.map((entry) => ({ facts: entry.checked, factsRaw: entry.facts })),
		classCheck: {
			method: 'same-session canvas vs __null3dHold read-back',
			...sameSession,
			classification,
			basis: sameSession.passed ? 'same-session' : exactZero ? 'classes agree' : 'same-session',
			passed: classPassed,
		},
		variation: {
			description: describeCompare(difference),
			differPercent: difference.differ,
			mean: difference.mean,
			max: difference.max,
			verdict: verdict.text,
			passed: verdict.passed,
		},
	};
	writeJson(`${out}.json`, metadata);
	if (!verdict.passed)
		throw new Error(`the two loads do not agree: ${verdict.text} (${describeCompare(difference)})`);
	if (!classPassed) throw new Error(`the canvas picture is the read-back class: ${classification}`);
	renameSync(firstPath, out);
	renameSync(secondPath, out.replace(/\.png$/, '-second.png'));
	if (readBackPath) renameSync(readBackPath, out.replace(/\.png$/, '.load-1-read-back.png'));
	console.log(
		`wrote ${relative(repo, out)} (${loads[0].png.length} bytes) and the second load; ${describeCompare(difference)}; class check ${classification}`,
	);
} finally {
	await browser.close();
}
