// Watches the page's own thread during a measurement: long tasks and input delay, where the
// browser reports them (Chromium). Other browsers give null.

import { observePerformance, performanceObserverSupported } from '../host/services/performance';
import { percentiles } from '../shared/stats';
import type { MainThreadStats } from './frame-stats';

/** Collects the page thread's long tasks and input delays from start until `stop`. */
export class MainThreadWatch {
	private readonly tasks: number[] = [];
	private readonly delays: number[] = [];
	private readonly stops: (() => void)[] = [];
	private readonly supported: boolean;

	constructor() {
		this.supported = performanceObserverSupported(['longtask']);
		if (!this.supported) return;
		this.stops.push(
			observePerformance('longtask', (entries) => {
				for (const entry of entries) this.tasks.push(entry.duration);
			}),
		);
		if (performanceObserverSupported(['event'])) {
			this.stops.push(
				observePerformance(
					'event',
					(entries) => {
						for (const entry of entries)
							this.delays.push((entry.processingStart ?? entry.startTime) - entry.startTime);
					},
					16,
				),
			);
		}
	}

	stop(): MainThreadStats | null {
		for (const stop of this.stops.splice(0)) stop();
		if (!this.supported) return null;
		return {
			longTasks: this.tasks.length,
			longestTaskMs: this.tasks.length > 0 ? Math.max(...this.tasks) : 0,
			inputDelayMs: this.delays.length > 0 ? percentiles(this.delays) : null,
		};
	}
}
