// What each part of a showcase costs the GPU in one held view: opens a scene of the route check, holds
// its camera at a second of the route, and measures the view as it stands, then with one thing changed
// at a time. The table gives the frames, the time between them, and what each GPU pass adds to a
// frame. It judges nothing. From the repository root, on a computer with a GPU:
//   bun --conditions=null3d-source bench/route-cost.ts --at 12 --try 'softShadowSamples=0;bounceRays=0'
//   bun --conditions=null3d-source bench/route-cost.ts --at 12 --query 'without=clouds'
// Options:
//   --scene <name>    creek or island: creek
//   --preset <name>   high
//   --at <s>          the second of the route: 12
//   --try <list>      changes of quality settings, `name=value` with commas between those of one
//                     change and semicolons between changes. Each is undone at the next.
//   --query <text>    more words for the page's address, such as without=clouds or aa=fxaa
//   --seconds <s>     how long each reading takes: 5
//   --size <w>x<h>, --ratio <n>   the canvas: 1512x860 at 2
//   --rows <n>        the costliest passes to list for each reading: 14
//   --hour <h>        an hour of the scene's day, such as 18.8: the scene's opening hour
//   --pictures <dir>  also saves a picture of each reading, for a pair with another build's
//   --flight <n>      also flies the three seconds of the route before the view and saves n pictures
//                     on the way, then one as the camera stops and one of the same view at rest. What
//                     those two differ in is what the frames before left in the picture.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { GPU_TIMING_ARGS } from '../packages/cli/src/browser.js';
import type { Engine } from '../packages/engine/src/index.ts';
import { launchInWindow, newParkedPage } from '../tests/lib/app-window.ts';
import { chromeForTesting } from '../tests/lib/chrome-for-testing.ts';
import { PREVIEW_PORT, REPO_ROOT, startPreview } from '../tests/lib/server.ts';
import { buildExamples } from './route';

type Settings = Record<string, number | boolean | string>;
interface ToolPage {
	__null3dEngine?: Pick<Engine, 'measure' | 'postToSketch' | 'quality' | 'settled'>;
}

/** The quality settings of one change, such as `fogSlices=32,bounceRays=0`. */
export function changeOf(text: string): Settings {
	return Object.fromEntries(
		text.split(',').map((part) => {
			const [name = '', value = ''] = part.split('=').map((word) => word.trim());
			if (!name || !value) throw new Error(`a change is name=value, and it is ${part}`);
			if (value === 'true' || value === 'false') return [name, value === 'true'];
			return [name, Number.isNaN(Number(value)) ? value : Number(value)];
		}),
	);
}

