// The fall back to WebGL2 after the GPU refused a shader of the engine. A canvas that gave out a
// WebGPU context gives no WebGL2 context, so the next start in the page draws with WebGL2 on a new
// canvas. A note does the same for later visits: at once for a text of the compiler that is known to
// last, and otherwise after a second refusal in another page load, some minutes later. A failure that
// can pass leaves no note, because the note would keep a healthy device on the slower path. A
// development build keeps no note, so only the production build project runs this file. Most pages
// draw on their own thread, where the test can refuse the pipelines as a device's browser does.
import { expect, type Page, test } from '@playwright/test';
import { pageResultWhileProgressing } from '../lib/page-result.ts';

interface StartResult {
	mode: { webgpuRefusal: string | null };
	capabilities: { tier: string };
	/** A frame read back, as RGBA bytes in base64, where the page's address asks for one. */
	capture?: { width: number; height: number; pixels: string };
	error?: string;
}

/**
 * The longest that a page may go without noting a new step, in ms, and the time of a wait that ends
 * with the steps it got through. A start on a software GPU builds its pipelines slowly, and the
 * calibration may build more after a start in the lowest tier, so a result waits while the page
 * notes steps. A page that stops noting them fails after a whole wait.
 */
const WAIT = 30_000;
// Each test opens the page several times, which a machine without a GPU does slowly. So a whole test
// may take long, while a wait that ends with no new step is the short limit. Each test opens pages of
// its own in a browser profile of its own, so the tests run in parallel: in order they hold one
// worker for six minutes in CI while the other has nothing left to run.
test.describe.configure({ mode: 'parallel', timeout: 240_000 });
test.use({ actionTimeout: WAIT, navigationTimeout: WAIT });

/** What an Arm driver's compiler says, after the long shader text that Chrome puts before it. */
const REASON = "0:921: S0032: no default precision defined for variable 'vec3[9]'";
/**
 * The preset that the pages name, except the starter project's. No test here reads the calibration,
 * which takes up to 6 seconds at each start, and most tests start two to four times. The starter
 * project's tests leave the preset to the engine, so they cover a refusal at a start that calibrates.
 */
const PRESET = 'preset=low';
/** The page with a lit sketch, whose pipelines the browser refuses where `refuse` names a way. */
const START = `engine.html?sketch=lit&seconds=0.2&threads=off&render=main&${PRESET}`;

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
	destroy(): void;
}

/**
 * Refuses the pipelines of the scene's meshes in the way that the page's `refuse` switch names:
 * - `validation`: the driver's compiler refuses the shader, as Chrome 152 reports it.
 * - `invalid`: the browser refuses the pipeline without the compiler's text, as Safari does.
 * - `internal`: the same, as Chrome 159 reports it. The engine then tries once more.
 * - `memory`: the driver runs out of memory, which Chrome reports with the same reason.
 * - `lost`: the builds fail because the GPU is gone, and the page gets a new device.
 * - `never`: the builds never end.
 */
function refuseBuilds({ reason, always }: { reason: string; always?: string }): void {
	const globals = globalThis as unknown as PageGlobals;
	const { location, navigator, GPUDevice, GPUPipelineError } = globals;
	const params = new URLSearchParams(location.search);
	const browser = params.get('browser');
	if (browser) Object.defineProperty(navigator, 'userAgent', { value: browser });
	const way = always ?? params.get('refuse');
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
	let gone: Promise<void> | undefined;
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
				// The refusal comes once the other builds have ended, and the browser tells of the loss a
				// little later, so the engine has to wait for it. Every build fails until then: a page
				// whose last visit stored its pipelines builds them early, and builds one that fails
				// early once more without a word.
				gone ??= new Promise<void>((resolve) => setTimeout(resolve, 1000)).then(() => {
					setTimeout(() => {
						lost = true;
						lossOf(this).resolve({ reason: 'unknown', message: 'GPU crash' });
					}, 100);
				});
				return gone.then(() => refusal('The pipeline is invalid.'));
			default:
				return new Promise(() => {});
		}
	};
}

/** Lets each page that opens from now on refuse its pipelines as its address says. */
async function refusePipelines(page: Page): Promise<void> {
	await page.addInitScript(refuseBuilds, { reason: REASON });
}

/** Opens the page in a step of its own, so the report shows the time that each start took. */
const opened = (page: Page, query: string): Promise<StartResult> =>
	test.step(`start ${query}`, async () => {
		await page.goto(`${START}${query}`);
		return pageResultWhileProgressing<StartResult>(page, WAIT);
	});

/** Opens the page and gives back the path that it drew with, and why WebGPU was left out. */
async function start(page: Page, query = '') {
	const result = await opened(page, query);
	expect(result.error).toBeUndefined();
	return { tier: result.capabilities.tier, refusal: result.mode.webgpuRefusal };
}

