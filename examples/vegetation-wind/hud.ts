// The wind demo's control panel: the kind of wind, the air's strength, its direction, and a button
// that holds it still. The panel's state drives the wind add-on's base wind and long gusts.
import type { Wind } from '@null3d/wind';

/**
 * The kinds of wind: long gusts that each blow from a heading of their own over a light breeze, or
 * a breeze whose strength rises and falls while its heading turns.
 */
export type WindKind = 'gusts' | 'sway';

/** The wind's adjustable state, as the panel shows it. */
export interface WindControls {
	kind: WindKind;
	power: number;
	bearing: number;
	still: boolean;
}

/** The breeze between long gusts, as a share of a gust's strength. */
const BREEZE = 0.2;

/** True while the long gusts blow: in Gusts, unless the air is held. */
function gusty(state: WindControls): boolean {
	return state.kind === 'gusts' && !state.still;
}

/**
 * Turns the long gusts on or off as the panel's state says, with the slider's strength. Call it
 * when the state changes, not once a frame.
 */
export function setGusts(wind: Pick<Wind, 'setSurges'>, state: WindControls): void {
	wind.setSurges(gusty(state) ? { strength: state.power } : null);
}

/**
 * Sets the base wind for the sketch time `now`. Between gusts a light breeze holds the set bearing.
 * In Sway the bearing turns slowly and the strength breathes, so the crowns lift and settle. A held
 * wind stands still.
 */
export function blowWind(wind: Pick<Wind, 'setBase'>, state: WindControls, now: number): void {
	const bearing = (state.bearing * Math.PI) / 180;
	if (state.still) wind.setBase(0, bearing);
	else if (gusty(state)) wind.setBase(state.power * BREEZE, bearing);
	else {
		const breath = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(now * 0.7));
		// The turn wraps at a whole circle, so the heading stays small in the readers' half floats.
		wind.setBase(state.power * breath, bearing + ((now * 0.13) % (2 * Math.PI)));
	}
}

/**
 * The panel's state after the page posts one control message. The kind arrives as its button's
 * id, a strength as the slider's string, the Hold button as `still`, and the direction as its
 * slider's string. A message for another group answers the same state, so a caller can tell nothing
 * changed.
 */
export function applyWindControl(state: WindControls, name: string, value: unknown): WindControls {
	if (name === 'kind') {
		if ((value === 'gusts' || value === 'sway') && value !== state.kind)
			return { ...state, kind: value };
	} else if (name === 'wind') {
		const strength = Number(value);
		if (Number.isFinite(strength)) return { ...state, power: strength };
		if (value === 'still') return { ...state, still: !state.still };
	} else if (name === 'bearing') {
		const degrees = Number(value);
		if (Number.isFinite(degrees)) return { ...state, bearing: degrees };
	}
	return state;
}

/** Posts the panel, with every control showing the state it currently holds. */
export function postWindHud(
	page: { post(name: string, value: unknown): void },
	state: WindControls,
): void {
	const { kind, power, bearing, still } = state;
	page.post('hud', {
		groups: [
			{
				name: 'kind',
				title: 'Wind type',
				radio: true,
				buttons: [
					{
						id: 'gusts',
						label: 'Gusts',
						tip: 'Long gusts that blow hard for a few seconds, each from its own direction, then calm.',
						active: kind === 'gusts',
					},
					{
						id: 'sway',
						label: 'Sway',
						tip: 'A breeze that rises and falls while its direction turns slowly.',
						active: kind === 'sway',
					},
				],
			},
			{
				name: 'wind',
				title: 'Wind',
				radio: false,
				buttons: [
					{
						id: 'still',
						label: 'Hold',
						tip: 'Hold the air still, or let it move again.',
						active: still,
					},
				],
				slider: {
					min: 0,
					max: 12,
					step: 0.1,
					value: power,
					live: false,
					marks: [
						{ at: 0, label: 'still' },
						{ at: 6, label: 'breeze' },
						{ at: 12, label: 'gale' },
					],
					tip: "Drag the slider to set the wind's strength, or a gust's, from still air to a gale.",
				},
			},
			{
				name: 'bearing',
				title: 'Direction',
				radio: false,
				buttons: [],
				slider: {
					min: 0,
					max: 360,
					step: 1,
					value: bearing,
					live: false,
					marks: [
						{ at: 0, label: 'N' },
						{ at: 90, label: 'E' },
						{ at: 180, label: 'S' },
						{ at: 270, label: 'W' },
					],
					tip: 'Drag the slider to turn the wind round the meadow.',
				},
			},
		],
		visible: true,
	});
}
