// The scene canvas selection service, native side. The native bootstrap marks the single scene
// canvas with the host-assigned token before the engine asks for its WebGPU context.

import { adoptNativeSceneCanvas } from '../canvas.ts';
import { nativeHostHooks } from '../native-hooks.ts';
import type { HostCanvasLike } from '../types.ts';

/** Marks the canvas as the current script context's scene canvas. */
export function adoptSceneCanvas(canvas: HostCanvasLike): void {
	const token = nativeHostHooks()?.sceneCanvasToken?.();
	if (typeof token === 'number' && Number.isInteger(token) && token > 0) {
		adoptNativeSceneCanvas(canvas, token);
	}
}
