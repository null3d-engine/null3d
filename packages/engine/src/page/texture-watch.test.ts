import { afterEach, describe, expect, jest, test } from 'bun:test';
import { TextureLoadWatch } from './texture-watch';

afterEach(() => {
	jest.useRealTimers();
});

function watcher() {
	const warnings: string[] = [];
	let hidden = false;
	const watch = new TextureLoadWatch({
		warn: (message) => warnings.push(message),
		hidden: () => hidden,
	});
	return {
		warnings,
		watch,
		setHidden(value: boolean) {
			hidden = value;
		},
	};
}

describe('texture load watch', () => {
	test('warns when a start begins and no report arrives', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('30 seconds');
		watch.destroy();
	});

	test('warns only after the stall period without a report', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report({ address: '/press.ktx2', seconds: 1, stalled: false });
		jest.advanceTimersByTime(29_999);
		expect(warnings).toEqual([]);
		jest.advanceTimersByTime(1);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/press.ktx2');
		watch.destroy();
	});

	test('a report resets the wait, and the next silence warns again', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report({ address: '/first.ktx2', seconds: 1, stalled: false });
		jest.advanceTimersByTime(20_000);
		watch.report({ address: '/second.ktx2', seconds: 2, stalled: false });
		jest.advanceTimersByTime(20_000);
		expect(warnings).toEqual([]);
		jest.advanceTimersByTime(10_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/second.ktx2');
		watch.destroy();
	});

	test('a hidden document gets no warning', () => {
		jest.useFakeTimers();
		const { warnings, watch, setHidden } = watcher();
		setHidden(true);
		watch.begin();
		watch.report({ address: '/hidden.ktx2', seconds: 1, stalled: false });
		jest.advanceTimersByTime(60_000);
		expect(warnings).toEqual([]);
		setHidden(false);
		watch.report({ address: '/visible.ktx2', seconds: 2, stalled: false });
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/visible.ktx2');
		watch.destroy();
	});

	test('residency stops the wait, and a swap arms the watch again', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report({ address: '/resident.ktx2', seconds: 1, stalled: false });
		watch.resident();
		jest.advanceTimersByTime(30_000);
		expect(warnings).toEqual([]);
		// A swap begins, and its thread then reports nothing.
		watch.begin();
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		watch.destroy();
	});

	test('a destroy stops the watch for good, and a later start does not arm it', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report({ address: '/done.ktx2', seconds: 1, stalled: false });
		watch.destroy();
		watch.begin();
		jest.advanceTimersByTime(60_000);
		expect(warnings).toEqual([]);
	});

	test('keeps the last named texture when a later report names none', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report({ address: '/last.ktx2', seconds: 1, stalled: false });
		watch.report(undefined);
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/last.ktx2');
		watch.destroy();
	});

	test('keeps the last name when a later report has no address', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.begin();
		watch.report({ address: '/named.ktx2', seconds: 1, stalled: false });
		watch.report({ address: '', seconds: 2, stalled: false });
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/named.ktx2');
		watch.destroy();
	});
});
