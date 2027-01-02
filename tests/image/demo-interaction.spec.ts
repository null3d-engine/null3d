// The demos take the user's input at any moment. Playwright drives the mouse and the keys over the
// live demos, and the probe sketch reports where each demo's camera and moving objects are, with the
// sketch time of the frame that answered. A hover leads the math demo's lamp and leaves its camera
// alone. In the instances demo, a drag hands the scripted camera over to the user with no jump, the
// script then stops moving it, and the wheel zooms. In the walk and fly demo, a key hands the
// scripted walk over to first-person controls, and Space switches to fly controls. In the weighted
// transparency demo, a key and the controls HUD swap the two blends and the picture follows, while
// the pointer leaves the blend alone. In the deterministic simulation demo, the page's own listeners
// take a key and a drag, which walk and turn the camera that the simulation computes, and its replay
// ends with the camera where the run left it. Its page part stops with the demo, by its signal, its
// engine's destroy or its engine's failure, and its room fill ends quietly when the stop cuts it
// short. A page part that does not load fails the demo's start, also after the first frame. A demo
// that the page leaves while its part loads starts no part and leaves the next demo's choices,
// HUD and overlay alone. A finger whose capture the browser refuses is not counted among the
// fingers down. A demo whose drawing fails at its first frame says why on its loading card. A demo
// whose shaders the GPU refuses on WebGPU draws with WebGL2 in the same visit, and shows no failure.
// CI's software GPU draws only a few frames a second, and a frame's step is at most 0.25 s, so
// sketch time can run slower than the page's. Every check therefore waits on sketch time or on a
// condition, never on the page's clock alone.
import { type Browser, expect, type Page, test } from '@playwright/test';
import { frameDifference, readFrame } from '../lib/canvas-frame.ts';
import { prefixEngineScripts, restoreEngineScripts } from '../lib/engine-scripts.ts';
import { pageResult } from '../lib/page-result.ts';
import type { DemoProbe } from '../pages/lib/demo-probe.ts';

/** How long a wait on sketch time or on a condition may take, in milliseconds of page time. */
const PATIENCE = 60_000;
/**
 * How long a camera may take to come to rest. It coasts over many frames, and a CI runner that drew
 * them slowly still saw it move 3 cm between two probes after one wait of `PATIENCE`.
 */
const REST_PATIENCE = 3 * PATIENCE;
/**
 * How long the engine's first frame may take to arrive during the swap test. The page takes its
 * loading overlay away on that frame, and a picture read before it is an empty canvas, so the read
 * would pay the frame loop's whole wait for a frame that is not coming. A software GPU builds every
 * pipeline before its first frame, and that took over three minutes on a busy runner.
 */
const FIRST_FRAME_MS = 300_000;
/**
 * How long a key's change of the blend may take to show in the canvas. A switch costs the page work
 * and a frame read costs the frame loop a whole frame, so on a software GPU one read can take many
 * seconds and a few of them fill a minute before the change is in a frame. The wait gives a slow
 * software GPU room for a few such reads.
 */
const CHANGE_MS = 180_000;

/** Opens a demo on the probe page, with any more switches, and collects the page's errors. */
async function open(page: Page, demo: string, switches = ''): Promise<string[]> {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => {
		// The page has no icon, and the browser's request for one is no fault of the demo.
		if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico'))
			errors.push(message.text());
	});
	// The interaction does not depend on the look. The Low preset draws the light version of each
	// demo, as on a phone, which CI's software GPU draws several times faster than the full look.
	await page.goto(`demo-probe.html?demo=${demo}&preset=low${switches && `&${switches}`}`);
	// A software GPU on a busy machine can take half a minute to start a demo, so the wait is the
	// same one that the probes below give a frame. A page that never publishes still fails.
	const result = await pageResult<{ error?: string }>(page, PATIENCE);
	expect(result.error).toBeUndefined();
	return errors;
}

const probe = (page: Page) =>
	page.evaluate(() =>
		(globalThis as { demoProbe?: () => Promise<DemoProbe> }).demoProbe?.(),
	) as Promise<DemoProbe>;

const apart = (a: number[], b: number[]) =>
	Math.hypot(...a.map((value, k) => value - (b[k] as number)));

