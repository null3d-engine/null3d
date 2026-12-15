// The native label host factory. It connects the shared label presenter and view session to the
// native page UI bridge and runs the presenter after presented frames or on its own frame callback
// when a worker draws.

import { NativeLabelPresenter } from '../../page/label-presenter';
import { LabelSlots } from '../../page/labels';
import { NativeViewSession } from '../../page/native-session';
import { type ControlViews, controlLabels } from '../../shared/control';
import { nativePageHost } from '../native-page';
import type { HostCanvasLike } from '../types';
import { NativeMessageBridge } from './messages.native';
import { createNativeUiService } from './ui.native';
import { createNativeViewService } from './view.native';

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