/** The browser's storage, as the page's script sees it. */
interface PageStorage {
	localStorage: {
		getItem(key: string): string | null;
		setItem(key: string, value: string): void;
	};
}

/** What the browser keeps of a refusal: nothing, a suspicion, or a note that gives WebGL2. */
const kept = (page: Page): Promise<'nothing' | 'suspicion' | 'note'> =>
	page.evaluate(() => {
		const text = (globalThis as unknown as PageStorage).localStorage.getItem('null3d.path');
		return !text ? 'nothing' : JSON.parse(text).noted ? 'note' : 'suspicion';
	});

/** Makes the refusal that the browser keeps `minutes` older. */
const age = (page: Page, minutes: number): Promise<void> =>
	page.evaluate((ms) => {
		const { localStorage } = globalThis as unknown as PageStorage;
		const stored = JSON.parse(localStorage.getItem('null3d.path') ?? '');
		stored.at -= ms;
		localStorage.setItem('null3d.path', JSON.stringify(stored));
	}, minutes * 60_000);

/** The text of the page's next console message that contains `text`. */
const consoleText = async (page: Page, text: string): Promise<string> => {
	const message = await page.waitForEvent('console', {
		predicate: (entry) => entry.text().includes(text),
		timeout: WAIT,
	});
	return message.text();
};

const WEBGPU = { tier: 'webgpu', refusal: null };

/** The share of the frame's pixels that the lit sketch's object must cover at least. */
const OBJECT_PIXELS = 0.01;

/** The share of a read frame's pixels whose color is not the one of its first corner. */
function objectPixels(capture: StartResult['capture']): number {
	const bytes = Buffer.from(capture?.pixels ?? '', 'base64');
	let others = 0;
	for (let i = 0; i < bytes.length; i += 4)
		if (bytes.compare(bytes, 0, 3, i, i + 3) !== 0) others++;
	return others / (bytes.length / 4);
}

/** Opens the page with refused pipelines, and gives back the error that the page publishes. */
async function failedStart(page: Page, query: string): Promise<string | undefined> {
	return (await opened(page, query)).error;
}

/** What the console says when the next start changes its path: on the whole site, or in the page. */
const SITE = 'the next starts on this site in this browser draw with WebGL2';
const PAGE = 'the next start in this page draws with WebGL2';

test('a refused shader that is known to last gives each later visit WebGL2', async ({ page }) => {
	await refusePipelines(page);
	const whole = consoleText(page, 'did not build');
	const promise = consoleText(page, SITE);
	const error = await failedStart(page, '&refuse=validation');
	// One warning holds the browser's whole text. The error that a page shows is short, and it quotes
	// the compiler's reason.
	expect(await whole).toContain('#version 310 es');
	expect(await whole).toContain(REASON);
	await promise;
	expect(error).toContain('E1309');
	expect(error).toContain(REASON);
	expect(error).not.toContain('#version');

	const warning = consoleText(page, 'this start draws with WebGL2');
	const { tier, refusal } = await start(page);
	expect(tier).toBe('webgl2');
	expect(refusal).toContain(REASON);
	expect(await warning).toContain(REASON);
});

test('a page that names a path, and a new version of the browser, get WebGPU', async ({ page }) => {
	await refusePipelines(page);
	await failedStart(page, '&refuse=validation');
	expect(await kept(page)).toBe('note');
	expect(await start(page, '&gpu=webgpu')).toEqual(WEBGPU);
	expect(await kept(page)).toBe('note');
	expect(await start(page, '&browser=Chrome/999')).toEqual(WEBGPU);
	expect(await kept(page)).toBe('nothing');
});

test('a shader that is refused twice does so too, and its start draws on', async ({ page }) => {
	await refusePipelines(page);
	// The frames go on without the objects, and the page hears E1307.
	const error = consoleText(page, 'E1307');
	const promise = consoleText(page, SITE);
	expect(await start(page, '&refuse=internal')).toEqual(WEBGPU);
	expect(await error).toContain(REASON);
	await promise;
	expect((await start(page)).tier).toBe('webgl2');
});

test('any other refusal needs a second one, some minutes later in another visit', async ({
	page,
}) => {
	await refusePipelines(page);
	const invalid = '&refuse=invalid';
	const promise = consoleText(page, PAGE);
	expect(await failedStart(page, invalid)).toContain('Vertex module is not valid');
	await promise;
	// A visit that fails at once after the first changes nothing.
	await failedStart(page, invalid);
	expect(await kept(page)).toBe('suspicion');
	await age(page, 11);
	const later = consoleText(page, SITE);
	await failedStart(page, invalid);
	await later;
	expect((await start(page)).tier).toBe('webgl2');
});