// Each test waits several times, for the page's start and then for each probe, so it may take
// longer than the default limit on a slow GPU. The swap test also waits for the engine's first
// frame, which on a busy software renderer can take minutes past the page's own start, so the limit
// covers the worst case of every wait in it rather than the common one.
// Each test opens a demo page of its own, so they run in parallel: as one group they held a shard
// for as long as all four take, which set the floor under every shard's time.
test.describe.configure({ mode: 'parallel', timeout: 780_000 });

/** The probe of the first frame at or after the sketch time `time`. */
async function probeAt(page: Page, time: number): Promise<DemoProbe> {
	let report = await probe(page);
	await expect
		.poll(
			async () => {
				report = await probe(page);
				return report.time;
			},
			{ timeout: PATIENCE },
		)
		.toBeGreaterThanOrEqual(time);
	return report;
}

/** Waits until the camera rests: two probes at least a fifth of a second apart move it under 2 cm. */
async function rest(page: Page, from: DemoProbe): Promise<DemoProbe> {
	let last = from;
	await expect
		.poll(
			async () => {
				const next = await probeAt(page, last.time + 0.2);
				const moved = apart(next.camera, last.camera);
				last = next;
				return moved;
			},
			{ timeout: REST_PATIENCE },
		)
		.toBeLessThan(0.02);
	return last;
}

/** The math demo's lamp: the first dynamic mesh it makes, the lamp's bulb. */
const lightX = (report: DemoProbe) => (report.objects[0] as number[])[0] as number;

test('a hover leads the math demo lamp, and leaves its camera alone', async ({ page }) => {
	const errors = await open(page, 'math');
	const start = await probe(page);
	// The left of the canvas points over the left of the floor, and the right over the right.
	for (const [x, side] of [
		[80, -1],
		[560, 1],
	] as const) {
		await page.mouse.move(x, 180);
		await page.mouse.move(x + 2, 182);
		await expect
			.poll(async () => side * lightX(await probe(page)), { timeout: PATIENCE })
			.toBeGreaterThan(3);
		// The scripted light stays more than 3 m to one side for at most 2.4 s at a time. The led light
		// stays there for 3 s of sketch time. A small move before each probe keeps the pointer from
		// going idle, however slowly the frames come.
		const led = await probe(page);
		let report = led;
		for (let nudge = 0; report.time < led.time + 3; nudge++) {
			await page.mouse.move(x + (nudge % 2), 182);
			await page.waitForTimeout(100);
			report = await probe(page);
			expect(side * lightX(report)).toBeGreaterThan(3);
		}
	}
	expect(apart((await probe(page)).camera, start.camera)).toBeLessThan(1e-6);
	expect(errors).toEqual([]);
});

test('a drag takes the instances demo camera from its script with no jump, and the wheel zooms', async ({
	page,
}) => {
	const errors = await open(page, 'instances');
	// The script circles the camera 40 m from the middle and 11 m up, at 0.1 radians a second.
	const radius = Math.hypot(40, 11);
	const scriptSpeed = 0.1 * 40;
	// Half a second of sketch time moves the scripted camera about 2 m.
	const first = await probe(page);
	const before = await probeAt(page, first.time + 0.5);
	expect(apart(first.camera, before.camera)).toBeGreaterThan(1);

	// A short drag across: past the click limit, it turns the camera a little around the middle. A
	// press alone hands nothing over, so the script moves the camera until the drag reaches the
	// sketch, at the latest in the frame that answers the probe after the release.
	await page.mouse.move(320, 180);
	await page.mouse.down();
	const pressed = await probe(page);
	await page.mouse.move(326, 180, { steps: 3 });
	await page.mouse.up();
	const released = await probe(page);
	// The controls' damping lets the camera coast after the drag. Wait until it rests.
	const taken = await rest(page, released);
	// The camera stays on the script's circle: a jump to another pose would leave it.
	expect(Math.hypot(...taken.camera)).toBeCloseTo(radius, 1);
	expect(taken.camera[1]).toBeCloseTo(11, 1);
	// From the script's place at the press: the script's motion until the release, the drag's turn
	// of 6 pixels (a turn of 2π for the canvas's 360 pixels of height), and one frame to spare.
	const dragTurn = ((2 * Math.PI * 6) / 360) * 40;
	const allowed = scriptSpeed * (released.time - pressed.time + 0.25) + dragTurn;
	expect(apart(taken.camera, pressed.camera)).toBeLessThan(allowed);
	// The script, which would move the camera 4 m in a second, no longer moves it.
	const later = await probeAt(page, taken.time + 1);
	expect(apart(later.camera, taken.camera)).toBeLessThan(0.05);

	await page.mouse.wheel(0, -400);
	await expect
		.poll(async () => Math.hypot(...(await probe(page)).camera), { timeout: PATIENCE })
		.toBeLessThan(radius * 0.9);
	expect(errors).toEqual([]);
});

