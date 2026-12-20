// The fall back to WebGL2 after the GPU refused a shader of the engine. A canvas that gave out a
// WebGPU context gives no WebGL2 context, so a start whose pipeline fails notes the failure, and the
// next start of the sketch draws with WebGL2. A pipeline that the browser refused without the
// compiler's text must fail in two starts in a row. A failure that can pass leaves no note, because the
// note would keep a healthy device on the slower path. A development build keeps no note, so only
// the production build project runs this file. The page draws on its own thread, where the test can
// refuse the pipelines as a device's browser does.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

interface StartResult {
	mode: { webgpuRefusal: string | null };
	capabilities: { tier: string };
	error?: string;
}

/** What an Arm driver's compiler says, after the long shader text that Chrome puts before it. */
const REASON = "0:921: S0032: no default precision defined for variable 'vec3[9]'";
/** The page with a lit sketch, whose pipelines the browser refuses where `refuse` names a way. */
const START = 'engine.html?sketch=lit&seconds=0.2&threads=off&render=main';

/** The parts of the page's globals that the refusal reads and replaces. */
interface PageGlobals {
	location: { search: string };
	navigator: object;
	GPUDevice?: { prototype: Device };
	GPUPipelineError: new (message: string, options: { reason: string }) => Error;
	building?: boolean;
}
interface Device {
	createRenderPipelineAsync(descriptor: { label?: string }): Promise<unknown>;
}

/**
 * Refuses the pipelines of the scene's meshes in the way that the page's `refuse` switch names:
 * - `validation`: the driver's compiler refuses the shader, as Chrome 152 reports it.
 * - `invalid`: the browser refuses the pipeline without the compiler's text, as Safari does.
 * - `internal`: the same, as Chrome 159 reports it. The engine then tries once more.
 * - `memory`: the driver runs out of memory, which Chrome reports with the same reason.
 * - `lost`: the first build fails because the GPU is gone, and the page gets a new device.
 * - `never`: the builds never end.
 */
async function refusePipelines(page: Page): Promise<void> {
	await page.addInitScript((reason) => {
		const globals = globalThis as unknown as PageGlobals;
		const { location, navigator, GPUDevice, GPUPipelineError } = globals;
		const params = new URLSearchParams(location.search);
		const browser = params.get('browser');
		if (browser) Object.defineProperty(navigator, 'userAgent', { value: browser });
		const way = params.get('refuse');
		if (!way || !GPUDevice) return;
		const build = GPUDevice.prototype.createRenderPipelineAsync;
		const losses = new WeakMap<object, PromiseWithResolvers<unknown>>();
		const lossOf = (device: object) => {
			const loss = losses.get(device) ?? Promise.withResolvers();
			losses.set(device, loss);
			return loss;
		};
		if (way === 'lost')
			Object.defineProperty(GPUDevice.prototype, 'lost', {
				get(this: object) {
					return lossOf(this).promise;
				},
			});
		let lost = false;
		GPUDevice.prototype.createRenderPipelineAsync = function (this: Device, descriptor) {
			if (!descriptor.label?.startsWith('mesh ') || lost) return build.call(this, descriptor);
			globals.building = true;
			const refusal = (text: string, why = 'validation') =>
				Promise.reject(new GPUPipelineError(text, { reason: why }));
			switch (way) {
				case 'validation':
				case 'internal':
					return refusal(
						`${'#version 310 es\n'.repeat(4000)}\nProgram compilation failed:\n${reason}\n - While initializing [RenderPipeline "mesh lit"]\n`,
						way,
					);
				case 'invalid':
					return refusal('Vertex module is not valid');
				case 'memory':
					return refusal('CreateGraphicsPipelines: VK_ERROR_OUT_OF_DEVICE_MEMORY', 'internal');
				case 'lost':
					lost = true;
					setTimeout(() => lossOf(this).resolve({ reason: 'unknown', message: 'GPU crash' }), 50);
					return refusal('The pipeline is invalid.');
				default:
					return new Promise(() => {});
			}
		};
	}, REASON);
}

/** Opens the page and gives back the path that it drew with, and why WebGPU was left out. */
async function start(page: Page, query = '') {
	await page.goto(`${START}${query}`);
	const result = await pageResult<StartResult>(page, 30_000);
	expect(result.error).toBeUndefined();
	return { tier: result.capabilities.tier, refusal: result.mode.webgpuRefusal };
}

