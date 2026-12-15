// The scene canvas selection service, web side. A web page chooses its scene canvas directly, so the
// host needs no adoption step.

import type { HostCanvasLike } from '../types.ts';

/** Marks the canvas as the scene canvas on hosts that select one; a no-op on the web. */
export function adoptSceneCanvas(_canvas: HostCanvasLike): void {}
