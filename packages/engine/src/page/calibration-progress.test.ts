import { expect, test } from 'bun:test';
import { CalibrationProgress } from './calibration-progress';
import type { StartupProgress } from './engine';
import { withVisibility } from './fake-visibility';

/** The reports that the page heard, and what the watcher heard. */
function calibration() {
	const heard: StartupProgress[] = [];
	const events: string[] = [];
	const progress = new CalibrationProgress((report) => heard.push(report), undefined, {
		began: () => events.push('began'),
		froze: () => events.push('froze'),
		ended: () => events.push('ended'),
	});
	return { progress, heard, events };
}

test('is active from a report that waits until the calibration ends', () => {
	const { progress } = calibration();
	expect(progress.active).toBe(false);
	progress.report(0, 10_000, 'low', true);
	expect(progress.active).toBe(true);
	expect(progress.end('low')).toBe(true);
	expect(progress.active).toBe(false);
});

test('passes each report to the page, and ends with a full one', () => {
	const { progress, heard, events } = calibration();
	progress.report(0, 10_000, 'low');
	progress.report(3000, 10_000, 'medium');
	expect(progress.end('low')).toBe(true);
	expect(progress.end('low')).toBe(false);
	expect(heard).toEqual([
		{ done: 0, total: 10_000, unit: 'ms', preset: 'low' },
		{ done: 3000, total: 10_000, unit: 'ms', preset: 'medium' },
		{ done: 10_000, total: 10_000, unit: 'ms', preset: 'low' },
	]);
	expect(events).toEqual(['began', 'ended']);
});

test('ends with the preset tested last, where the caller names none', () => {
	const { progress, heard } = calibration();
	progress.report(3000, 10_000, 'medium');
	expect(progress.end()).toBe(true);
	expect(heard.at(-1)).toEqual({ done: 10_000, total: 10_000, unit: 'ms', preset: 'medium' });
});

test('a start that does not calibrate yet reports nothing, and a later calibration still does', () => {
	const { progress, heard, events } = calibration();
	expect(progress.end('high')).toBe(false);
	expect([heard, events]).toEqual([[], []]);
	progress.report(0, 10_000, 'low');
	progress.end('low');
	expect(heard).toHaveLength(2);
	expect(events).toEqual(['began', 'ended']);
});

test('reports at once that it waits for the scene, and counts no calibration before it tests', async () => {
	await withVisibility(async (show) => {
		const { progress, heard, events } = calibration();
		progress.report(0, 20, 'low', true);
		show(false);
		show(true);
		await Bun.sleep(60);
		expect([heard.length, events]).toEqual([1, []]);
		progress.report(0, 20, 'low');
		progress.end('low');
		expect([heard.length, events]).toEqual([3, ['began', 'ended']]);
		// A wait that ends without a test gives the page the full report too.
		progress.report(0, 20, 'low', true);
		expect(progress.end('low')).toBe(true);
		expect(events).toEqual(['began', 'ended', 'ended']);
	});
});

test('tells of a picture that froze, once no report comes for as long as a calibration takes', async () => {
	const { progress, events } = calibration();
	progress.report(0, 20, 'medium');
	await Bun.sleep(60);
	expect(events).toEqual(['began', 'froze']);
	const ended = calibration();
	ended.progress.report(0, 20, 'medium');
	ended.progress.end('medium');
	await Bun.sleep(60);
	expect(ended.events).toEqual(['began', 'ended']);
});

test('takes no hidden page for a frozen picture', async () => {
	await withVisibility(async (show) => {
		const { progress, events } = calibration();
		progress.report(0, 20, 'low');
		show(false);
		await Bun.sleep(60);
		expect(events).toEqual(['began']);
		show(true);
		progress.end('low');
		show(false);
		expect(events).toEqual(['began', 'ended']);
	});
});
