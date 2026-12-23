// Reports the calibration of a first run to the page: each report goes to the page's own progress
// handler, and to the engine's simple screen unless the game shows its own. The screen's code
// downloads with the first report, so a start that does not calibrate never downloads it. The first
// report can say that the calibration still waits for the scene, and tests nothing yet. Reports
// that stop for as long as a whole calibration takes, while the page shows, mean a frozen picture.
// A sketch whose first call waited in vain can calibrate later, with the same reports and screen.

import { observeDocumentVisibility } from '../host/services/dom';
import { logWarn } from '../host/services/log';
import { clearTimeout, setTimeout } from '../host/services/timers';
import type { QualityPreset } from '../quality/presets';
import type { CalibrationScreen } from './calibration-screen';
import type { StartupProgress } from './engine';
import { pageHidden } from './start-marker';

/** Hears of the calibration's first test and its end, and of a picture that froze, which can still go on. */
export interface CalibrationWatcher {
	began(): void;
	froze(): void;
	ended(): void;
}

export class CalibrationProgress {
	private screen: CalibrationScreen | undefined;
	/** The card's module, from the first report on. */
	private card: Promise<typeof import('./calibration-screen')> | undefined;
	private share = 0;
	/** The preset of the last report, which the last one names where the caller has none. */
	private preset: QualityPreset = 'low';
	/** The calibration's longest time in ms, or 0 while none runs. */
	private total = 0;
	/** True from the calibration's first test on, after its wait for the scene. */
	private tests = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	/** Stops hearing that the document's visibility changed. */
	private stopVisibility: (() => void) | undefined;
	private readonly watch = () => {
		clearTimeout(this.timer);
		if (!pageHidden()) this.timer = setTimeout(() => this.watcher.froze(), this.total);
	};

	/**
	 * `canvas` is where the engine's screen shows, or undefined for a game that shows its own.
	 */
	constructor(
		private readonly tell: (progress: StartupProgress) => void,
		private readonly canvas: HTMLCanvasElement | undefined,
		private readonly watcher: CalibrationWatcher,
	) {}

	/** True while a calibration reports progress, including while it waits for the scene. */
	get active(): boolean {
		return this.total > 0;
	}

	/**
	 * Reports the ms that have passed, the most that the calibration takes, and its preset. `waits`
	 * says that it waits for the scene and tests nothing yet, so a page that dies says nothing
	 * about a preset.
	 */
	report(done: number, total: number, preset: QualityPreset, waits = false): void {
		const opens = this.total === 0;
		this.total = total;
		this.preset = preset;
		if (!waits) {
			if (!this.tests) {
				this.tests = true;
				this.watcher.began();
				this.stopVisibility?.();
				this.stopVisibility = observeDocumentVisibility(this.watch);
			}
			this.watch();
		}
		this.share = done / total;
		this.tell({ done, total, unit: 'ms', preset });
		if (opens) this.open();
		this.screen?.show(this.share);
	}

	/**
	 * Ends the reports with a full one, which names `preset` or the one tested last, and takes the
	 * screen away. It does nothing while no calibration runs. Returns true when it ended one.
	 */
	end(preset = this.preset): boolean {
		const { total } = this;
		if (total === 0) return false;
		this.total = 0;
		this.tests = false;
		clearTimeout(this.timer);
		this.stopVisibility?.();
		this.stopVisibility = undefined;
		this.screen?.remove();
		this.screen = undefined;
		this.watcher.ended();
		this.tell({ done: total, total, unit: 'ms', preset });
		return true;
	}

	/** Opens the engine's screen once its code is there, unless the calibration ended before. */
	private open(): void {
		const { canvas } = this;
		if (!canvas) return;
		this.card ??= import('./calibration-screen');
		this.card.then(({ CalibrationScreen }) => {
			if (this.total === 0 || this.screen) return;
			this.screen = new CalibrationScreen(canvas);
			this.screen.show(this.share);
		}, logWarn);
	}
}
