import { afterEach, describe, expect, test } from 'bun:test';
import {
	type ControlViews,
	controlLabels,
	controlViews,
	createControlBuffer,
	Slot,
} from '../../shared/control.ts';
import { parseLabelSnapshot } from '../../shared/label-snapshot.ts';
import {
	GENERATION_SHIFT,
	LABEL_SHOWN,
	LABEL_STATE,
	LABEL_WORDS,
	LABEL_X,
	LABEL_Y,
	parityTable,
	presentLabels,
	setParityCount,
} from '../../shared/labels.ts';
import { adoptNativeSceneCanvas, NativeCanvas } from '../canvas.ts';
import type { HostLabelBindingChange, NativeHostHooks, NativeViewInfo } from '../types.ts';
import { labelHostFactory } from './label-host.native.ts';

const GLOBALS = globalThis as unknown as Record<string, unknown>;
const PREVIOUS_HOST = GLOBALS.__null3dHost;

afterEach(() => {
	if (PREVIOUS_HOST === undefined) Reflect.deleteProperty(GLOBALS, '__null3dHost');
	else GLOBALS.__null3dHost = PREVIOUS_HOST;
});

function viewInfo(token: number): NativeViewInfo {
	return {
		serial: 1,
		viewToken: token,
		width: 800,
		height: 600,
		pixelRatio: 1,
		insets: { top: 0, right: 0, bottom: 0, left: 0 },
		orientation: 'landscape',
		visible: true,
		focused: true,
	};
}

describe('native label host', () => {
	test('drives the presenter from bind commands and sends full state snapshots', () => {
		const frames: ArrayBuffer[] = [];
		const cleared: number[] = [];
		const bindHandlers = new Set<(change: HostLabelBindingChange) => void>();
		const current = viewInfo(17);
		const hooks = {
			log() {},
			view: {
				info: () => current,
				viewToken: () => current.viewToken,
				observe() {
					return () => {};
				},
			},
			ui: {
				sendMessage() {},
				onMessage() {
					return () => {};
				},
				observeLabelBindings(handler: (change: HostLabelBindingChange) => void) {
					bindHandlers.add(handler);
					return () => bindHandlers.delete(handler);
				},
				sendLabelFrame(snapshot: ArrayBuffer) {
					frames.push(snapshot.slice(0));
				},
				clearLabels(token: number) {
					cleared.push(token);
				},
				stats() {
					return {};
				},
			},
		} as unknown as NativeHostHooks;
		GLOBALS.__null3dHost = hooks;
		const canvas = new NativeCanvas(() => hooks);
		adoptNativeSceneCanvas(canvas, 1);
		const buffer = createControlBuffer(false, 8, 8);
		const views = controlViews(buffer) as ControlViews;
		const region = controlLabels(buffer);
		if (region === undefined) throw new Error('no label region');
		const host = labelHostFactory?.(views, canvas, true);
		if (host === undefined) throw new Error('no native label host');
		host.setSlot('score', 0, 0, 1);
		for (const handler of bindHandlers)
			handler({
				viewToken: 17,
				handle: 7,
				bindingEpoch: 1,
				op: 'bind',
				id: 'score',
			});
		const at = parityTable(region, 1) + 0 * LABEL_WORDS;
		region.floats[at + LABEL_X] = 0.5;
		region.floats[at + LABEL_Y] = -0.5;
		region.ints[at + LABEL_STATE] = LABEL_SHOWN | ((1 << GENERATION_SHIFT) >>> 0);
		setParityCount(region, 1, 1);
		region.parityCameras[1]!.fill(0);
		presentLabels(region, 1);
		host.update();
		expect(frames).toHaveLength(1);
		const snapshot = parseLabelSnapshot(frames[0] as ArrayBuffer);
		expect(snapshot.header).toEqual({
			viewToken: 17,
			bindingEpoch: 1,
			presentedFrame: 1,
			recordCount: 1,
		});
		expect(snapshot.records).toEqual([{ handle: 7, kind: 1, shown: true, x: 600, y: 450 }]);
		expect(views.slotFloats[Slot.CanvasCssWidth]).toBeDefined();
		host.dispose();
		expect(cleared).toEqual([17]);
	});
});
