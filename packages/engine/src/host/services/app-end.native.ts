// Whether the native app ends. A close waits for the engine's workers, and the game may still save, so
// the engine drops its own work as soon as the player leaves.

import { nativeHostHooks } from '../native-hooks.ts';

/** True when the app ends, so the engine starts no more work of its own. */
export const appEnds = (): boolean => nativeHostHooks()?.lifecycle?.leaving?.() === true;

/** True from the moment the player leaves until the game hears of it. */
export const leaveUnheard = (): boolean => nativeHostHooks()?.lifecycle?.unheard?.() === true;
