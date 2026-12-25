import { afterEach, describe, expect, test } from 'bun:test';
import { adoptNativeSceneCanvas, NativeCanvas } from '../host/canvas.ts';
import { createNativeInputService } from '../host/services/input.native.ts';
import { createNativeLifecycleService } from '../host/services/lifecycle.native.ts';
import { NativeMessageBridge } from '../host/services/messages.native.ts';
import { createNativeUiService } from '../host/services/ui.native.ts';
import { createNativeViewService } from '../host/services/view.native.ts';
import type {
	HostGamepad,
	HostInputEvent,
	HostLabelBindingChange,
	HostLifecycleEvent,
	NativeHostHooks,
	NativeViewInfo,
} from '../host/types.ts';
import {
	controlLabels,
	controlViews,
	createControlBuffer,
	EVENT_KEY_DOWN,
	EVENT_KEY_UP,
	EVENT_POINTER_DOWN,
	EVENT_POINTER_UP,
	FIELD_TYPE,
	INPUT_EVENT_INTS,
	INPUT_RING_EVENTS,
	Slot,
} from '../shared/control.ts';
import { parseLabelSnapshot } from '../shared/label-snapshot.ts';
import {
	GENERATION_SHIFT,
	LABEL_SHOWN,
	LABEL_STATE,
	LABEL_WORDS,
	LABEL_X,
	LABEL_Y,
	type LabelRegion,
	parityTable,
	presentLabels,
	setParityCount,
} from '../shared/labels.ts';
import { captureInput } from './input.ts';
import { NativeLabelPresenter } from './label-presenter.ts';
import { LabelSlots } from './labels.ts';
import { NativeViewSession } from './native-session.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;
const PADS: HostGamepad[] = [0, 1, 2, 3].map((slot) => ({
	slot,
	connected: false,
	buttons: new Array<number>(17).fill(0),
	axes: new Array<number>(4).fill(0),
}));

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

function viewInfo(token: number, serial: number, width = 800, height = 600): NativeViewInfo {
	return {
		serial,
		viewToken: token,
		width,
		height,
		pixelRatio: 2,
		insets: { top: 0, right: 0, bottom: 0, left: 0 },
		orientation: width >= height ? 'landscape' : 'portrait',
		visible: token !== 0,
		focused: token !== 0,
	};
}

function inputEvent(overrides: Partial<HostInputEvent> = {}): HostInputEvent {
	return {
		kind: 'pointerdown',
		pointerId: 4,
		pointerType: 'touch',
		primary: true,
		x: 12,
		y: 20,
		movementX: 0,
		movementY: 0,
		button: 0,
		buttons: 1,
		modifiers: 0,
		wheelDeltaX: 0,
		wheelDeltaY: 0,
		key: '',
		repeat: false,
		locked: false,
		...overrides,
	};
}

