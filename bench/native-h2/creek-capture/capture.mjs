// Captures one steady frame of the Creek showcase at its High preset, as the WebGPU calls that
// the engine's real renderer makes. It runs a browser with WebGPU, injects recorder.js before any
// page script, warms the scene up, then records one complete frame between two queue submits.
// The page's engine is read from `window.__null3dEngine`, which the `?bench` switch publishes.
//
//   node bench/native-h2/creek-capture/capture.mjs [options]
//
// Options:
//   --url <address>       The page to open. The default is the examples page's Creek demo with
//                         the High preset, the grown garden, WebGPU, one thread and main drawing.
//   --out <path>          Where the JSON recording goes. It defaults to
//                         bench/native-h2/creek-capture/creek-steady-frame.json.
//   --label <text>        A name for the recording, such as "direct" or "indirect".
//   --warmup <seconds>    Seconds to draw before the frame is recorded. Default 12.
//   --measure <seconds>   Seconds of engine.measure after the capture. Default 0, which skips it.
//   --width <pixels>      Canvas width. Default 960.
//   --height <pixels>     Canvas height. Default 540.
//   --headless <on|off>   Run the browser without a window. Default on.
//
// Environment:
//   PLAYWRIGHT_CORE   The playwright-core module to import, when the repository has none.
//   CHROME_PATH       The browser executable. Default is the system Google Chrome, when present.
//   NULL3D_BASE_URL   The server's address, without a path. Default http://localhost:5190.
//
// The tool needs a running dev server for this checkout, with its WebAssembly core built
// (`bun tools/build-wasm.ts --pages-only`) and shaders generated (`bun tools/shaders.ts`).

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');

function option(name, fallback) {
	const at = process.argv.indexOf(name);
	return at === -1 ? fallback : process.argv[at + 1];
}

const baseUrl = process.env.NULL3D_BASE_URL ?? 'http://localhost:5190';
const defaultUrl = `${baseUrl}/examples/index.html?demo=creek&preset=high&grown&gpu=webgpu&threads=off&render=main&bench&stats=off`;
const url = option('--url', defaultUrl);
const out = resolve(option('--out', resolve(here, 'creek-steady-frame.json')));
const label = option('--label', null);
const warmupMs = Number(option('--warmup', '12')) * 1000;
const measureSeconds = Number(option('--measure', '0'));
const width = Number(option('--width', '960'));
const height = Number(option('--height', '540'));
const headless = option('--headless', 'on') !== 'off';

const chromeCandidates = [
	process.env.CHROME_PATH,
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/usr/bin/google-chrome',
	'/usr/bin/chromium',
].filter(Boolean);
const chromePath = chromeCandidates.find((path) => existsSync(path));

const playwrightCandidates = [
	process.env.PLAYWRIGHT_CORE,
	'playwright-core',
	'@playwright/test',
].filter(Boolean);

async function loadPlaywright() {
	const errors = [];
	for (const candidate of playwrightCandidates) {
		try {
			const specifier = candidate.startsWith('/') ? pathToFileURL(candidate).href : candidate;
			const module = await import(specifier);
			const chromium = module.chromium ?? module.default?.chromium;
			if (chromium) return chromium;
			errors.push(`${candidate}: no chromium export`);
		} catch (error) {
			errors.push(`${candidate}: ${String(error).split('\n')[0]}`);
		}
	}
	throw new Error(`no playwright-core module found. Set PLAYWRIGHT_CORE.\n${errors.join('\n')}`);
}

const recorderPath = resolve(here, 'recorder.js');
if (!existsSync(recorderPath)) throw new Error(`the recorder is missing at ${recorderPath}`);
const recorderSource = readFileSync(recorderPath, 'utf8');

const chromium = await loadPlaywright();
const browser = await chromium.launch({
	executablePath: chromePath,
	headless,
	args: [
		'--enable-unsafe-webgpu',
		'--disable-background-timer-throttling',
		'--disable-renderer-backgrounding',
		'--disable-backgrounding-occluded-windows',
		...(chromePath ? [] : ['--enable-unsafe-swiftshader']),
	],
});

