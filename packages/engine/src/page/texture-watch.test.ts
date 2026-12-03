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
	test('warns only after the stall period without a report', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.report({ address: '/press.ktx2', seconds: 1, stalled: false });
		jest.advanceTimersByTime(29_999);
		expect(warnings).toEqual([]);
		jest.advanceTimersByTime(1);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/press.ktx2');
		watch.stop();
	});

	test('a report resets the wait, and the next silence warns again', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.report({ address: '/first.ktx2', seconds: 1, stalled: false });
		jest.advanceTimersByTime(20_000);
		watch.report({ address: '/second.ktx2', seconds: 2, stalled: false });
		jest.advanceTimersByTime(20_000);
		expect(warnings).toEqual([]);
		jest.advanceTimersByTime(10_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/second.ktx2');
		watch.stop();
	});

	test('a hidden document gets no warning', () => {
		jest.useFakeTimers();
		const { warnings, watch, setHidden } = watcher();
		setHidden(true);
		watch.report({ address: '/hidden.ktx2', seconds: 1, stalled: false });
		jest.advanceTimersByTime(60_000);
		expect(warnings).toEqual([]);
		setHidden(false);
		watch.report({ address: '/visible.ktx2', seconds: 2, stalled: false });
		jest.advanceTimersByTime(30_000);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('/visible.ktx2');
		watch.stop();
	});

	test('a stopped watch never warns', () => {
		jest.useFakeTimers();
		const { warnings, watch } = watcher();
		watch.report({ address: '/done.ktx2', seconds: 1, stalled: false });
		watch.stop();
		jest.advanceTimersByTime(60_000);
		expect(warnings).toEqual([]);
	});
});
