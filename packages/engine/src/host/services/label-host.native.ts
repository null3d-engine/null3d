// The native label host factory. It connects the shared label presenter and view session to the
// native page UI bridge and runs the presenter after presented frames or on its own frame callback
// when a worker draws.

import { NativeLabelPresenter } from '../../page/label-presenter';
import { LabelSlots } from '../../page/labels';
import { NativeViewSession } from '../../page/native-session';
import { type ControlViews, controlLabels, createControlBuffer } from '../../shared/control';
import { validateLabelSnapshot } from '../../shared/label-snapshot';
import {
	CAMERA_CENTER_X,
	CAMERA_CENTER_Y,
	CAMERA_HALF_HEIGHT,
	CAMERA_ORTHO,
	CAMERA_SHIFT_X,
	CAMERA_SHIFT_Y,
	GENERATION_SHIFT,
	LABEL_DEPTH,
	LABEL_SHOWN,
	LABEL_STATE,
	LABEL_WORDS,
	LABEL_X,
	LABEL_Y,
	LABEL3D_MATRIX,
	LABEL3D_STATE,
	LABEL3D_WORDS,
	parityTable,
	parityTable3d,
	presentLabels,
	setParityCount,
	setParityCount3d,
} from '../../shared/labels';
import { nativePageHost } from '../native-page';
import type { HostCanvasLike } from '../types';
import { NativeMessageBridge } from './messages.native';
import { createNativeUiService } from './ui.native';
import { createNativeViewService } from './view.native';

declare const __NULL3D_LABEL_PROBE__: boolean | undefined;
const LABEL_PROBE: boolean =
	typeof __NULL3D_LABEL_PROBE__ === 'undefined' ? false : __NULL3D_LABEL_PROBE__;

/** Drives the native label presenter for one running engine. */
export interface NativeLabelHost {
	setSlot(id: string, table: number, slot: number, generation: number): void;
	update(): void;
	dispose(): void;
}

/** Makes a native label host for the engine's control tables and scene canvas. */
export type NativeLabelHostFactory = (
	control: ControlViews,
	canvas: HostCanvasLike | undefined,
	drawsHere: boolean,
) => NativeLabelHost;

function createHost(
	control: ControlViews,
	canvas: HostCanvasLike | undefined,
	drawsHere: boolean,
): NativeLabelHost {
	const page = nativePageHost();
	const ui = page?.ui ?? createNativeUiService();
	const view = page?.view ?? createNativeViewService();
	const messages = page?.messages ?? new NativeMessageBridge(ui);
	const slots = new LabelSlots();
	const region = controlLabels(control.slots.buffer);
	const presenter = new NativeLabelPresenter({
		slots,
		labelRegion: () => region,
		sendLabelFrame: (snapshot) => ui.sendLabelFrame(snapshot),
		clearLabels: (viewToken) => ui.clearLabels(viewToken),
		recordBindingStale: () => ui.recordLabelBindingsStale(),
	});
	let frame = 0;
	let disposed = false;
	const scheduleFrame = (): void => {
		if (drawsHere || disposed || frame !== 0 || presenter.bindingCount === 0) return;
		frame = requestAnimationFrame(tick);
	};
	const tick = (): void => {
		frame = 0;
		if (disposed) return;
		presenter.update();
		scheduleFrame();
	};
	const session =
		canvas === undefined
			? undefined
			: new NativeViewSession({
					canvas,
					view,
					ui,
					labels: presenter,
					messages,
					onBindingApplied: scheduleFrame,
				});
	return {
		setSlot(id, table, slot, generation) {
			slots.set(id, table, slot, generation);
		},
		update() {
			presenter.update();
			scheduleFrame();
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			if (frame !== 0) cancelAnimationFrame(frame);
			frame = 0;
			session?.dispose();
		},
	};
}

/** The native label host factory, present on native builds. */
export const labelHostFactory: NativeLabelHostFactory | undefined = createHost;

/** Test seam for the device label probe; a script sets the global before the bundle loads. */
interface LabelProbeKit {
	NativeLabelPresenter: typeof NativeLabelPresenter;
	validateLabelSnapshot: typeof validateLabelSnapshot;
	LabelSlots: typeof LabelSlots;
	createControlBuffer: typeof createControlBuffer;
	controlLabels: typeof controlLabels;
	parityTable: typeof parityTable;
	parityTable3d: typeof parityTable3d;
	presentLabels: typeof presentLabels;
	setParityCount: typeof setParityCount;
	setParityCount3d: typeof setParityCount3d;
	labels: {
		CAMERA_CENTER_X: number;
		CAMERA_CENTER_Y: number;
		CAMERA_HALF_HEIGHT: number;
		CAMERA_ORTHO: number;
		CAMERA_SHIFT_X: number;
		CAMERA_SHIFT_Y: number;
		GENERATION_SHIFT: number;
		LABEL_DEPTH: number;
		LABEL_SHOWN: number;
		LABEL_STATE: number;
		LABEL_WORDS: number;
		LABEL_X: number;
		LABEL_Y: number;
		LABEL3D_MATRIX: number;
		LABEL3D_STATE: number;
		LABEL3D_WORDS: number;
	};
}

if (LABEL_PROBE) {
	const probeInstall = (
		globalThis as {
			__null3dLabelHostProbe?: (kit: LabelProbeKit) => void;
		}
	).__null3dLabelHostProbe;
	if (typeof probeInstall === 'function')
		probeInstall({
			NativeLabelPresenter,
			validateLabelSnapshot,
			LabelSlots,
			createControlBuffer,
			controlLabels,
			parityTable,
			parityTable3d,
			presentLabels,
			setParityCount,
			setParityCount3d,
			labels: {
				CAMERA_CENTER_X,
				CAMERA_CENTER_Y,
				CAMERA_HALF_HEIGHT,
				CAMERA_ORTHO,
				CAMERA_SHIFT_X,
				CAMERA_SHIFT_Y,
				GENERATION_SHIFT,
				LABEL_DEPTH,
				LABEL_SHOWN,
				LABEL_STATE,
				LABEL_WORDS,
				LABEL_X,
				LABEL_Y,
				LABEL3D_MATRIX,
				LABEL3D_STATE,
				LABEL3D_WORDS,
			},
		});
}