test('a key hands the walk and fly demo to first-person controls, and Space to fly controls', async ({
	page,
}) => {
	const errors = await open(page, 'walk-and-fly');
	// The scripted walk moves the camera up the aisle, with the eye 2.6 m over the ground.
	const first = await probe(page);
	const before = await probeAt(page, first.time + 0.5);
	expect(apart(first.camera, before.camera)).toBeGreaterThan(0.1);
	// W takes the camera from the script and walks it forward, at the eye's height.
	await page.keyboard.down('KeyW');
	const pressed = await probe(page);
	const walked = await probeAt(page, pressed.time + 1);
	await page.keyboard.up('KeyW');
	expect(apart(walked.camera, pressed.camera)).toBeGreaterThan(0.5);
	expect(walked.camera[1]).toBeCloseTo(2.6, 1);
	// Once the walk eases to a stop, the script no longer moves the camera.
	const stopped = await rest(page, walked);
	const later = await probeAt(page, stopped.time + 1);
	expect(apart(later.camera, stopped.camera)).toBeLessThan(0.05);
	// Space switches to fly controls, whose R key lifts the camera off the floor.
	await page.keyboard.press('Space');
	await page.keyboard.down('KeyR');
	const flown = await probeAt(page, later.time + 1.5);
	await page.keyboard.up('KeyR');
	expect(flown.camera[1]).toBeGreaterThan(3.5);
	expect(errors).toEqual([]);
});

/**
 * Makes each GPU texture fail as an iPad's does once the browser took the GPU away, in every thread, so
 * the thread that draws fails at its first frame, after the engine has started.
 */
const TEXTURES_FAIL = `if (typeof GPUDevice !== 'undefined') GPUDevice.prototype.createTexture = () => {
	throw new DOMException('GPUDevice.createTexture: Unable to create texture.', 'InvalidStateError');
};`;

/**
 * Closes the page's context, then opens and closes another one in the same browser. On CI's
 * software GPU the GPU process can still be building a demo's pipelines after its drawing fails or
 * falls back, and the browser then takes long to open the next context, even after the page's
 * context closes. A test whose own limit has room waits for that here, so the next test's shorter
 * context setup does not pay the wait.
 */
async function waitForNextContext(browser: Browser, page: Page): Promise<void> {
	await page.context().close();
	const next = await browser.newContext();
	await next.close();
}

// The engine starts its frames once the setup has run, so a failure of the thread that draws at the
// first frame comes after createEngine has resolved. engine.firstFrame then rejects with it, and
// the demos page shows it on the loading card instead of waiting for a frame that never comes.
test('a demo whose drawing fails at its first frame shows the failure on its loading card', async ({
	browser,
	page,
}) => {
	await prefixEngineScripts(page, TEXTURES_FAIL);
	// ?bench publishes the engine as createEngine resolves, which shows that the start got that far.
	await page.goto('/examples/index.html?demo=instances&preset=low&gpu=webgpu&bench');
	// The demos page turns a call on a lost device into one sentence a visitor can act on.
	await expect(page.locator('.loader--error')).toContainText(
		'The browser took the graphics processor away from this scene, so it stopped.',
		{ timeout: PATIENCE },
	);
	restoreEngineScripts(page);
	expect(
		await page.evaluate(
			() => (globalThis as { __null3dEngine?: unknown }).__null3dEngine !== undefined,
		),
	).toBe(true);
	await waitForNextContext(browser, page);
});

/** Refuses the shaders of the scene's meshes on WebGPU, in every thread, as a phone's compiler does. */
const SHADERS_REFUSED = `if (typeof GPUDevice !== 'undefined' && !globalThis.shadersRefused) {
	globalThis.shadersRefused = true;
	const build = GPUDevice.prototype.createRenderPipelineAsync;
	GPUDevice.prototype.createRenderPipelineAsync = function (descriptor) {
		if (!descriptor.label?.startsWith('mesh ')) return build.call(this, descriptor);
		return Promise.reject(
			new GPUPipelineError('Vertex module is not valid', { reason: 'validation' }),
		);
	};
}`;

/** The text of a refused shader, which a demo shows only when no start is left. */
const REFUSED_TEXT = 'cannot draw this scene with WebGPU';

