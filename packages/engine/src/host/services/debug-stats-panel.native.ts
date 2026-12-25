// The stats panel's native side: the native host has no DOM panel, so the panel is a no-op.

import type { StatsCorner } from '../../debug/stats-options';
import type { StatsFigures } from '../../debug/stats-text';

/** The attribute that marks the overlay's element on the web. */
export const OVERLAY_ATTRIBUTE = 'data-null3d-stats';

/** Options of a `StatsPanel`. */
export interface StatsPanelOptions {
	collapsed?: boolean;
	corner?: StatsCorner;
	onToggle?: (collapsed: boolean) => void;
}

/** How a renderer shares each frame's work. */
export type StatsFrameMode = 'pipelined' | 'low' | 'single' | 'one-thread';

/** How a panel judges and lays out one set of figures. */
export interface StatsPanelFrame {
	readonly refreshHz: number;
	readonly maxTargetFps?: number;
	readonly gpuTimer: boolean;
	readonly mode: StatsFrameMode;
	readonly bothSteps?: string;
}

/** A no-op stats panel for the native host. */
export class StatsPanel {
	private isCollapsed: boolean;

	constructor(_canvas: unknown, options: StatsPanelOptions = {}) {
		this.isCollapsed = options.collapsed === true;
	}

	get collapsed(): boolean {
		return this.isCollapsed;
	}

	setCollapsed(collapsed: boolean): void {
		this.isCollapsed = collapsed;
	}

	setCorner(_corner: StatsCorner): void {}

	showRate(_frames: number, _fps: number, _refreshHz: number, _maxTargetFps?: number): void {}

	update(_figures: StatsFigures, _frame: StatsPanelFrame): void {}

	follow(): void {}

	remove(): void {}
}
