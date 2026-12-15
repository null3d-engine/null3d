// The input host service, native side. Events and readings come from the native input hook group;
// without it the neutral defaults apply (no events, no pads, pointer lock refused).

import { nativeHostHooks } from '../native-hooks.ts';
import type {
	HostCanvasLike,
	HostGamepad,
	HostInput,
	HostInputEvent,
	HostPointerLockOptions,
} from '../types.ts';

function canvasToken(canvas: HostCanvasLike): number {
	return typeof canvas.hostToken === 'number' && canvas.hostToken > 0 ? canvas.hostToken : 1;
}

function sanitizeGamepad(raw: HostGamepad, index: number): HostGamepad {
	const buttons: number[] = [];
	for (let i = 0; i < 17; i++) {
		const value = raw?.buttons?.[i];
		buttons.push(typeof value === 'number' && Number.isFinite(value) ? value : 0);
	}
	const axes: number[] = [];
	for (let i = 0; i < 4; i++) {
		const value = raw?.axes?.[i];
		axes.push(typeof value === 'number' && Number.isFinite(value) ? value : 0);
	}
	const slot =
		typeof raw?.slot === 'number' && Number.isInteger(raw.slot) && raw.slot >= 0 && raw.slot < 4
			? raw.slot
			: index;
	return { slot, connected: raw?.connected === true, buttons, axes };
}

/** Makes the native input service over the native input hooks. */
export function createNativeInputService(): HostInput {
	return {
		observeScene(canvas: HostCanvasLike, listener: (event: HostInputEvent) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('an input listener must be a function.');
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined) return () => {};
			const unsubscribe = hooks.observeScene(canvasToken(canvas), listener);
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
		requestPointerLock(canvas: HostCanvasLike, options?: HostPointerLockOptions): Promise<void> {
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined)
				return Promise.reject(
					new Error('null3D: pointer lock is not supported by the native host.'),
				);
			return new Promise<void>((resolve, reject) => {
				try {
					hooks.requestPointerLock(
						canvasToken(canvas),
						options === undefined ? undefined : { ...options },
						() => resolve(),
						(error) => reject(new Error(String(error))),
					);
				} catch (error) {
					reject(error instanceof Error ? error : new Error(String(error)));
				}
			});
		},
		exitPointerLock(canvas: HostCanvasLike): void {
			nativeHostHooks()?.input?.exitPointerLock(canvasToken(canvas));
		},
		pointerLocked(canvas: HostCanvasLike): boolean {
			return nativeHostHooks()?.input?.pointerLocked(canvasToken(canvas)) === true;
		},
		observePointerLock(canvas: HostCanvasLike, listener: (locked: boolean) => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a pointer lock listener must be a function.');
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined) return () => {};
			const unsubscribe = hooks.observePointerLock(canvasToken(canvas), listener);
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
		gamepads(): readonly HostGamepad[] {
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined) return [];
			const pads = hooks.gamepads();
			if (!Array.isArray(pads)) return [];
			return pads.slice(0, 4).map((pad, index) => sanitizeGamepad(pad, index));
		},
		observeGamepads(canvas: HostCanvasLike, listener: () => void): () => void {
			if (typeof listener !== 'function')
				throw new TypeError('a gamepad listener must be a function.');
			const hooks = nativeHostHooks()?.input;
			if (hooks === undefined) return () => {};
			const unsubscribe = hooks.observeGamepads(canvasToken(canvas), listener);
			return typeof unsubscribe === 'function' ? unsubscribe : () => {};
		},
	};
}
