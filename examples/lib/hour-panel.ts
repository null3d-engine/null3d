// The small demos' Time of day control panel: one Time of day group with the hour dial and the
// Auto and Manual buttons. Auto lets the day pass over the demo's place; Manual holds the hour
// that the dial sets. Each demo has one place and one sky, so the panel has no Studio button.
import { math } from '@null3d/engine';
import { type HudGroup, TIME_MARKS, TIME_NAMES, TIME_SKY } from './controls';

/** The panel's state: the hour on show, and whether Auto moves it or Manual holds it. */
export interface HourState {
	/** The hour of the day, from 0 to 24. */
	hour: number;
	/** True while the day passes by itself; false holds the hour that the dial sets. */
	auto: boolean;
}

/**
 * The panel's one group: the hour dial, with Auto and Manual. `place` names the demo's scene in
 * the Auto tip, such as `the lighthouse` or `the valley`.
 */
export function hourPanel(hour: number, auto: boolean, place: string): HudGroup[] {
	return [
		{
			name: 'hour',
			title: 'Time of day',
			radio: true,
			buttons: [
				{
					id: 'Auto',
					label: 'Auto',
					tip: `Let the day pass over ${place}, as the sun, shadows and light follow it.`,
					active: auto,
				},
				{
					id: 'Manual',
					label: 'Manual',
					tip: 'Hold the hour where the dial sets it, keeping the sky and the light still.',
					active: !auto,
				},
			],
			slider: {
				min: 0,
				max: 24,
				step: 0.05,
				value: hour,
				live: auto,
				marks: TIME_MARKS,
				tip: 'Turn the dial to any hour. Auto lets the day pass; Manual holds the hour that the dial sets.',
				dial: { colors: TIME_SKY, names: TIME_NAMES },
			},
		},
	];
}

/** The state after one panel message: a button's mode or the dial's hour. */
export function applyHourControl(state: HourState, name: string, value: unknown): HourState {
	if (name !== 'hour') return state;
	const text = String(value).toLowerCase();
	if (text === 'auto') return state.auto ? state : { ...state, auto: true };
	if (text === 'manual') return state.auto ? { ...state, auto: false } : state;
	const hour = Number(value);
	if (!Number.isFinite(hour)) return state;
	return { hour: math.clamp(hour, 0, 24), auto: false };
}
