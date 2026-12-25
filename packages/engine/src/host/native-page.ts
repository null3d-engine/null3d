// Wires the native page's sketch message tap and the UI bridge around the engine entry. The native
// sketch build exports the wrapped createEngine, so the tap is registered before sketch setup can
// post early messages and native UI messages wait in the bridge until the sketch is ready.

import type { EngineError } from '../errors/engine-error';
import type { Engine, EngineOptions } from '../page/engine';
import { observeSketchMessages } from '../page/sketch-messages';
import { errorText } from './error-text';
import { NATIVE_ASSET_BASE, nativeHostHooks } from './native-hooks';
import { log, logError } from './services/log';
import { NativeMessageBridge } from './services/messages.native';
import { queueMicrotask } from './services/timers';
import { createNativeUiService } from './services/ui.native';
import { createNativeViewService } from './services/view.native';
import type { HostCanvasLike, HostViewInfo } from './types';

/** The page services shared with the native label host for the running native page. */
export interface NativePageHost {
	readonly ui: ReturnType<typeof createNativeUiService>;
	readonly view: ReturnType<typeof createNativeViewService>;
	readonly messages: NativeMessageBridge;
}

let activePageHost: NativePageHost | undefined;
let pageEngineReady = false;

/** The services of the native page wrapper, when the native build installed one. */
export function nativePageHost(): NativePageHost | undefined {
	return activePageHost;
}

interface NativeStartGlobals {
	__null3dNativeStart?: (
		token: number,
		entry: string,
		preset: string,
		input: boolean,
	) => Promise<void>;
	Null3dSketch?: {
		createEngine?: (options: EngineOptions) => Promise<Engine>;
	};
}

// The host calls this function on its main loop after the built entry defines Null3dSketch. It
// creates the engine on a scene canvas, waits for the first presented frame and reports the result.
function installNativeStart(): void {
	const globals = globalThis as unknown as NativeStartGlobals;
	globals.__null3dNativeStart = async (token, entry, preset, input) => {
		const hooks = nativeHostHooks();
		try {
			const sketch = globals.Null3dSketch;
			if (sketch === undefined || typeof sketch.createEngine !== 'function')
				throw new Error('the native sketch entry did not define createEngine');
			const base = NATIVE_ASSET_BASE.endsWith('/') ? NATIVE_ASSET_BASE : `${NATIVE_ASSET_BASE}/`;
			const sketchUrl = new URL(String(entry || 'sketch.js'), base).href;
			const options = {
				canvas: document.createElement('canvas'),
				sketch: sketchUrl,
				input: input === true,
			} as EngineOptions;
			if (typeof preset === 'string' && preset !== '')
				options.preset = preset as EngineOptions['preset'];
			pageEngineReady = false;
			const engine = await sketch.createEngine(options);
			await engine.firstFrame;
			pageEngineReady = true;
			hooks?.reportStart?.(token, true, null);
		} catch (caught) {
			const message = caught instanceof Error ? errorText(caught) : String(caught);
			hooks?.reportStart?.(token, false, message);
		}
	};
}

installNativeStart();

/**
 * Whether the engine stopped because the scene was too heavy for the GPU, as it measured. A failure
 * that names no cause says nothing about the scene.
 */
function tooHeavy(failure: EngineError): boolean {
	return (failure as { gpu?: { cause?: string } }).gpu?.cause === 'too-heavy';
}

/** Wraps a page engine entry with the native UI message bridge for one native page. */
export function createNativePageEngine(
	createEngine: (options: EngineOptions) => Promise<Engine>,
): (options: EngineOptions) => Promise<Engine> {
	const ui = createNativeUiService();
	const view = createNativeViewService();
	const messages = new NativeMessageBridge(ui, (message) => log('warn', message));
	activePageHost = { ui, view, messages };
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
			// A failure that ends the frames reaches its handlers right before the stop handlers, in the
			// same call. Any other failure is forgotten after that call, so a later stop reports none.
			let failure: EngineError | undefined;
			if (typeof engine.onFailure === 'function') {
				engine.onFailure((error) => {
					logError(error);
					failure = error;
					queueMicrotask(() => {
						failure = undefined;
					});
				});
			}
			if (typeof engine.onStop === 'function') {
				engine.onStop(() => {
					messages.stop();
					stopView?.();
					stopView = undefined;
					activeToken = -1;
					if (pageEngineReady) {
						pageEngineReady = false;
						nativeHostHooks()?.reportSketchStopped?.(
							failure ? errorText(failure) : null,
							failure !== undefined && tooHeavy(failure),
						);
					}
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