/** Keeps the text of each failure box that the page ever shows, also one that leaves again. */
async function watchFailures(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const globals = globalThis as unknown as {
			failures: string[];
			document: { querySelector(selector: string): { textContent: string } | null };
			MutationObserver: new (
				seen: () => void,
			) => { observe(target: unknown, options: Record<string, unknown>): void };
		};
		globals.failures = [];
		new globals.MutationObserver(() => {
			const text = globals.document.querySelector('.loader--error')?.textContent;
			if (text && !globals.failures.includes(text)) globals.failures.push(text);
		}).observe(globals.document, { subtree: true, childList: true, attributeFilter: ['class'] });
	});
}

const failuresSeen = (page: Page): Promise<string[]> =>
	page.evaluate(() => (globalThis as unknown as { failures: string[] }).failures);

// The replay demo has a page part, which the second start runs again on the new canvas.
for (const demo of ['instances', 'replay']) {
	test(`the ${demo} demo draws with WebGL2 after the GPU refused its shaders, and shows no failure`, async ({
		browser,
		page,
	}) => {
		await watchFailures(page);
		await prefixEngineScripts(page, SHADERS_REFUSED);
		// ?bench publishes the engine that draws.
		await page.goto(`/examples/index.html?demo=${demo}&preset=low&bench`);
		// The demo draws on the canvas that replaced the first once that canvas shows its first
		// frame. A settled scene waits for more that a software GPU takes minutes over, such as the
		// calibration and every full texture chain, so this waits for that frame and for an overlay
		// without a failure. The overlay itself stays until the scene settles.
		await page
			.locator('main > canvas[data-null3d-first-frame]')
			.waitFor({ state: 'attached', timeout: FIRST_FRAME_MS });
		await expect(page.locator('.loader--error')).toHaveCount(0);
		expect(
			await page.evaluate(
				() =>
					(globalThis as { __null3dEngine?: { capabilities: { tier: string } } }).__null3dEngine
						?.capabilities.tier,
			),
		).toBe('webgl2');
		expect(await failuresSeen(page)).toEqual([]);
		await expect(page.locator('.sheet')).toBeHidden();
		await expect(page.locator('main > canvas')).toHaveCount(1);
		// The second start alone filled the bar of the demo's buttons.
		const buttons = page.locator('.choices button');
		const names = await buttons.allTextContents();
		expect(new Set(names).size).toBe(names.length);
		if (demo === 'replay') expect(names.length).toBeGreaterThan(0);
		restoreEngineScripts(page);
		await waitForNextContext(browser, page);
	});
}

test('a demo whose shaders the GPU refuses on a named path shows why', async ({
	browser,
	page,
}) => {
	await prefixEngineScripts(page, SHADERS_REFUSED);
	await page.goto('/examples/index.html?demo=instances&preset=low&gpu=webgpu');
	await expect(page.locator('.loader--error')).toContainText(REFUSED_TEXT, { timeout: PATIENCE });
	await expect(page.locator('.loader')).toHaveCount(1);
	restoreEngineScripts(page);
	await waitForNextContext(browser, page);
});

test('a page part that does not load is the only failure on the page, also after refused shaders', async ({
	browser,
	page,
}) => {
	await watchFailures(page);
	await prefixEngineScripts(page, SHADERS_REFUSED);
	await page.route('**/examples/replay/page.ts*', (route) =>
		route.fulfill({ status: 500, body: 'the page part failed on purpose' }),
	);
	await page.goto('/examples/index.html?demo=replay&preset=low');
	await expect(page.locator('.loader--error')).toContainText("The demo's page part did not start", {
		timeout: PATIENCE,
	});
	await expect(page.locator('.sheet')).toBeVisible();
	await expect(page.locator('.loader')).toHaveCount(1);
	expect(await failuresSeen(page)).toHaveLength(1);
	restoreEngineScripts(page);
	await waitForNextContext(browser, page);
});

