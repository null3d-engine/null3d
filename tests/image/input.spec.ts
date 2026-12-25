// Input in the sketch: Playwright drives the keyboard, the mouse, the wheel and touch, and a stand-in
// gamepad plays a connected pad. The sketch records what ctx.input reports each frame, and the tests
// read it back in every thread mode. Hold mode must keep all input out of the sketch, and so must
// the `input: false` option, which also adds no listener to the canvas and reads no gamepad.
import { expect, type Page, test } from '@playwright/test';
import { ENGINE_MODES, type EngineMode } from '../lib/engine-checks.ts';
import { pageResult } from '../lib/page-result.ts';

interface InputState {
	frames: number;
	pressed: Record<string, number>;
	released: Record<string, number>;
	together: string[];
	down: Record<string, boolean>;
	pointer: {
		x: number;
		y: number;
		ndcX: number;
		ndcY: number;
		buttons: number;
		isTouch: boolean;
		frame: number;
	};
	/** The frame of the pointer's last event in the sketch's count, which `frames` also counts. */
	shownFrame: number;
	moved: {
		dx: number;
		dy: number;
		dragDx: number;
		dragDy: number;
		wheel: number;
		pinch: number;
		touchDx: number;
	};
	touches: { id: number; x: number; y: number }[];
	mostTouches: number;
	stick: number;
	trigger: number;
}

/** The test canvas's size in CSS pixels, at the page's top-left corner. */
const CANVAS = { width: 320, height: 180 };

/** Runs in the page: what the sketch has recorded so far. */
const readState = () =>
	(globalThis as { inputState?: () => Promise<InputState> }).inputState?.() as Promise<InputState>;

/** Opens the input page in a thread mode, with more switches, and waits for the engine to run. */
async function open(
	page: Page,
	mode: EngineMode,
	switches = '',
): Promise<() => Promise<InputState>> {
	const query = [mode.query, switches].filter(Boolean).join('&');
	await page.goto(`input.html?${query}`);
	const result = await pageResult<{ ok: boolean; error?: string }>(page, 30_000);
	expect(result.error).toBeUndefined();
	return () => page.evaluate(readState);
}

/**
 * Runs in the page before its scripts: a stand-in for one gamepad in the standard layout, which the
 * test connects, presses and disconnects. It counts the page's reads of the gamepads.
 */
function standInGamepad(): void {
	const pad = {
		index: 0,
		id: 'stand-in pad',
		connected: true,
		mapping: 'standard',
		timestamp: 0,
		buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
		axes: [0, 0, 0, 0],
	};
	// The page's globals, which this file's types do not describe.
	const page = globalThis as unknown as {
		dispatchEvent(event: Event): boolean;
		navigator: { getGamepads(): unknown[] };
		standInPad?: unknown;
	};
	let connected = false;
	const stand = {
		reads: 0,
		pad,
		connect() {
			connected = true;
			page.dispatchEvent(new Event('gamepadconnected'));
		},
		disconnect() {
			connected = false;
			page.dispatchEvent(new Event('gamepaddisconnected'));
		},
	};
	page.standInPad = stand;
	page.navigator.getGamepads = () => {
		stand.reads++;
		return [connected ? pad : null, null, null, null];
	};
}

interface StandInPad {
	reads: number;
	pad: { buttons: { pressed: boolean; value: number }[]; axes: number[] };
	connect(): void;
	disconnect(): void;
}

/** How often the page has read the gamepads. */
const padReads = (page: Page) =>
	page.evaluate(() => (globalThis as unknown as { standInPad: StandInPad }).standInPad.reads);