const logs = [];
const failures = [];
try {
	const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
	page.on('console', (message) => {
		if (logs.length < 60) logs.push({ type: message.type(), text: message.text() });
	});
	page.on('pageerror', (error) => failures.push(String(error)));
	await page.addInitScript({ content: recorderSource });
	await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });

	const startedAt = Date.now();
	await page.waitForFunction(
		() => globalThis.__h2GpuRecorder?.ready && globalThis.__null3dEngine !== undefined,
		undefined,
		{ timeout: 300_000, polling: 250 },
	);
	await page.evaluate(async () => {
		await globalThis.__null3dEngine.firstFrame;
	});
	const firstFrameAt = Date.now();
	await page.waitForTimeout(warmupMs);

	const armed = await page.evaluate(() => globalThis.__h2GpuRecorder.arm());
	if (!armed)
		throw new Error(
			`the recorder would not arm: ${await page.evaluate(() => globalThis.__h2GpuRecorder.phase)}`,
		);
	await page.waitForFunction(
		() => globalThis.__h2GpuRecorder.phase === 'done' || globalThis.__h2GpuRecorder.error,
		undefined,
		{ timeout: 120_000, polling: 100 },
	);

	const recording = await page.evaluate(() => {
		const result = globalThis.__h2GpuRecorder.take();
		const engine = globalThis.__null3dEngine;
		const mode = engine?.mode ?? null;
		const capabilities = engine?.capabilities ?? null;
		return {
			result,
			engine: {
				mode: mode
					? {
							build: mode.build,
							latency: mode.latency,
							sketchThread: mode.sketchThread,
							renderThread: mode.renderThread,
							preset: mode.preset,
							holding: mode.hold ?? null,
						}
					: null,
				capabilities: capabilities
					? {
							tier: capabilities.tier,
							directDraws: capabilities.directDraws,
							drawPath: capabilities.drawPath,
							maxInstances: capabilities.maxInstances,
							maxCanvasSize: capabilities.maxCanvasSize,
						}
					: null,
			},
			userAgent: navigator.userAgent,
			viewport: { width: innerWidth, height: innerHeight, pixelRatio: devicePixelRatio },
		};
	});

	let measure = null;
	if (measureSeconds > 0) {
		measure = await page.evaluate(async (seconds) => {
			const figures = await globalThis.__null3dEngine.measure(seconds);
			return {
				frames: figures.frames,
				presentedFps: figures.presentedFps,
				updatedFps: figures.updatedFps,
				drawCalls: figures.drawCalls,
				triangles: figures.triangles,
				uploadBytes: figures.uploadBytes,
				pipelines: figures.pipelines,
				skippedDraws: figures.skippedDraws,
				visibleEntries: figures.visibleEntries,
				occludedEntries: figures.occludedEntries,
			};
		}, measureSeconds);
	}

	const result = recording.result;
	if (!result?.frame)
		throw new Error(`the recorder captured no frame: ${JSON.stringify(result?.before)}`);
	const artifact = {
		capturedAt: new Date().toISOString(),
		label,
		url,
		commit: execCommit(),
		browser: {
			executable: chromePath ?? 'playwright chromium',
			headless,
			version: browser.version(),
			userAgent: recording.userAgent,
		},
		viewport: recording.viewport,
		adapter: result.adapter,
		engine: recording.engine,
		lifecycle: {
			firstFrameMs: firstFrameAt - startedAt,
			warmupSeconds: warmupMs / 1000,
			loadToFirstFrameMs: firstFrameAt - startedAt,
		},
		before: result.before,
		frame: result.frame,
		measure,
		logs,
		failures,
	};
	writeFileSync(out, `${JSON.stringify(artifact, null, '\t')}\n`);

	const summary = result.frame.summary;
	console.log(`wrote ${out}`);
	console.log(
		[
			`calls ${summary.calls}`,
			`draws ${summary.draws}`,
			`instanced ${summary.instancedDraws}`,
			`indirect ${summary.indirectDraws}`,
			`instances ${summary.instances}`,
			`triangles ${summary.triangles}`,
			`dispatches ${summary.dispatches}`,
			`uploads ${summary.uploadCalls}`,
			`upload bytes ${summary.uploadBytes}`,
			`render passes ${summary.renderPasses}`,
			`compute passes ${summary.computePasses}`,
		].join(', '),
	);
	if (failures.length) console.error(`page errors: ${failures.join('; ')}`);
} finally {
	await browser.close();
}

/** The checkout's commit, so a recording names the code that made it. */
function execCommit() {
	try {
		return execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
	} catch {
		return null;
	}
}