test('a key swaps the weighted demo between its two blends, as the HUD does, and the pointer does not', async ({
	page,
}) => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('console', (message) => {
		if (message.type() === 'error' && !message.location().url.endsWith('/favicon.ico'))
			errors.push(message.text());
	});
	// The demos page publishes its running engine behind ?bench, which reads the canvas with no page
	// element over it. The Low preset draws the same blend several times faster on a software GPU.
	await page.goto('/examples/index.html?demo=weighted-transparency&preset=low&bench');
	await page.waitForFunction(
		() => (globalThis as { __null3dEngine?: unknown }).__null3dEngine !== undefined,
		undefined,
		{ timeout: PATIENCE },
	);
	// The label over the brazier names the blend on show.
	const label = page.locator('.label');
	await expect(label).toHaveText('Weighted blending', { timeout: PATIENCE });
	// A read before the engine's first frame waits on a frame that is not coming, so the checks start
	// from that frame, which the canvas marks.
	await page
		.locator('canvas[data-null3d-first-frame]')
		.waitFor({ state: 'attached', timeout: FIRST_FRAME_MS });
	// The scene's own drift over the gap that the key's change is measured over.
	const before = await readFrame(page);
	await page.waitForTimeout(400);
	const rest = await readFrame(page);
	const drift = frameDifference(rest, before);
	// The loading overlay takes the pointer until the scene has settled.
	await page
		.locator('.stage[data-scene-ready]')
		.waitFor({ state: 'attached', timeout: FIRST_FRAME_MS });
	// A hover over the right half of the canvas leaves the blend alone.
	const box = await page.locator('canvas').boundingBox();
	if (!box) throw new Error('the page has no canvas');
	await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.5);
	await page.mouse.move(box.x + box.width * 0.8 + 2, box.y + box.height * 0.5 + 2);
	await page.waitForTimeout(1500);
	await expect(label).toHaveText('Weighted blending');
	// The key swaps the blend, and the picture changes by more than the scene drifts over the same
	// gap. A slow GPU may draw no frame within a fixed wait, so the difference is polled.
	const parked = await readFrame(page);
	await page.keyboard.press('KeyS');
	await expect(label).toHaveText('Sorted blending', { timeout: PATIENCE });
	let change = 0;
	await expect
		.poll(
			async () => {
				change = frameDifference(await readFrame(page), parked);
				return change;
			},
			{ timeout: CHANGE_MS },
		)
		.toBeGreaterThan(Math.max(2, drift * 3));
	// A second press gives the weighted blending back.
	await page.keyboard.press('KeyS');
	await expect(label).toHaveText('Weighted blending', { timeout: PATIENCE });
	// The controls HUD names the blend and the key, and its buttons pick a blend with no keyboard.
	await page.locator('.hud__chevron').click();
	const blend = page.locator('#hud-panel-blend');
	const weighted = blend.getByRole('button', { name: /Weighted/ });
	const sorted = blend.getByRole('button', { name: /Sorted/ });
	await expect(page.getByRole('tab', { name: 'Blending' })).toHaveAttribute(
		'aria-selected',
		'true',
	);
	await expect(weighted).toHaveAttribute('aria-pressed', 'true');
	await expect(sorted).toContainText('S');
	await sorted.click();
	await expect(label).toHaveText('Sorted blending', { timeout: PATIENCE });
	await expect(sorted).toHaveAttribute('aria-pressed', 'true');
	// The key and the HUD set one mode, so the key turns the HUD's pick back.
	await page.keyboard.press('KeyS');
	await expect(label).toHaveText('Weighted blending', { timeout: PATIENCE });
	await expect(weighted).toHaveAttribute('aria-pressed', 'true');
	expect(errors).toEqual([]);
});

test('the deterministic simulation demo takes its own input, and its replay ends where the run did', async ({
	page,
}) => {
	const errors = await open(page, 'replay');
	const run = page.getByRole('group', { name: 'Run' });
	const status = run.locator('[aria-live="polite"]');
	await expect(status).toHaveText('0 of 12 orbs', { timeout: PATIENCE });
	const start = await probe(page);
	// The page's own listeners take a held key and a drag, as the engine runs with input off. The
	// simulation walks the camera forward and turns it.
	await page.keyboard.down('KeyW');
	await expect
		.poll(async () => apart((await probe(page)).camera, start.camera), { timeout: PATIENCE })
		.toBeGreaterThan(1);
	await page.mouse.move(300, 180);
	await page.mouse.down();
	await page.mouse.move(420, 150, { steps: 8 });
	await page.mouse.up();
	await page.keyboard.up('KeyW');
	// The walk eases to a stop, so the camera keeps creeping after it rests to the eye. The replay is
	// judged from where it stopped.
	let played = await rest(page, await probe(page));
	await expect
		.poll(
			async () => {
				const next = await probeAt(page, played.time + 0.2);
				const moved = apart(next.camera, played.camera);
				played = next;
				return moved;
			},
			{ timeout: PATIENCE },
		)
		.toBeLessThan(1e-5);
	expect(apart(played.cameraTurn, start.cameraTurn)).toBeGreaterThan(0.05);
	// The replay starts again from the seed: the camera goes back to the run's start, then follows
	// the logged ticks to the run's own state.
	await run.getByRole('button', { name: 'Replay' }).click();
	await expect(status).toHaveText(/^Replaying/, { timeout: PATIENCE });
	// A frame steps at most a quarter second of ticks, and a frame on CI's software GPU takes far
	// longer, so the replay plays slower than the run did: about 6.5 of its 7 seconds in a minute.
	// Its end gets the time of three such waits, inside the file's own limit.
	await expect(status).toHaveText('Replay ended on the same state', { timeout: 3 * PATIENCE });
	const replayed = await rest(page, await probe(page));
	expect(apart(replayed.camera, played.camera)).toBeLessThan(1e-3);
	expect(apart(replayed.cameraTurn, played.cameraTurn)).toBeLessThan(1e-3);
	expect(errors).toEqual([]);
});

