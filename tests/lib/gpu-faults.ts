// The faults that a test page's consoles report, for tests of pages that must draw without one.
import type { ConsoleMessage, Page } from '@playwright/test';

/** Collects the faults that the engine and the GPU backend report, from the page and its workers. */
export function watchGpuFaults(page: Page): string[] {
	const faults: string[] = [];
	const note = (message: ConsoleMessage) => {
		const loud = message.type() === 'error' || message.type() === 'warning';
		if (loud && /null3D|GPU|Invalid|E\d{4}/.test(message.text())) faults.push(message.text());
	};
	page.on('console', note);
	page.on('worker', (worker) => worker.on('console', note));
	return faults;
}
