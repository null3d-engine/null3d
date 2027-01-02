import { describe, expect, it } from 'bun:test';
import { TIME_MARKS, TIME_NAMES, TIME_SKY } from './controls';
import { applyHourControl, type HourState, hourPanel } from './hour-panel';

describe('the time of day panel', () => {
	const state: HourState = { hour: 16.5, auto: true };

	it('shows only the Time of day group with Auto, Manual and the hour dial', () => {
		const groups = hourPanel(state.hour, state.auto, 'the lighthouse');
		expect(groups.length).toBe(1);
		const [group] = groups;
		expect(group?.name).toBe('hour');
		expect(group?.title).toBe('Time of day');
		expect(group?.radio).toBe(true);
		expect(group?.buttons.map((button) => button.label)).toEqual(['Auto', 'Manual']);
		expect(group?.buttons.map((button) => button.active)).toEqual([true, false]);
		expect(group?.buttons.some((button) => button.label === 'Studio')).toBe(false);
		expect(group?.buttons[0]?.tip).toContain('over the lighthouse');
		expect(group?.slider?.value).toBe(16.5);
		expect(group?.slider?.live).toBe(true);
		expect(group?.slider?.marks).toBe(TIME_MARKS);
		expect(group?.slider?.dial?.colors).toBe(TIME_SKY);
		expect(group?.slider?.dial?.names).toBe(TIME_NAMES);
		expect(
			hourPanel(22, false, 'the lighthouse')[0]?.buttons.map((button) => button.active),
		).toEqual([false, true]);
		expect(hourPanel(22, false, 'the lighthouse')[0]?.slider?.live).toBe(false);
	});

	it('switches between Auto and Manual, and a dial hour holds in Manual', () => {
		expect(applyHourControl(state, 'hour', 'Manual')).toEqual({ hour: 16.5, auto: false });
		expect(applyHourControl({ hour: 16.5, auto: false }, 'hour', 'Auto')).toEqual({
			hour: 16.5,
			auto: true,
		});
		// A dial drag posts a number, which holds the hour in Manual.
		expect(applyHourControl(state, 'hour', '12.5')).toEqual({ hour: 12.5, auto: false });
		expect(applyHourControl(state, 'hour', 25)).toEqual({ hour: 24, auto: false });
		expect(applyHourControl(state, 'hour', -1)).toEqual({ hour: 0, auto: false });
		expect(applyHourControl(state, 'hour', 'not an hour')).toBe(state);
		expect(applyHourControl(state, 'other', '12')).toBe(state);
	});
});