test('a visit that draws the scene clears the suspicion', async ({ page }) => {
	await refusePipelines(page);
	await failedStart(page, '&refuse=invalid');
	expect(await kept(page)).toBe('suspicion');
	expect(await start(page)).toEqual(WEBGPU);
	await expect.poll(() => kept(page), { timeout: WAIT }).toBe('nothing');
});

test('a refused shader on a path that the page named leaves the next start alone', async ({
	page,
}) => {
	await refusePipelines(page);
	expect(await failedStart(page, '&refuse=validation&gpu=webgpu')).toContain(REASON);
	expect(await kept(page)).toBe('nothing');
	expect(await start(page)).toEqual(WEBGPU);
});

test('a full memory and a lost GPU leave the next start alone', async ({ page }) => {
	await refusePipelines(page);
	const missing = consoleText(page, 'E1307');
	await page.goto(`${START}&refuse=memory`);
	expect(await missing).toContain('OUT_OF_DEVICE_MEMORY');
	expect(await kept(page)).toBe('nothing');

	// The first visit stored the list of its pipelines if a frame drew before the page went. A start
	// that reads the list builds them ahead, and one that fails there is built again without a word. The
	// lost GPU refuses one build alone, so this start reads no list, and its frames ask for that build.
	const failed = consoleText(page, 'did not build');
	await page.goto(`${START}&refuse=lost&builds=fresh`);
	await failed;
	// The engine draws on with a new device, so the page ends without an error.
	expect((await pageResultWhileProgressing<StartResult>(page, WAIT)).error).toBeUndefined();
	expect(await kept(page)).toBe('nothing');
});

test('a GPU lost while it builds the stored pipeline list costs no error', async ({ page }) => {
	await refusePipelines(page);
	expect(await start(page)).toEqual(WEBGPU);
	await page.waitForFunction(() => {
		const { localStorage } = globalThis as unknown as { localStorage: object };
		return Object.keys(localStorage).some((key) => key.startsWith('null3d.pipelines:'));
	});

	const reports: string[] = [];
	page.on('console', (entry) => {
		if (entry.text().includes('did not build')) reports.push(entry.text());
	});
	const recovered = consoleText(page, 'the engine started a new device');
	// The page waits until the scene rests, so the news of the loss comes while the engine draws. Then
	// it reads a frame of the new device back.
	const { error, capabilities, mode, capture } = await opened(page, '&refuse=lost&settled&capture');
	expect(error).toBeUndefined();
	await recovered;
	expect({ tier: capabilities.tier, refusal: mode.webgpuRefusal }).toEqual(WEBGPU);
	expect(await page.evaluate(() => (globalThis as unknown as PageGlobals).building)).toBe(true);
	// The refused build came from the list, since a build that a frame asked for reports its failure.
	expect(reports).toEqual([]);
	expect(await kept(page)).toBe('nothing');
	expect(objectPixels(capture)).toBeGreaterThan(OBJECT_PIXELS);
});

test('a page that closes during its start leaves the next start alone', async ({ page }) => {
	await refusePipelines(page);
	await page.goto(`${START}&refuse=never`);
	await page.waitForFunction(() => (globalThis as unknown as PageGlobals).building);
	expect(await start(page)).toEqual(WEBGPU);
	expect(await kept(page)).toBe('nothing');
});

/** How long the engine waits for the news of a lost GPU before it reports a refusal, in milliseconds. */
const REPORT_WAIT = 250;

/** What the page counts while it holds the engine's reports back. */
interface HeldReports {
	heldReports?: { held: number; given: number };
}

/**
 * Holds back each report of a pipeline that did not build until the engine has destroyed its device,
 * so every report comes after the stop. The engine says in the console that a pipeline did not build,
 * and waits `reportWait` milliseconds from the same task on for a loss that would explain it.
 */
function holdReports(reportWait: number): void {
	const globals = globalThis as unknown as PageGlobals & HeldReports;
	const { GPUDevice, setTimeout: wait } = globals as typeof globals & typeof globalThis;
	if (!GPUDevice) return;
	const counts = { held: 0, given: 0 };
	globals.heldReports = counts;
	const reports: (() => void)[] = [];
	let failing = false;
	let stopped = false;
	const { warn } = console;
	console.warn = (...words: unknown[]) => {
		warn(...words);
		if (!String(words[0]).includes('did not build')) return;
		failing = true;
		wait(() => {
			failing = false;
		}, 0);
	};
	globalThis.setTimeout = ((then: () => void, ms?: number) => {
		if (!failing || stopped || ms !== reportWait) return wait(then, ms);
		counts.held++;
		return reports.push(then);
	}) as typeof setTimeout;
	const { destroy } = GPUDevice.prototype;
	GPUDevice.prototype.destroy = function (this: Device) {
		destroy.call(this);
		stopped ||= reports.length > 0;
		for (const report of reports.splice(0))
			wait(() => {
				counts.given++;
				report();
			}, 0);
	};
}