test("the deterministic simulation demo's page part stops with the demo, by its signal or its engine's destroy", async ({
	page,
}) => {
	// A sketch on the page's thread reports its errors on the page, where a stray one would show.
	for (const [how, switches] of [
		['signal', ''],
		['destroy', ''],
		['destroy', 'sketch-thread=main'],
	] as const) {
		const errors = await open(page, 'replay', switches);
		const run = page.getByRole('group', { name: 'Run' });
		await expect(run).toHaveCount(1, { timeout: PATIENCE });
		await page.evaluate(
			(stop) => (globalThis as { stopDemo?: (how: string) => Promise<void> }).stopDemo?.(stop),
			how,
		);
		// The part takes its buttons away with its listeners and its frame loop. The destroy comes
		// right after the start, before the room's fill arrives, which then ends quietly.
		await expect(run).toHaveCount(0);
		expect(errors).toEqual([]);
	}
});

test("the deterministic simulation demo's room fill ends quietly when the stop cuts it short", async ({
	page,
}) => {
	// The fill's code answers only once the engine has stopped. The sketch runs on the page's
	// thread, which outlives the engine, so the fill then reaches the stopped engine.
	let stopped = () => {};
	const stop = new Promise<void>((resolve) => {
		stopped = resolve;
	});
	let answered = () => {};
	const answer = new Promise<void>((resolve) => {
		answered = resolve;
	});
	await page.route('**/scene/builtin-environments*', async (route) => {
		await stop;
		await route.continue();
		answered();
	});
	const errors = await open(page, 'replay', 'sketch-thread=main');
	await expect(page.getByRole('group', { name: 'Run' })).toHaveCount(1, { timeout: PATIENCE });
	await page.evaluate(() =>
		(globalThis as { stopDemo?: (how: string) => Promise<void> }).stopDemo?.('destroy'),
	);
	stopped();
	await answer;
	// A few turns of the page's own clock, for the fill to reach the engine and settle.
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1000)));
	expect(errors).toEqual([]);
});

test("the deterministic simulation demo's page part stops when its engine fails", async ({
	page,
}) => {
	await open(page, 'replay');
	const run = page.getByRole('group', { name: 'Run' });
	await expect(run).toHaveCount(1, { timeout: PATIENCE });
	// The engine's next frame step throws, and E1404 ends its frames.
	await page.evaluate(() =>
		(globalThis as { stopDemo?: (how: string) => Promise<void> }).stopDemo?.('fail'),
	);
	await expect(run).toHaveCount(0, { timeout: PATIENCE });
});

test('a press whose capture the browser refuses leaves the next drag free to turn the view', async ({
	page,
}) => {
	const errors = await open(page, 'replay');
	const start = await probe(page);
	// A press of a pointer that is not down: the browser refuses its capture.
	await page.evaluate(() => {
		const scope = globalThis as unknown as {
			document: { querySelector(selector: string): { dispatchEvent(event: unknown): boolean } };
			PointerEvent: new (type: string, init: Record<string, unknown>) => unknown;
		};
		const press = { pointerId: 77, pointerType: 'mouse', isPrimary: false, bubbles: true };
		scope.document
			.querySelector('canvas')
			.dispatchEvent(new scope.PointerEvent('pointerdown', press));
	});
	await page.mouse.move(300, 180);
	await page.mouse.down();
	await page.mouse.move(420, 150, { steps: 8 });
	await page.mouse.up();
	await expect
		.poll(async () => apart((await probe(page)).cameraTurn, start.cameraTurn), {
			timeout: PATIENCE,
		})
		.toBeGreaterThan(0.05);
	expect(errors).toEqual([]);
});