for (const mode of ENGINE_MODES)
	test(`the sketch reads keys, mouse buttons, the wheel and a gamepad, ${mode.name}`, async ({
		page,
	}) => {
		await page.addInitScript(standInGamepad);
		const state = await open(page, mode);

		await page.keyboard.down('KeyW');
		await expect.poll(state).toMatchObject({ down: { KeyW: true }, pressed: { KeyW: 1 } });
		await page.keyboard.up('KeyW');
		await expect.poll(state).toMatchObject({ down: { KeyW: false }, released: { KeyW: 1 } });
		// A quick press counts once as a press and once as a release, and so does its action.
		await page.keyboard.press('Space');
		await expect
			.poll(state)
			.toMatchObject({ pressed: { Space: 1, jump: 1 }, released: { Space: 1, jump: 1 } });
		// A press and a release that reach the ring in one task of the page reach the sketch in one
		// frame, which counts both. Each tap waits for the one before it, so each lands in a frame of
		// its own. A frame could start between the two writes of a tap, but hardly for all three.
		for (let tap = 1; tap <= 3; tap++) {
			await page.evaluate(() =>
				(globalThis as { tapKey?: (code: string) => void }).tapKey?.('KeyD'),
			);
			await expect.poll(state).toMatchObject({ pressed: { KeyD: tap }, released: { KeyD: tap } });
		}
		expect((await state()).together).toContain('KeyD');

		// The first move places the pointer; the four steps after it move it 60 right and 20 down.
		await page.mouse.move(40, 30);
		await page.mouse.move(100, 50, { steps: 4 });
		await expect.poll(state).toMatchObject({
			pointer: { x: 100, y: 50, isTouch: false },
			moved: { dx: 60, dy: 20 },
		});
		const placed = await state();
		expect(placed.pointer.ndcX).toBeCloseTo((100 / CANVAS.width) * 2 - 1, 5);
		expect(placed.pointer.ndcY).toBeCloseTo(1 - (50 / CANVAS.height) * 2, 5);
		// Each pointer event names the frame that was on screen when it came, in the engine's count,
		// which also counts the setup's frames. In the sketch's count it is a frame already drawn.
		expect(placed.pointer.frame).toBeGreaterThan(0);
		expect(placed.shownFrame).toBeLessThanOrEqual(placed.frames);

		await page.mouse.down({ button: 'left' });
		await expect.poll(state).toMatchObject({ down: { Mouse0: true }, pointer: { buttons: 1 } });
		await page.mouse.up({ button: 'left' });
		await page.mouse.down({ button: 'right' });
		await page.mouse.up({ button: 'right' });
		await expect.poll(state).toMatchObject({
			pressed: { Mouse0: 1, Mouse2: 1 },
			released: { Mouse0: 1, Mouse2: 1 },
			down: { Mouse0: false, Mouse2: false },
		});
		// Only the movement between a press and its release drags.
		await page.mouse.down({ button: 'left' });
		await page.mouse.move(130, 70, { steps: 3 });
		await page.mouse.up({ button: 'left' });
		await page.mouse.move(150, 80);
		await expect.poll(state).toMatchObject({
			pointer: { x: 150, y: 80 },
			moved: { dx: 110, dy: 50, dragDx: 30, dragDy: 20 },
		});
		await page.mouse.wheel(0, 120);
		await expect.poll(state).toMatchObject({ moved: { wheel: 120, pinch: 0 } });
		// A trackpad's pinch reaches the page as wheel scroll with the Control key's flag.
		await page.evaluate(() =>
			(globalThis as { pinchWheel?: (scroll: number) => void }).pinchWheel?.(-8),
		);
		await expect.poll(state).toMatchObject({ moved: { wheel: 112, pinch: -8 } });

		// With no pad connected, the page reads the pads once, when it starts.
		expect(await padReads(page)).toBe(1);
		await page.evaluate(() => {
			const stand = (globalThis as unknown as { standInPad: StandInPad }).standInPad;
			stand.pad.buttons[0] = { pressed: true, value: 1 };
			stand.pad.axes[0] = 1;
			stand.connect();
		});
		await expect.poll(state).toMatchObject({
			pressed: { GamepadA: 1, GamepadLeftStickRight: 1, jump: 2 },
			down: { GamepadA: true, GamepadLeftStickRight: true, jump: true },
			stick: 1,
		});
		await page.evaluate(() => {
			const stand = (globalThis as unknown as { standInPad: StandInPad }).standInPad;
			stand.pad.buttons[7] = { pressed: false, value: 0.25 };
		});
		await expect.poll(state).toMatchObject({ trigger: 0.25 });
		await page.evaluate(() =>
			(globalThis as unknown as { standInPad: StandInPad }).standInPad.disconnect(),
		);
		await expect.poll(state).toMatchObject({
			released: { GamepadA: 1, GamepadLeftStickRight: 1, jump: 2 },
			stick: 0,
			trigger: 0,
		});
		// The reads stop with the last pad.
		const reads = await padReads(page);
		await page.waitForTimeout(200);
		expect(await padReads(page)).toBe(reads);
	});

