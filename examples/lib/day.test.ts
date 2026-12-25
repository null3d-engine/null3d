import { expect, it } from 'bun:test';
import { dayClock } from './day';

const PACE = { seconds: 40, start: 0.5, linger: 0.7 };

it('starts at the share of the day that the pace gives, and repeats each day', () => {
	expect(dayClock(0, PACE)).toBeCloseTo(12, 6);
	expect(dayClock(40, PACE)).toBeCloseTo(12, 6);
});

it('runs forward all day, slower at dusk than at noon', () => {
	const hours = Array.from({ length: 200 }, (_, k) => dayClock(k * 0.1, PACE));
	for (let k = 1; k < hours.length; k++) expect(hours[k]).toBeGreaterThan(hours[k - 1] as number);
	const step = (time: number) => dayClock(time + 0.1, PACE) - dayClock(time - 0.1, PACE);
	expect(step(10)).toBeLessThan(step(1) / 3);
});