test.describe('on a touch screen', () => {
	test.use({ hasTouch: true });

	test('a finger whose capture the browser refuses does not count as a second finger later', async ({
		page,
	}) => {
		const errors = await open(page, 'replay');
		// A touch of a finger that is not down: the browser refuses its capture.
		await page.evaluate(() => {
			const scope = globalThis as unknown as {
				document: { querySelector(selector: string): { dispatchEvent(event: unknown): boolean } };
				PointerEvent: new (type: string, init: Record<string, unknown>) => unknown;
			};
			const press = { pointerId: 78, pointerType: 'touch', isPrimary: false, bubbles: true };
			scope.document
				.querySelector('canvas')
				.dispatchEvent(new scope.PointerEvent('pointerdown', press));
		});
		const start = await rest(page, await probe(page));
		// One real finger drags across the view and stays down for a second of sketch time. Two
		// fingers down would walk forward.
		const touch = await page.context().newCDPSession(page);
		const at = (x: number, y: number) => [{ x, y, id: 1 }];
		await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(300, 180) });
		for (let step = 1; step <= 8; step++)
			await touch.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: at(300 + step * 15, 180 - step * 4),
			});
		await expect
			.poll(async () => apart((await probe(page)).cameraTurn, start.cameraTurn), {
				timeout: PATIENCE,
			})
			.toBeGreaterThan(0.05);
		const held = await probeAt(page, (await probe(page)).time + 1);
		await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: at(420, 148) });
		expect(apart(held.camera, start.camera)).toBeLessThan(0.02);
		expect(errors).toEqual([]);
	});
});

test('a demo starts at the choice that the address names, in its sketch and on its buttons', async ({
	page,
}) => {
	const errors = await open(page, 'gizmos', 'mode=rotate');
	await expect(page.locator('.choice button', { hasText: 'Rotate' })).toHaveAttribute(
		'aria-pressed',
		'true',
	);
	await expect(page.locator('.choice button', { hasText: 'Translate' })).toHaveAttribute(
		'aria-pressed',
		'false',
	);
	// The page also tells the sketch that its loading overlay covers the scene.
	expect((await probe(page)).data).toEqual({ mode: 'Rotate', covered: true });
	expect(errors).toEqual([]);
});