function makePlatform(initial: NativeViewInfo) {
	const state = {
		view: initial,
		hidden: false,
		viewHandlers: new Set<(info: NativeViewInfo) => void>(),
		labelHandlers: new Set<(change: HostLabelBindingChange) => void>(),
		messageHandlers: new Set<(name: string, json: string) => void>(),
		lifecycleHandlers: new Set<(event: HostLifecycleEvent) => void>(),
		sceneHandlers: new Set<(event: HostInputEvent) => void>(),
		lockHandlers: new Set<(locked: boolean) => void>(),
		gamepadHandlers: new Set<() => void>(),
		sent: [] as [string, string][],
		frames: [] as ArrayBuffer[],
		cleared: [] as number[],
	};
	const hooks = {
		view: {
			info: () => state.view,
			viewToken: () => state.view.viewToken,
			observe(_token: number, handler: (info: NativeViewInfo) => void) {
				state.viewHandlers.add(handler);
				handler(state.view);
				return () => {
					state.viewHandlers.delete(handler);
				};
			},
		},
		ui: {
			sendMessage(name: string, json: string) {
				state.sent.push([name, json]);
			},
			onMessage(handler: (name: string, json: string) => void) {
				state.messageHandlers.add(handler);
				return () => {
					state.messageHandlers.delete(handler);
				};
			},
			observeLabelBindings(handler: (change: HostLabelBindingChange) => void) {
				state.labelHandlers.add(handler);
				return () => {
					state.labelHandlers.delete(handler);
				};
			},
			sendLabelFrame(snapshot: ArrayBuffer) {
				state.frames.push(snapshot.slice(0));
			},
			clearLabels(token: number) {
				state.cleared.push(token);
			},
		},
		lifecycle: {
			hidden: () => state.hidden,
			observe(handler: (event: HostLifecycleEvent) => void) {
				state.lifecycleHandlers.add(handler);
				return () => {
					state.lifecycleHandlers.delete(handler);
				};
			},
		},
		input: {
			observeScene(_token: number, handler: (event: HostInputEvent) => void) {
				state.sceneHandlers.add(handler);
				return () => {
					state.sceneHandlers.delete(handler);
				};
			},
			requestPointerLock() {},
			exitPointerLock() {},
			pointerLocked: () => false,
			observePointerLock(_token: number, handler: (locked: boolean) => void) {
				state.lockHandlers.add(handler);
				handler(false);
				return () => {
					state.lockHandlers.delete(handler);
				};
			},
			gamepads: () => PADS,
			observeGamepads(_token: number, handler: () => void) {
				state.gamepadHandlers.add(handler);
				return () => {
					state.gamepadHandlers.delete(handler);
				};
			},
		},
	} as unknown as NativeHostHooks;
	GLOBALS.__null3dHost = hooks;
	return {
		state,
		hooks,
		emitView(info: NativeViewInfo) {
			state.view = info;
			for (const handler of [...state.viewHandlers]) handler(info);
		},
		emitBinding(change: HostLabelBindingChange) {
			for (const handler of [...state.labelHandlers]) handler(change);
		},
		emitHostMessage(name: string, json: string) {
			for (const handler of [...state.messageHandlers]) handler(name, json);
		},
		emitInput(event: HostInputEvent) {
			for (const handler of [...state.sceneHandlers]) handler(event);
		},
		emitLifecycle(event: HostLifecycleEvent) {
			if (event === 'hidden') state.hidden = true;
			else if (event === 'shown') state.hidden = false;
			for (const handler of [...state.lifecycleHandlers]) handler(event);
		},
	};
}

function showScreen(
	region: LabelRegion,
	frame: number,
	slot: number,
	generation: number,
	x: number,
	y: number,
): void {
	const parity = frame & 1;
	const at = parityTable(region, parity) + slot * LABEL_WORDS;
	region.floats[at + LABEL_X] = x;
	region.floats[at + LABEL_Y] = y;
	region.ints[at + LABEL_STATE] = LABEL_SHOWN | ((generation << GENERATION_SHIFT) >>> 0);
	setParityCount(region, parity, 1);
	presentLabels(region, frame);
}