for (const mode of ENGINE_MODES)
	test(`a pause releases every key, and input during the pause never reaches the sketch, ${mode.name}`, async ({
		page,
	}) => {
		const state = await open(page, mode);
		await page.keyboard.down('KeyW');
		await expect.poll(state).toMatchObject({ down: { KeyW: true } });
		await page.evaluate(() =>
			(globalThis as { pauseEngine?: (p: boolean) => void }).pauseEngine?.(true),
		);
		await page.keyboard.down('KeyD');
		await page.mouse.move(30, 30);
		await page.mouse.down();
		await page.evaluate(() =>
			(globalThis as { pauseEngine?: (p: boolean) => void }).pauseEngine?.(false),
		);
		await expect.poll(state).toMatchObject({ down: { KeyW: false }, released: { KeyW: 1 } });
		const after = await state();
		expect(after.pressed).toMatchObject({ KeyD: 0, Mouse0: 0 });
		expect(after.down).toMatchObject({ KeyD: false, Mouse0: false });
	});

test.describe('touch', () => {
	test.use({ hasTouch: true });
	for (const mode of ENGINE_MODES)
		test(`the sketch reads a tap as the main button, and two fingers as touches, ${mode.name}`, async ({
			page,
		}) => {
			const state = await open(page, mode);
			await page.touchscreen.tap(60, 40);
			await expect.poll(state).toMatchObject({
				pressed: { Mouse0: 1 },
				released: { Mouse0: 1 },
				pointer: { x: 60, y: 40, isTouch: true },
			});

			const cdp = await page.context().newCDPSession(page);
			const fingers = (dx: number) => [
				{ x: 50 + dx, y: 90, id: 1 },
				{ x: 150 + dx, y: 90, id: 2 },
			];
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(0) });
			await expect.poll(state).toMatchObject({
				touches: [
					{ x: 50, y: 90 },
					{ x: 150, y: 90 },
				],
			});
			for (const dx of [10, 20])
				await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(dx) });
			await expect.poll(state).toMatchObject({
				touches: [
					{ x: 70, y: 90 },
					{ x: 170, y: 90 },
				],
				moved: { touchDx: 40 },
			});
			await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			await expect.poll(state).toMatchObject({ touches: [], mostTouches: 2 });
		});
});

for (const mode of ENGINE_MODES)
	test(`hold mode keeps input out of the sketch, ${mode.name}`, async ({ page }) => {
		// The page presses W, the main button and the wheel during the sketch's setup. A live sketch
		// sees them in its first frame. That frame can come after the engine starts: the preset
		// check's frames run none of the sketch's code, and a slow GPU holds the next frame back
		// until it finishes them.
		const read = await open(page, mode, 'setupInput');
		await expect.poll(async () => (await read()).frames).toBeGreaterThan(0);
		const live = await read();
		expect([live.pressed.KeyW, live.pressed.Mouse0, live.moved.wheel]).toEqual([1, 1, 50]);
		// A held sketch, stepped through its 31 frames, sees none of them.
		const held = await (await open(page, mode, 'setupInput&hold=0.5'))();
		expect(held.frames).toBe(31);
		expect(held.pressed).toMatchObject({ KeyW: 0, Mouse0: 0 });
		expect(held.down).toMatchObject({ KeyW: false, Mouse0: false });
		expect(held.moved).toEqual({
			dx: 0,
			dy: 0,
			dragDx: 0,
			dragDy: 0,
			wheel: 0,
			pinch: 0,
			touchDx: 0,
		});
	});