async function main(): Promise<void> {
	const { values } = parseArgs({
		options: {
			scene: { type: 'string', default: 'creek' },
			preset: { type: 'string', default: 'high' },
			at: { type: 'string', default: '12' },
			try: { type: 'string', default: '' },
			query: { type: 'string', default: '' },
			seconds: { type: 'string', default: '5' },
			size: { type: 'string', default: '1512x860' },
			ratio: { type: 'string', default: '2' },
			rows: { type: 'string', default: '14' },
			hour: { type: 'string' },
			pictures: { type: 'string' },
			flight: { type: 'string', default: '0' },
		},
	});
	const changes = values.try.split(';').filter(Boolean);
	const [width = 1512, height = 860] = values.size.split('x').map(Number);
	const flight = Number(values.flight);
	if (flight > 0 && !values.pictures) throw new Error('--flight needs a folder in --pictures');
	const folder = values.pictures && resolve(values.pictures);
	if (folder) mkdirSync(folder, { recursive: true });
	buildExamples();
	const server = await startPreview(
		`${REPO_ROOT}/target/examples`,
		PREVIEW_PORT,
		'/index.html',
		REPO_ROOT,
		'examples/vite.build.config.ts',
	);
	const browser = await launchInWindow({ ...chromeForTesting(), args: GPU_TIMING_ARGS });
	try {
		const page = await newParkedPage(browser, {
			viewport: { width, height },
			deviceScaleFactor: Number(values.ratio),
		});
		page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
		page.on('console', (message) => {
			if (message.type() === 'error') console.error(`page: ${message.text()}`);
		});
		const more = values.query ? `&${values.query}` : '';
		await page.goto(
			`${server.url}/?demo=${values.scene}&preset=${values.preset}&bench&stats=off&ui=off&gpu-samples=turns${more}`,
		);
		await page.waitForFunction(
			() => (globalThis as ToolPage).__null3dEngine !== undefined,
			undefined,
			{ timeout: 300_000 },
		);
		await page.evaluate(() => (globalThis as ToolPage).__null3dEngine?.settled);
		const post = (name: string, value: unknown) =>
			page.evaluate(
				([type, data]) =>
					(globalThis as ToolPage).__null3dEngine?.postToSketch(type as string, data),
				[name, value] as const,
			);
		if (values.hour) await post('hour', values.hour);
		const at = Number(values.at);
		const label = `${values.scene}-${at}s${values.hour ? `-${values.hour}h` : ''}`;
		const picture = async (name: string) => {
			if (!folder) return;
			const file = `${label}-${name.replace(/[^\w.=-]+/g, '_')}.png`;
			await page.screenshot({ path: join(folder, file) });
		};
		await post('camera', at.toFixed(1));
		await post('camera', 'Manual');
		const read = async (name: string) => {
			await page.waitForTimeout(2500);
			const figures = await page.evaluate(
				(seconds) => (globalThis as ToolPage).__null3dEngine?.measure(seconds),
				Number(values.seconds),
			);
			const quality = await page.evaluate(() => (globalThis as ToolPage).__null3dEngine?.quality);
			if (!figures) throw new Error('the page keeps no engine for tools');
			console.log(
				`\n${name}: ${figures.presentedFps.toFixed(1)} frames a second, ${figures.intervalMs.median.toFixed(1)} ms between frames, CPU ${figures.cpuMs.median.toFixed(1)} ms, ${figures.drawCalls.median} draws, ${quality?.preset}, ratio ${quality?.pixelRatio}, scale ${quality?.renderScale}, ${quality?.antialias}`,
			);
			const passes = (figures.gpuPassMs ?? []).filter(({ name }) => name !== 'between passes');
			const sum = passes.reduce(
				(all, { name, ms }) => all + (name === 'copies' ? 0 : ms.median),
				0,
			);
			console.log(
				`  what each pass adds to a frame, ${sum.toFixed(1)} ms in all but the copies, which hold the wait for the frame before:`,
			);
			for (const { name: pass, ms } of [...passes]
				.sort((a, b) => b.ms.median - a.ms.median)
				.slice(0, Number(values.rows)))
				console.log(`  ${pass.padEnd(28)} ${ms.median.toFixed(2).padStart(7)} ms`);
			await picture(name);
		};
		await read('as set');
		if (flight > 0) {
			// The first pass over these seconds brings their shaders and maps in, so the second one
			// shows only what the motion does.
			for (const saved of [false, true]) {
				// Only an Auto camera takes a time in the route.
				await post('camera', 'Auto');
				await post('camera', Math.max(0, at - 3).toFixed(1));
				const from = Date.now();
				for (let n = 0; saved && n < flight; n++) {
					await page.waitForTimeout(Math.max(0, from + (3000 * n) / flight - Date.now()));
					await picture(`flight-${n}`);
				}
				await page.waitForTimeout(Math.max(0, from + 3000 - Date.now()));
				await post('camera', 'Manual');
			}
			await picture('stopped');
			await page.waitForTimeout(4000);
			await picture('at-rest');
		}
		for (const change of changes) {
			const settings = changeOf(change);
			await post('settings', settings);
			await read(change);
		}
		if (changes.length > 0) {
			await post('settings', {});
			await read('as set, again');
		}
	} finally {
		await browser.close();
		await server.stop();
	}
}

if (import.meta.main)
	main().catch((error) => {
		console.error(`error: ${(error as Error).message}`);
		process.exit(1);
	});