describe('NativeViewSession', () => {
	test('detach and rotation clear bindings and messages, and the release callback runs before hidden', () => {
		const platform = makePlatform(viewInfo(11, 1));
		const canvas = new NativeCanvas(() => platform.hooks);
		adoptNativeSceneCanvas(canvas, 9_100_001);
		const view = createNativeViewService();
		const ui = createNativeUiService();
		const lifecycle = createNativeLifecycleService();
		const input = createNativeInputService();
		const control = createControlBuffer(false, 4, 4);
		const views = controlViews(control);
		const region = controlLabels(control) as LabelRegion;
		const slots = new LabelSlots();
		const presenter = new NativeLabelPresenter({
			slots,
			labelRegion: () => region,
			sendLabelFrame: (snapshot) => ui.sendLabelFrame(snapshot),
			clearLabels: (token) => ui.clearLabels(token),
			recordBindingStale: () => ui.recordLabelBindingsStale(),
		});
		const messages = new NativeMessageBridge(ui);
		const events: string[] = [];
		let ringAtHidden: number[] = [];
		const session = new NativeViewSession({
			canvas,
			view,
			ui,
			labels: presenter,
			messages,
			lifecycle,
			releaseInput: () => events.push('release-input'),
			onView: (info) => events.push(`view:${info.viewToken}`),
			onVisibility: (hidden) => {
				events.push(`visibility:${hidden}`);
				if (hidden) ringAtHidden = readRingTypes(views);
			},
		});
		const capture = captureInput(canvas, control, {
			input,
			visibility: (listener) => lifecycle.onVisibility(listener),
		});
		capture.listen(true);
		try {
			expect(session.viewToken).toBe(11);
			expect(presenter.token).toBe(11);
			expect(events).toEqual(['view:11']);
			slots.set('a', 0, 0, 1);
			platform.emitBinding({
				viewToken: 11,
				handle: 1,
				bindingEpoch: 1,
				op: 'bind',
				id: 'a',
			});
			expect(presenter.bindingCount).toBe(1);
			showScreen(region, 1, 0, 1, 0, 0);
			expect(presenter.update()).toBe(true);
			expect(parseLabelSnapshot(platform.state.frames[0] as ArrayBuffer).records).toEqual([
				{ handle: 1, kind: 1, shown: true, x: 400, y: 300 },
			]);
			// A native message waits for a sketch that is not ready yet.
			platform.emitHostMessage('queued', '1');
			expect(messages.stats().queued).toBe(1);

			platform.emitInput(inputEvent());
			platform.emitInput(inputEvent({ kind: 'keydown', pointerId: 0, key: 'KeyA', buttons: 0 }));
			// Detach batch: input releases, label detach, hidden, then view token 0.
			platform.emitInput(inputEvent({ kind: 'pointerup', pointerId: 4, buttons: 0, x: 16, y: 24 }));
			platform.emitInput(inputEvent({ kind: 'keyup', pointerId: 0, key: 'KeyA', buttons: 0 }));
			platform.emitBinding({
				viewToken: 11,
				handle: 0,
				bindingEpoch: 2,
				op: 'detach',
				id: '',
			});
			expect(presenter.bindingCount).toBe(0);
			platform.emitLifecycle('hidden');
			expect(ringAtHidden).toEqual([
				EVENT_POINTER_DOWN,
				EVENT_KEY_DOWN,
				EVENT_POINTER_UP,
				EVENT_KEY_UP,
			]);
			expect(events.slice(-2)).toEqual(['release-input', 'visibility:true']);
			platform.emitView(viewInfo(0, 3));
			expect(events.slice(-3)).toEqual(['release-input', 'visibility:true', 'view:0']);
			expect(session.viewToken).toBe(0);
			expect(presenter.token).toBe(0);
			expect(messages.token).toBe(0);
			expect(messages.stats().messageDroppedPreStart).toBe(1);
			expect(ui.stats().messageDroppedPreStart).toBe(1);
			expect(messages.stats().queued).toBe(0);

			// Rotation attaches a new view token; bind commands before it are stale.
			platform.emitBinding({
				viewToken: 11,
				handle: 2,
				bindingEpoch: 3,
				op: 'bind',
				id: 'a',
			});
			expect(presenter.stats().labelBindingsStale).toBe(1);
			expect(ui.stats().labelBindingsStale).toBe(1);
			platform.emitView(viewInfo(12, 4, 1024, 768));
			platform.emitLifecycle('shown');
			expect(session.viewToken).toBe(12);
			expect(presenter.token).toBe(12);
			expect(messages.token).toBe(12);
			expect(events.at(-1)).toBe('visibility:false');
			slots.set('b', 0, 0, 3);
			platform.emitBinding({
				viewToken: 12,
				handle: 7,
				bindingEpoch: 4,
				op: 'bind',
				id: 'b',
			});
			expect(presenter.bindingCount).toBe(1);
			// Before the sketch is ready again, the new view queues its own message.
			platform.emitHostMessage('fresh', '2');
			expect(messages.stats()).toEqual({
				messageErrors: 0,
				messageDroppedPreStart: 1,
				queued: 1,
			});
			const delivered: [string, unknown][] = [];
			messages.attachEngine(
				{
					postToSketch(name, data) {
						delivered.push([name, data]);
					},
				},
				() => () => {},
			);
			expect(delivered).toEqual([['fresh', 2]]);
			showScreen(region, 2, 0, 3, 0.5, 0);
			expect(presenter.update()).toBe(true);
			const snapshot = parseLabelSnapshot(platform.state.frames.at(-1) as ArrayBuffer);
			expect(snapshot.header).toEqual({
				viewToken: 12,
				bindingEpoch: 4,
				presentedFrame: 2,
				recordCount: 1,
			});
			expect(snapshot.records).toEqual([{ handle: 7, kind: 1, shown: true, x: 768, y: 384 }]);
			// Input continues on the new view and its holds release normally.
			platform.emitInput(inputEvent({ pointerId: 5 }));
			platform.emitInput(inputEvent({ kind: 'pointerup', pointerId: 5, buttons: 0 }));
			expect(readRingTypes(views)).toEqual([
				EVENT_POINTER_DOWN,
				EVENT_KEY_DOWN,
				EVENT_POINTER_UP,
				EVENT_KEY_UP,
				EVENT_POINTER_DOWN,
				EVENT_POINTER_UP,
			]);
		} finally {
			capture.listen(false);
			session.dispose();
			messages.dispose();
		}
	});

	test('tracks metrics changes for the same view and releases on dispose', () => {
		const platform = makePlatform(viewInfo(0, 1));
		const canvas = new NativeCanvas(() => platform.hooks);
		adoptNativeSceneCanvas(canvas, 9_100_002);
		const view = createNativeViewService();
		const ui = createNativeUiService();
		const lifecycle = createNativeLifecycleService();
		const control = createControlBuffer(false, 4, 4);
		const region = controlLabels(control) as LabelRegion;
		const cleared: number[] = [];
		const presenter = new NativeLabelPresenter({
			slots: new LabelSlots(),
			labelRegion: () => region,
			sendLabelFrame: () => {},
			clearLabels: (token) => {
				cleared.push(token);
				ui.clearLabels(token);
			},
		});
		const messages = new NativeMessageBridge(ui);
		const seen: number[] = [];
		const session = new NativeViewSession({
			canvas,
			view,
			ui,
			labels: presenter,
			messages,
			lifecycle,
			onView: (info) => seen.push(info.width),
		});
		expect(session.viewToken).toBe(0);
		expect(platform.state.viewHandlers.size).toBe(1);
		expect(platform.state.labelHandlers.size).toBe(1);
		expect(platform.state.lifecycleHandlers.size).toBe(1);
		platform.emitView(viewInfo(20, 2, 800, 600));
		expect(session.viewToken).toBe(20);
		expect(presenter.token).toBe(20);
		platform.emitView(viewInfo(20, 3, 640, 360));
		expect(seen).toEqual([800, 800, 640]);
		expect(session.viewInfo?.width).toBe(640);
		expect(session.hidden).toBe(false);
		let observerReleased = false;
		messages.attachEngine({ postToSketch() {} }, () => () => {
			observerReleased = true;
		});
		session.dispose();
		expect(platform.state.viewHandlers.size).toBe(0);
		expect(platform.state.labelHandlers.size).toBe(0);
		expect(platform.state.lifecycleHandlers.size).toBe(0);
		expect(cleared).toEqual([20]);
		expect(observerReleased).toBe(true);
		expect(messages.ready).toBe(false);
		messages.dispose();
	});
});

function readRingTypes(views: ReturnType<typeof controlViews>): number[] {
	const end = Atomics.load(views.slots, Slot.InputWrite);
	const types: number[] = [];
	for (let at = 0; at < end; at++) {
		const base = (at % INPUT_RING_EVENTS) * INPUT_EVENT_INTS;
		types.push(views.inputInts[base + FIELD_TYPE] as number);
	}
	return types;
}