test('an engine that stops before the report of a refusal leaves the next start alone', async ({
	page,
}) => {
	await refusePipelines(page);
	await page.addInitScript(holdReports, REPORT_WAIT);
	await page.goto(`${START}&nomeasure&refuse=internal`);
	expect((await pageResultWhileProgressing<StartResult>(page, WAIT)).error).toBeUndefined();
	const given = () =>
		page.evaluate(() => {
			const { heldReports } = globalThis as HeldReports;
			return `${heldReports?.given} of ${heldReports?.held}`;
		});
	await expect.poll(given).toMatch(/^([1-9]\d*) of \1$/);
	expect(await kept(page)).toBe('nothing');
});

/**
 * Opens the page that starts twice on one canvas and then on a new one, and gives back the path or
 * the failure's code of each start.
 */
async function threeStarts(page: Page, query: string): Promise<string[]> {
	await page.goto(`start-again.html?${PRESET}&${query}`);
	return (await pageResultWhileProgressing<{ starts: string[] }>(page, WAIT)).starts;
}

/** Takes the browser's storage away, as a browser that blocks it does. */
async function blockStorage(page: Page): Promise<void> {
	await page.addInitScript(() => {
		for (const name of ['sessionStorage', 'localStorage'])
			Object.defineProperty(globalThis, name, {
				get() {
					throw new Error('The operation is insecure.');
				},
			});
	});
}

test('a new canvas draws with WebGL2 after any refusal, also without storage', async ({ page }) => {
	await refusePipelines(page);
	await blockStorage(page);
	expect(await threeStarts(page, 'threads=off&render=main&refuse=invalid')).toEqual([
		'E1309',
		'E1419',
		'webgl2',
	]);
});

test('a page that asks for WebGL2 by name after a refusal hears that it needs a new canvas', async ({
	page,
}) => {
	await refusePipelines(page);
	expect(await threeStarts(page, 'threads=off&render=main&refuse=invalid&named')).toEqual([
		'E1309',
		'E1419',
		'webgl2',
	]);
});

test('a canvas that drew without some objects keeps WebGPU', async ({ page }) => {
	await refusePipelines(page);
	expect(await threeStarts(page, 'threads=off&render=main&refuse=internal&missing')).toEqual([
		'webgpu',
		'webgpu',
		'webgl2',
	]);
});

test('a shader that is refused in a worker moves the next start too', async ({ page }) => {
	// The page cannot reach into the worker that draws, so the worker's own script refuses.
	let changed = 0;
	await page.route(/worker[^/]*\.js/, async (route) => {
		const response = await route.fetch();
		changed++;
		const refuse = `(${refuseBuilds.toString()})(${JSON.stringify({ reason: REASON, always: 'validation' })});`;
		await route.fulfill({ response, body: `${refuse}\n${await response.text()}` });
	});
	expect(await threeStarts(page, 'render=worker')).toEqual(['E1309', 'E1419', 'webgl2']);
	expect(changed).toBeGreaterThan(0);
});

/** The page's document, as far as the test of its canvas reads it. */
interface PageDocument {
	document: { querySelector(tag: 'canvas'): { getContext(kind: 'webgl2'): object | null } | null };
}

/** The starter project's page, whose pipelines the browser refuses where `refuse` names a way. */
const STARTER = 'start-again.html?case=starter&threads=off&render=main';

test('the starter project draws with WebGL2 on a new canvas, in the same visit', async ({
	page,
}) => {
	await refusePipelines(page);
	let loads = 0;
	page.on('load', () => loads++);
	const fallen = consoleText(page, 'this start draws with WebGL2');
	await page.goto(`${STARTER}&refuse=invalid`);
	await fallen;
	await page.waitForFunction(
		() => (globalThis as unknown as { starterDrew?: number }).starterDrew,
		undefined,
		{ timeout: WAIT },
	);
	expect(loads).toBe(1);
	// The new canvas keeps the size that the page's styles give the first.
	await expect(page.locator('canvas')).toHaveCount(1);
	await expect(page.locator('canvas')).toBeVisible();
	// The canvas on the page is the one that draws: the first gave a WebGPU context, and no other.
	expect(
		await page.evaluate(() => {
			const { document } = globalThis as unknown as PageDocument;
			return document.querySelector('canvas')?.getContext('webgl2') != null;
		}),
	).toBe(true);
	await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the starter project shows a text where no path is left', async ({ page }) => {
	await refusePipelines(page);
	// The page names its path, so the engine may choose no other.
	await page.goto(`${STARTER}&refuse=invalid&gpu=webgpu`);
	await expect(page.getByRole('alert')).toContainText(
		'The 3D scene could not start on this device.',
		{ timeout: WAIT },
	);
	await expect(page.locator('canvas')).toHaveCount(0);
});