/** The refused paths that the page's storage holds. */
const notes = (page: Page): Promise<string[]> =>
	page.evaluate(() =>
		Object.keys((globalThis as unknown as { localStorage: object }).localStorage).filter((key) =>
			key.startsWith('null3d.path:'),
		),
	);

/** The text of the page's next console message that contains `text`. */
const consoleText = async (page: Page, text: string): Promise<string> => {
	const message = await page.waitForEvent('console', {
		predicate: (entry) => entry.text().includes(text),
		timeout: 30_000,
	});
	return message.text();
};

const WEBGPU = { tier: 'webgpu', refusal: null };

/** Opens the page with refused pipelines, and gives back the error that the page publishes. */
async function failedStart(page: Page, query: string): Promise<string | undefined> {
	await page.goto(`${START}${query}`);
	return (await pageResult<StartResult>(page, 30_000)).error;
}

test('a refused shader of the engine makes the next start draw with WebGL2', async ({ page }) => {
	await refusePipelines(page);
	const whole = consoleText(page, 'did not build');
	const promise = consoleText(page, 'the next start of this sketch');
	const error = await failedStart(page, '&refuse=validation');
	// One warning holds the browser's whole text. The error that a page shows is short, and it quotes
	// the compiler's reason.
	expect(await whole).toContain('#version 310 es');
	expect(await whole).toContain(REASON);
	expect(await promise).toContain('draws with WebGL2');
	expect(error).toContain('E1404');
	expect(error).toContain(REASON);
	expect(error).not.toContain('#version');

	const warning = consoleText(page, 'this start draws with WebGL2');
	const { tier, refusal } = await start(page);
	expect(tier).toBe('webgl2');
	expect(refusal).toContain(REASON);
	expect(await warning).toContain(REASON);

	// A page that names a path gets that path, whatever the note says.
	expect(await start(page, '&gpu=webgpu')).toEqual(WEBGPU);
	// A new version of the browser may hold the repair, so the engine tries WebGPU again.
	expect(await start(page, '&browser=Chrome/999')).toEqual(WEBGPU);
	expect(await start(page)).toEqual(WEBGPU);
});

test('a shader that the compiler refused twice does so too', async ({ page }) => {
	await refusePipelines(page);
	// The frames go on without the objects, and the page hears E1307.
	const error = consoleText(page, 'E1307');
	expect(await start(page, '&refuse=internal')).toEqual(WEBGPU);
	expect(await error).toContain(REASON);
	expect((await start(page)).tier).toBe('webgl2');
});

test('a refused pipeline without the text of the compiler needs a second failed start in a row', async ({
	page,
}) => {
	await refusePipelines(page);
	const invalid = '&refuse=invalid';
	expect(await failedStart(page, invalid)).toContain('Vertex module is not valid');
	expect(await notes(page)).toHaveLength(1);
	// A start that draws clears the suspicion, so the next failure counts as the first again.
	expect(await start(page)).toEqual(WEBGPU);
	await expect.poll(() => notes(page)).toEqual([]);
	await failedStart(page, invalid);
	const promise = consoleText(page, 'the next start of this sketch');
	await failedStart(page, invalid);
	await promise;
	expect((await start(page)).tier).toBe('webgl2');
});

test('a refused shader on a path that the page named leaves the next start alone', async ({
	page,
}) => {
	await refusePipelines(page);
	expect(await failedStart(page, '&refuse=validation&gpu=webgpu')).toContain(REASON);
	expect(await notes(page)).toEqual([]);
	expect(await start(page)).toEqual(WEBGPU);
});

test('a full memory, a lost GPU and a page that closes leave the next start alone', async ({
	page,
}) => {
	await refusePipelines(page);
	const missing = consoleText(page, 'E1307');
	await page.goto(`${START}&refuse=memory`);
	expect(await missing).toContain('OUT_OF_DEVICE_MEMORY');
	expect(await notes(page)).toEqual([]);

	const failed = consoleText(page, 'did not build');
	await page.goto(`${START}&refuse=lost`);
	await failed;
	// The engine draws on with a new device, so the page ends without an error.
	expect((await pageResult<StartResult>(page, 30_000)).error).toBeUndefined();
	expect(await notes(page)).toEqual([]);

	await page.goto(`${START}&refuse=never`);
	await page.waitForFunction(() => (globalThis as unknown as PageGlobals).building);
	expect(await start(page)).toEqual(WEBGPU);
	expect(await notes(page)).toEqual([]);
});
