// Measures the live Creek page in Chrome on this computer, on the whole adapter, at the same
// preset, size and indirect draw path as the native live app. The answer holds the browser and
// engine build, page conditions, the fixed-window engine measure and its logs.
//
//   node bench/native-h2/creek-frame/web/steady.mjs --out <file.json> [options]
//
// Options:
//   --seconds <seconds>  the fixed measurement window, default 10
//   --software           draw on SwiftShader

import { resolve } from 'node:path';
import { writeJson } from '../../runner/lib/util.mjs';
import { engineBuild, launch, option } from './page.mjs';

const base = process.env.NULL3D_BASE_URL ?? 'http://localhost:5194';
const query = option(
	'--query',
	'demo=creek&ui=off&preset=low&gpu=webgpu&threads=off&render=main&stats=off&bench&preset-check=off&direct=off',
);
const out = resolve(option('--out', 'bench/native-h2/creek-frame/results/chrome-steady.json'));
const seconds = Number(option('--seconds', '10'));
const width = Number(option('--width', '960'));
const height = Number(option('--height', '540'));
const pixelRatio = Number(option('--pixel-ratio', '1'));
if (!(seconds > 0) || !(width > 0) || !(height > 0) || !(pixelRatio > 0))
	throw new Error('seconds, width, height and pixel-ratio must be positive numbers');
const { browser, page, logs } = await launch(width, height, pixelRatio);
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
	await page.goto(`${base}/examples/index.html?${query}`, {
		timeout: 300_000,
		waitUntil: 'domcontentloaded',
	});
	await page.waitForFunction(() => Boolean(globalThis.__null3dEngine?.settled), undefined, {
		timeout: 300_000,
	});
	await page.evaluate(() => globalThis.__null3dEngine.settled);
	await page.waitForTimeout(500);
	if (failure) throw new Error(`the page is broken: ${failure}`);
	const conditions = await page.evaluate(() => {
		const canvas = document.querySelector('canvas');
		const engine = globalThis.__null3dEngine;
		return {
			canvas: {
				width: canvas?.width ?? null,
				height: canvas?.height ?? null,
				cssWidth: canvas?.clientWidth ?? null,
				cssHeight: canvas?.clientHeight ?? null,
			},
			devicePixelRatio: globalThis.devicePixelRatio,
			mode: engine?.mode ?? null,
			capabilities: engine?.capabilities
				? {
						tier: engine.capabilities.tier,
						threaded: engine.capabilities.threaded,
						directDraws: engine.capabilities.directDraws,
						drawPath: engine.capabilities.drawPath,
					}
				: null,
		};
	});
	const adapter = await page.evaluate(async () => {
		const device = await navigator.gpu?.requestAdapter();
		const info = device?.info;
		return info
			? {
					vendor: info.vendor,
					architecture: info.architecture,
					device: info.device,
					description: info.description,
				}
			: null;
	});
	const result = await page.evaluate(async (measureSeconds) => {
		const engine = globalThis.__null3dEngine;
		const metrics = await engine.measure(measureSeconds, { slowMs: 50 });
		return {
			seconds: metrics.seconds,
			frames: metrics.frames,
			presentedFrames: metrics.intervalMs?.count ?? null,
			presentedFps: metrics.presentedFps,
			updatedFps: metrics.updatedFps,
			cpuMs: metrics.cpuMs,
			intervalMs: metrics.intervalMs,
			gpuMs: metrics.gpuMs,
			gpuLatencyMs: metrics.gpuLatencyMs,
			refreshHz: metrics.refreshHz,
			slowMs: 50,
			slowFrames: metrics.slow ? metrics.slow.length : null,
			perSecond: metrics.perSecond,
			load: {
				engineStartMs: metrics.load.engineStartMs,
				firstFrameMs: metrics.load.firstFrameMs,
				firstFrameDoneMs: metrics.load.firstFrameDoneMs,
				firstFramePipelines: metrics.load.firstFramePipelines,
			},
		};
	}, seconds);
	if (failure) throw new Error(`the page is broken: ${failure}`);
	const params = new URLSearchParams(query);
	const record = {
		query,
		browser: await browser.version(),
		...engineBuild(),
		conditions: {
			width,
			height,
			pixelRatio,
			preset: params.get('preset') ?? 'unknown',
			drawPath: params.get('direct') === 'off' ? 'indirect' : (params.get('direct') ?? 'auto'),
		},
		...conditions,
		adapter,
		result,
		logs,
	};
	writeJson(out, record);
	console.log(
		JSON.stringify({
			seconds: result.seconds,
			frames: result.frames,
			presentedFrames: result.presentedFrames,
			presentedFps: result.presentedFps,
			intervalMedianMs: result.intervalMs?.median,
			cpuMedianMs: result.cpuMs?.median,
			gpuMedianMs: result.gpuMs?.median,
			slowFrames: result.slowFrames,
		}),
	);
} finally {
	await browser.close();
}
