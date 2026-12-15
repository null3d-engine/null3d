// The stats overlay look's native side: the native host has no stats DOM, so these helpers do nothing.

/** The card's width in CSS pixels on the web. */
export const STATS_PANEL_WIDTH = 360;
/** The space between the canvas's edges and the panel's header and card on the web. */
export const PANEL_EDGE = 12;
/** The space between the header and the card on the web. */
export const PANEL_GAP = 8;
/** The card's tabs on the web. */
export const STATS_TABS = ['frame', 'memory', 'steps', 'systems'] as const;
export type StatsTab = (typeof STATS_TABS)[number];
/** Each tab's label on the web. */
export const TAB_LABELS: Readonly<Record<StatsTab, string>> = {
	frame: 'Frame',
	memory: 'Memory',
	steps: 'Steps',
	systems: 'Systems',
};

/** Which tab shows, and the rule that only one does. */
export class TabSelection {
	private index = 0;
	get tab(): StatsTab {
		return STATS_TABS[this.index] as StatsTab;
	}
	visible(tab: StatsTab): boolean {
		return STATS_TABS[this.index] === tab;
	}
	select(tab: StatsTab): boolean {
		const index = STATS_TABS.indexOf(tab);
		if (index < 0 || index === this.index) return false;
		this.index = index;
		return true;
	}
	move(delta: number): StatsTab {
		const count = STATS_TABS.length;
		this.index = (((this.index + delta) % count) + count) % count;
		return this.tab;
	}
}

/** How the threads of a renderer share each frame's work. */
export type FrameMode = 'pipelined' | 'low' | 'single' | 'one-thread';

export function widthStep(_share: number): number {
	return 0;
}
export function tenthsOfMib(_bytes: number): number {
	return 0;
}
export function codeMs(_thread: unknown): number {
	return 0;
}
export function drawingMs(_thread: unknown): number {
	return 0;
}
export class WorkThreads {
	update(_threads: readonly unknown[], _bothSteps?: string): void {}
	heldBackBy(_targetMs: number, _gpuMs: number | null): string {
		return '';
	}
}
export function addStyles(_root: unknown): void {}
export function targetTip(_target: number, _refreshHz: number): string {
	return '';
}
export function keepKeys(_event: unknown): void {}
export function buildPanel(): unknown {
	return undefined;
}
export class StatsHeader {}
export class StatsCard {}