/** What the page records of the calls on its canvases and of the listeners that it adds. */
interface CanvasCalls {
	/** The type of each listener added to a canvas, in order. */
	listeners: string[];
	/**
	 * Each listener that the engine's code added on the page's thread, as its target and its type,
	 * such as `document:visibilitychange`: the target is `canvas`, `window`, `document`, `media` for
	 * a media query, or `other`. The engine's code is a call from its files, which the dev server
	 * serves from `packages/engine/`: Playwright's own scripts add listeners to the window too.
	 */
	all: string[];
	/** The calls that captured a pointer on a canvas. */
	captures: number;
}

/**
 * Runs in the page before its scripts: records each listener that the engine's code adds on the
 * page's thread, with its target, and counts the calls that capture a pointer on a canvas.
 */
function watchCanvasCalls(): void {
	// The page's globals, which this file's types do not describe.
	type Method = (this: unknown, ...args: unknown[]) => unknown;
	const page = globalThis as unknown as {
		canvasCalls: CanvasCalls;
		document: unknown;
		EventTarget: { prototype: { addEventListener: Method } };
		HTMLCanvasElement: { new (): unknown; prototype: { setPointerCapture: Method } };
		MediaQueryList: new () => unknown;
	};
	const calls: CanvasCalls = { listeners: [], all: [], captures: 0 };
	page.canvasCalls = calls;
	const canvas = page.HTMLCanvasElement;
	const add = page.EventTarget.prototype.addEventListener;
	page.EventTarget.prototype.addEventListener = function (this: unknown, ...args: unknown[]) {
		if (this instanceof canvas) calls.listeners.push(String(args[0]));
		const target =
			this instanceof canvas
				? 'canvas'
				: this === page
					? 'window'
					: this === page.document
						? 'document'
						: this instanceof page.MediaQueryList
							? 'media'
							: 'other';
		if (new Error().stack?.includes('/packages/engine/'))
			calls.all.push(`${target}:${String(args[0])}`);
		return add.apply(this, args);
	};
	const capture = canvas.prototype.setPointerCapture;
	canvas.prototype.setPointerCapture = function (this: unknown, ...args: unknown[]) {
		calls.captures++;
		return capture.apply(this, args);
	};
}

/** What the page recorded of the calls on its canvas. */
const canvasCalls = (page: Page) =>
	page.evaluate(() => (globalThis as unknown as { canvasCalls: CanvasCalls }).canvasCalls);

/** True when a context menu event on the canvas keeps its default, which the engine otherwise stops. */
const menuAllowed = (page: Page) =>
	page.evaluate(() => {
		// The page's globals, which this file's types do not describe.
		const scope = globalThis as unknown as {
			document: { querySelector(selector: string): { dispatchEvent(event: unknown): boolean } };
			MouseEvent: new (type: string, init: { bubbles: boolean; cancelable: boolean }) => unknown;
		};
		const menu = new scope.MouseEvent('contextmenu', { bubbles: true, cancelable: true });
		return scope.document.querySelector('canvas').dispatchEvent(menu);
	});

/** The types of the listeners that the engine adds to its canvas while it listens for input. */
const CANVAS_INPUT = ['pointermove', 'pointerdown', 'pointerleave', 'wheel', 'contextmenu'];
/** Every type of listener that takes input, on any target. */
const INPUT_TYPES = new Set([
	...CANVAS_INPUT,
	'pointerup',
	'pointercancel',
	'pointerlockchange',
	'pointerlockerror',
	'keydown',
	'keyup',
	'blur',
	'focus',
	'gamepadconnected',
	'gamepaddisconnected',
	'mousedown',
	'mousemove',
	'mouseup',
	'touchstart',
	'touchmove',
	'touchend',
]);
/** How many listeners of a target and type the page added, such as `document:visibilitychange`. */
const added = (calls: CanvasCalls, listener: string) =>
	calls.all.filter((each) => each === listener).length;
/** The part of each development note that names what the sketch relies on. */
const NOTE_KINDS = ['ctx.input was read', 'pointer event handler', '@null3d/controls'];

