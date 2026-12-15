// Locks the pointer to the canvas, for first-person controls and games that turn with the mouse.
// The host input service makes the request and gives the platform's refusal reason. The engine
// reports a refusal as E1425 with one message on every platform.

import { EngineError } from '../errors/engine-error';
import { sceneInput } from '../host/services/input';
import type { HostCanvasLike, HostInput } from '../host/types';

/**
 * Options for `engine.requestPointerLock`.
 *
 * @category api/engine
 */
export interface PointerLockOptions {
	/**
	 * True asks for the mouse's raw movement, without the speed-up that the system applies. Hosts
	 * that cannot give it refuse the lock with E1425. The default is false.
	 */
	unadjustedMovement?: boolean;
}

/** Resolves once the canvas holds the pointer lock. Fails with E1425 when the host refuses it. */
export function requestPointerLock(
	canvas: HostCanvasLike,
	options: PointerLockOptions = {},
	input: Pick<HostInput, 'requestPointerLock'> = sceneInput,
): Promise<void> {
	return input.requestPointerLock(canvas, options).catch((error: unknown) => {
		const text = error instanceof Error ? error.message : String(error);
		const reason = (text.trim() || 'the host gave no reason').replace(/\.+$/, '');
		throw new EngineError('E1425', `the host refused the pointer lock: ${reason}.`);
	});
}

/** Gives back a pointer lock that this canvas holds. */
export function exitPointerLock(canvas: HostCanvasLike): void {
	sceneInput.exitPointerLock(canvas);
}

/** True while this canvas holds the pointer lock. */
export function pointerLocked(canvas: HostCanvasLike): boolean {
	return sceneInput.pointerLocked(canvas);
}
