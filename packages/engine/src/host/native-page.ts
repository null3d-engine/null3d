// Wires the native page's sketch message tap and the UI bridge around the engine entry. The native
// sketch build exports the wrapped createEngine, so the tap is registered before sketch setup can
// post early messages and native UI messages wait in the bridge until the sketch is ready.

import type { Engine, EngineOptions } from '../page/engine';
import { observeSketchMessages } from '../page/sketch-messages';
import { log } from './services/log';
import { NativeMessageBridge } from './services/messages.native';
import { createNativeUiService } from './services/ui.native';
import { createNativeViewService } from './services/view.native';
import type { HostCanvasLike, HostViewInfo } from './types';

/** Wraps a page engine entry with the native UI message bridge for one native page. */
export function createNativePageEngine(
	createEngine: (options: EngineOptions) => Promise<Engine>,
): (options: EngineOptions) => Promise<Engine> {
	const ui = createNativeUiService();
	const view = createNativeViewService();
	const messages = new NativeMessageBridge(ui, (message) => log('warn', message));
	let activeToken = -1;
	let stopView: (() => void) | undefined;

	const applyView = (info: HostViewInfo): void => {
		const token = info.viewToken;
		if (token === activeToken) return;
		activeToken = token;
		if (token === 0) messages.detach();
		else messages.attach(token);
	};

	// Attach the current view before any native message observer can flush pre-start messages.
	applyView(view.info());

	return async function createEngineOnNativePage(options: EngineOptions): Promise<Engine> {
		messages.observe(observeSketchMessages);
		applyView(view.info());
		const pending = createEngine(options);
		if (options.canvas !== undefined) {
			stopView?.();
			try {
				stopView = view.observe(options.canvas as unknown as HostCanvasLike, applyView);
			} catch (error) {
				log('warn', `null3D could not observe the native scene view: ${String(error)}`);
			}
		}
		try {
			const engine = await pending;
			if (typeof engine.onStop === 'function') {
				engine.onStop(() => {
					messages.stop();
					stopView?.();
					stopView = undefined;
					activeToken = -1;
				});
			}
			messages.attachEngine(engine);
			return engine;
		} catch (error) {
			messages.stop();
			stopView?.();
			stopView = undefined;
			activeToken = -1;
			throw error;
		}
	};
}
