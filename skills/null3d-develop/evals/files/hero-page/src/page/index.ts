// The page-side parts of the stops, which the boot module mounts once the engine runs.
import { createAgentTerminal } from './agent-terminal.ts';
import type { OverlayFactory } from './overlay.ts';
import { parkLabels } from './park-labels.ts';
import { createRoomBands } from './room-bands.ts';
import { createSplit } from './split.ts';
import { createThreadStrip } from './threads.ts';

export const OVERLAYS: readonly OverlayFactory[] = [createThreadStrip, createSplit, parkLabels, createRoomBands, createAgentTerminal];
