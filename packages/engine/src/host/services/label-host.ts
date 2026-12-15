// The native label host factory, web side. Web pages keep their DOM label loop and have no native
// label sink, so this side has no factory.

import type { ControlViews } from '../../shared/control';
import type { HostCanvasLike } from '../types';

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

/** The native label host factory, absent on web. */
export const labelHostFactory: NativeLabelHostFactory | undefined = undefined;