test('the motion blur demo starts with the blur off, on its button too, for less motion', async ({
	page,
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	const errors = await open(page, 'motion-blur');
	const picked = page.locator('.choice button[aria-pressed="true"]');
	await expect(picked).toHaveText(['Off']);
	expect(errors).toEqual([]);
});

test('the motion blur demo shows the shutter in use when the motion setting changes, until a pick', async ({
	page,
}) => {
	const errors = await open(page, 'motion-blur');
	const picked = page.locator('.choice button[aria-pressed="true"]');
	await expect(picked).toHaveText(['1/30 s']);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await expect(picked).toHaveText(['Off']);
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await expect(picked).toHaveText(['1/30 s']);
	await page.locator('.choice button', { hasText: '1/15 s' }).click();
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await expect(picked).toHaveText(['1/15 s']);
	expect(errors).toEqual([]);
});

test('the motion blur demo starts at the shutter that the address names, and ignores an unknown pick', async ({
	page,
}) => {
	const errors = await open(page, 'motion-blur', 'shutter=1/15%20s');
	const picked = page.locator('.choice button[aria-pressed="true"]');
	await expect(picked).toHaveText(['1/15 s']);
	// The page gives the sketch the pick as its start data, which names the shutter to use.
	expect((await probe(page)).data).toEqual({ shutter: '1/15 s', covered: true });
	// A pick that names no option leaves the page and the sketch on the default.
	const ignored = await open(page, 'motion-blur', 'shutter=1/5%20s');
	await expect(picked).toHaveText(['1/30 s']);
	expect((await probe(page)).data).toEqual({ covered: true });
	expect([...errors, ...ignored]).toEqual([]);
});

test('a page part that does not load fails the demo start, says why, and takes the controls away', async ({
	page,
}) => {
	// The gizmos demo has choices and no page part, so the part that the page asks for does not load.
	await page.goto('demo-probe.html?demo=gizmos&preset=low&pagePart&hud');
	const result = await pageResult<{ error?: string }>(page, PATIENCE);
	expect(result.error).toMatch(/^The demo's page part did not start: /);
	await expect(page.locator('.loader')).toContainText("The demo's page part did not start");
	await expect(page.locator('.choice button')).toHaveCount(0);
	await expect(page.locator('.hud')).toBeHidden();
});

test('a page part that fails after the first frame brings the overlay back with the reason', async ({
	page,
}) => {
	// The page part's module answers only once the overlay has gone, and then with a failure.
	await page.route('**/examples/replay/page.ts*', async (route) => {
		await page.waitForFunction(
			() =>
				(
					globalThis as unknown as { document: { querySelector(selector: string): unknown } }
				).document.querySelector('.loader') === null,
			undefined,
			{ timeout: FIRST_FRAME_MS },
		);
		await route.fulfill({ status: 500, body: 'the page part failed on purpose' });
	});
	await page.goto('demo-probe.html?demo=replay&preset=low');
	const result = await pageResult<{ error?: string }>(page, FIRST_FRAME_MS);
	expect(result.error).toMatch(/^The demo's page part did not start: /);
	await expect(page.locator('.loader')).toBeVisible();
	await expect(page.locator('.loader')).toContainText("The demo's page part did not start");
});

/**
 * Holds the replay demo's page part until the returned function answers it: with the module, or
 * with a failure. `asked` resolves once the page has asked for it.
 */
async function holdPagePart(
	page: Page,
): Promise<{ asked: Promise<void>; answer: (ok: boolean) => void }> {
	let asked = () => {};
	const seen = new Promise<void>((resolve) => {
		asked = resolve;
	});
	let answer: (ok: boolean) => void = () => {};
	const answered = new Promise<boolean>((resolve) => {
		answer = resolve;
	});
	await page.route('**/examples/replay/page.ts*', async (route) => {
		asked();
		if (await answered) await route.continue();
		else await route.fulfill({ status: 500, body: 'the page part failed on purpose' });
	});
	return { asked: seen, answer };
}

/** What the page shows of the second demo: its choices, its HUD and any overlay that failed. */
const secondDemo = (page: Page) =>
	page.evaluate(() => {
		const { document } = globalThis as unknown as {
			document: {
				querySelectorAll(selector: string): { length: number };
				querySelector(selector: string): { hidden: boolean } | null;
			};
		};
		return {
			choiceButtons: document.querySelectorAll('.choice button').length,
			runGroups: document.querySelectorAll('[aria-label="Run"]').length,
			hudHidden: document.querySelector('.hud')?.hidden,
			failedOverlays: document.querySelectorAll('.loader--error').length,
		};
	});

for (const ok of [false, true]) {
	test(`a demo the page left while its part loaded leaves the next demo's page alone, when the part ${ok ? 'loads' : 'fails'}`, async ({
		page,
	}) => {
		const held = await holdPagePart(page);
		await page.goto('demo-probe.html?demo=replay&preset=low&hud&switchTo=gizmos');
		const result = await pageResult<{ error?: string }>(page, PATIENCE);
		expect(result.error).toBeUndefined();
		await held.asked;
		// The page moves to the next demo while the first one's part is still loading.
		await page.evaluate(() =>
			(globalThis as unknown as { switchDemo: () => Promise<void> }).switchDemo(),
		);
		const before = await secondDemo(page);
		expect(before.choiceButtons).toBeGreaterThan(0);
		expect(before.hudHidden).toBe(false);
		held.answer(ok);
		const first = await page.evaluate(
			() => (globalThis as unknown as { firstDemo: Promise<string> }).firstDemo,
		);
		// A failed part still fails the start of its demo, which says so to the page that started it.
		if (ok) expect(first).toBe('started');
		else expect(first).toMatch(/^failed: The demo's page part did not start: /);
		// The first demo's part never started, and its failure changed nothing that the second shows.
		expect(await secondDemo(page)).toEqual({ ...before, runGroups: 0, failedOverlays: 0 });
		await expect(page.getByText("The demo's page part did not start")).toHaveCount(0);
	});
}

test('a page part started on an aborted signal adds nothing to the page', async ({ page }) => {
	await open(page, 'replay');
	const left = await page.evaluate(() =>
		(globalThis as unknown as { startAbortedPart: () => Promise<number> }).startAbortedPart(),
	);
	expect(left).toBe(0);
});