for (const mode of ENGINE_MODES)
	test(`the input option off adds no input listener, and the sketch hears nothing, ${mode.name}`, async ({
		page,
	}) => {
		await page.addInitScript(standInGamepad);
		await page.addInitScript(watchCanvasCalls);
		// The same page with the option on adds the listeners and captures the pointer, so the
		// records below can see them. Both opens name a preset, so neither calibrates: a calibration
		// adds visibility listeners of its own, and only a first run calibrates.
		const live = await open(page, mode, 'preset=medium');
		await page.mouse.move(40, 30);
		await page.mouse.down();
		await page.mouse.up();
		await expect.poll(live).toMatchObject({ pressed: { Mouse0: 1 } });
		const on = await canvasCalls(page);
		expect(on.listeners).toEqual(expect.arrayContaining(CANVAS_INPUT));
		expect(on.captures).toBe(1);
		expect(await menuAllowed(page)).toBe(false);

		// The sketch relies on input as well: it reads ctx.input, gives a box a pointer event handler
		// and makes orbit controls in its first frame. A development build says so in the console, once
		// for each.
		const notes: string[] = [];
		page.on('console', (message) => {
			if (message.text().startsWith('null3D: ')) notes.push(message.text());
		});
		const state = await open(page, mode, 'noInput&relies&preset=medium');
		await expect.poll(async () => (await state()).frames).toBeGreaterThan(0);
		await page.keyboard.press('KeyW');
		await page.keyboard.press('Space');
		await page.mouse.move(40, 30);
		await page.mouse.move(100, 50, { steps: 4 });
		await page.mouse.down({ button: 'left' });
		await page.mouse.move(130, 70, { steps: 3 });
		await page.mouse.up({ button: 'left' });
		await page.mouse.down({ button: 'right' });
		await page.mouse.up({ button: 'right' });
		await page.mouse.wheel(0, 120);
		await page.evaluate(() => {
			const stand = (globalThis as unknown as { standInPad: StandInPad }).standInPad;
			stand.pad.buttons[0] = { pressed: true, value: 1 };
			stand.connect();
		});
		// Frames that run after every event above see none of it.
		const before = (await state()).frames;
		await expect.poll(async () => (await state()).frames).toBeGreaterThan(before + 2);
		const quiet = await state();
		expect(quiet.pressed).toMatchObject({
			KeyW: 0,
			Space: 0,
			jump: 0,
			Mouse0: 0,
			Mouse2: 0,
			GamepadA: 0,
		});
		expect(quiet.down).toMatchObject({ KeyW: false, Mouse0: false, GamepadA: false });
		expect(quiet.pointer).toMatchObject({
			x: 0,
			y: 0,
			ndcX: -1,
			ndcY: 1,
			buttons: 0,
			isTouch: false,
		});
		expect(quiet.moved).toEqual({
			dx: 0,
			dy: 0,
			dragDx: 0,
			dragDy: 0,
			wheel: 0,
			pinch: 0,
			touchDx: 0,
		});
		expect(quiet.touches).toEqual([]);
		const off = await canvasCalls(page);
		expect(off.listeners.filter((type) => CANVAS_INPUT.includes(type))).toEqual([]);
		// No listener of the engine's takes input, on any target. The canvas watch keeps its
		// visibilitychange, which takes none, and the input's own is gone.
		expect(off.all.filter((listener) => INPUT_TYPES.has(listener.split(':')[1] ?? ''))).toEqual([]);
		expect(added(off, 'document:visibilitychange')).toBe(
			added(on, 'document:visibilitychange') - 1,
		);
		expect(added(off, 'document:visibilitychange')).toBeGreaterThan(0);
		console.log(`${mode.name}: listeners with input off: ${[...new Set(off.all)].join(', ')}`);
		expect(off.captures).toBe(0);
		expect(await menuAllowed(page)).toBe(true);
		expect(await padReads(page)).toBe(0);
		// The sketch loads the controls in its first frame, after its setup, and that late load is named
		// too.
		await expect
			.poll(() => notes.map((note) => NOTE_KINDS.findIndex((kind) => note.includes(kind))).sort())
			.toEqual([0, 1, 2]);
		for (const note of notes) expect(note).toContain('input: false');
	});
