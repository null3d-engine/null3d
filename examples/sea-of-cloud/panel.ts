// The sea of cloud demo's control panel and the timelapse clock it drives: the hour on a dial with
// a play button, the timelapse's speed, the clouds' speed, thickness, cover and size, how much they
// grow and fade, and the haze in the air. The panel's state turns into the physical sky's settings
// each frame.
import { math } from '@null3d/engine';
import { type HudGroup, TIME_MARKS, TIME_NAMES, TIME_SKY } from '../lib/controls';

/** The demo's adjustable state, as the panel shows it. */
export interface CloudControls {
	/** The hour now, which the clock moves while it plays. */
	hour: number;
	playing: boolean;
	/** Simulated seconds per real second. */
	timelapse: number;
	/** The wind's speed, as a factor of a light breeze. */
	wind: number;
	/** The clouds' density, which makes them look thin or thick. */
	thickness: number;
	/** The share of the sky that the clouds cover, before they grow and fade. */
	cover: number;
	/** How far the cover rises and falls as the clouds grow and fade, from 0 to 1. */
	growth: number;
	/** The size of the clouds, as a factor of large, low heaps. */
	size: number;
	/** The haze in the air, which reddens the low sun and glows around it. */
	haze: number;
}

/** The demo's opening state: late afternoon, playing at 120 times real speed. */
export const START: CloudControls = {
	hour: 17.82,
	playing: true,
	timelapse: 120,
	wind: 1,
	thickness: 0.9,
	cover: 0.42,
	growth: 0.6,
	size: 1,
	haze: 1.6,
};

/**
 * The hours that a playing clock loops over: late afternoon to the end of the blue hour. A clock set
 * to another hour runs on from it, through the night if need be, and loops once it reaches them.
 */
export const LOOP = [16.5, 19.5] as const;

/**
 * The simulated seconds of the cloud field's drift, per second of the wind's factor. A real
 * timelapse would carry a sky-distance slab across the view in a few seconds, so the drift runs
 * slower than the timelapse.
 */
const DRIFT = 1 / 40;

/**
 * The cloud clock wraps where the drift has moved the noise field by a whole number of its tiles in
 * every axis, so the wrap never shows. With the speed setting below, that is every 8,000 seconds.
 */
const WRAP = 8000;
const CLOUD_SPEED = 0.00002;

/** The cloud pattern's scale at size 1: large heaps, a few to the view's width. */
const SCALE = 0.00012;

/** The simulated seconds of one rise and fall of the clouds as they grow and fade. */
const BREATH = 1500;

/** The clock's state: the hour, the cloud field's drift clock and the growth clock. */
export interface CloudClock {
	hour: number;
	drift: number;
	growth: number;
}

/** Moves the clock on by `dt` real seconds while the state plays. */
export function tick(clock: CloudClock, state: CloudControls, dt: number): void {
	if (!state.playing) return;
	const seconds = dt * state.timelapse;
	const [from, to] = LOOP;
	const hour = clock.hour + seconds / 3600;
	clock.hour =
		clock.hour < to && hour >= to
			? from + ((hour - from) % (to - from))
			: math.euclideanModulo(hour, 24);
	clock.drift = (clock.drift + seconds * DRIFT * state.wind) % WRAP;
	clock.growth = (clock.growth + seconds) % BREATH;
}

/** The physical sky's cloud and haze settings that `clock` and `state` give, written into `out`. */
export function cloudSettings(
	clock: CloudClock,
	state: CloudControls,
	out: {
		cloudCoverage?: number;
		cloudDensity?: number;
		cloudScale?: number;
		cloudSpeed?: number;
		time?: number;
		haze?: number;
	},
): void {
	// The clouds swell and thin in a slow cycle, and thin as the evening cools past sunset, as
	// heaped clouds do when the ground stops heating the air under them.
	const breath = Math.sin((clock.growth / BREATH) * Math.PI * 2);
	const evening = math.smoothstep(clock.hour, 18.2, 19.4);
	const cover = state.cover + state.growth * 0.16 * breath - evening * 0.15 * state.growth;
	out.cloudCoverage = math.clamp(cover, 0.02, 1);
	out.cloudDensity = state.thickness * (1 + state.growth * 0.25 * breath);
	out.cloudScale = SCALE / state.size;
	out.cloudSpeed = CLOUD_SPEED;
	out.time = clock.drift;
	out.haze = state.haze;
}

/**
 * The state after the page posts one control message. A slider arrives as its value's string and
 * the play button as its id. A message for another group answers the same state.
 */
export function applyCloudControl(
	state: CloudControls,
	name: string,
	value: unknown,
): CloudControls {
	if (name === 'play') return { ...state, playing: !state.playing };
	const number = Number(value);
	if (!Number.isFinite(number)) return state;
	switch (name) {
		case 'hour':
			return { ...state, hour: math.euclideanModulo(number, 24) };
		case 'timelapse':
			return { ...state, timelapse: math.clamp(number, 10, 600) };
		case 'wind':
			return { ...state, wind: math.clamp(number, 0, 3) };
		case 'thickness':
			return { ...state, thickness: math.clamp(number, 0.1, 1.6) };
		case 'cover':
			return { ...state, cover: math.clamp(number, 0.05, 0.95) };
		case 'growth':
			return { ...state, growth: math.clamp(number, 0, 1) };
		case 'size':
			return { ...state, size: math.clamp(number, 0.4, 2.5) };
		case 'haze':
			return { ...state, haze: math.clamp(number, 0.2, 4) };
		default:
			return state;
	}
}

/** A group of one slider and no buttons. */
function sliderGroup(
	name: string,
	title: string,
	slider: Omit<NonNullable<HudGroup['slider']>, 'live'>,
): HudGroup {
	return { name, title, radio: false, buttons: [], slider: { ...slider, live: false } };
}

/** The panel's groups, with every control showing the state it holds. */
export function cloudPanel(state: CloudControls): HudGroup[] {
	return [
		{
			name: 'hour',
			title: 'Time of day',
			radio: false,
			buttons: [
				{
					id: 'toggle',
					name: 'play',
					label: state.playing ? 'Pause' : 'Play',
					tip: 'Stop the timelapse, or let the sun and the clouds move again.',
					active: state.playing,
				},
			],
			slider: {
				min: 0,
				max: 24,
				step: 0.05,
				value: state.hour,
				live: state.playing,
				marks: TIME_MARKS,
				tip: 'Turn the dial to any hour, and the timelapse runs on from it. Once it reaches the evening, it repeats it from late afternoon to the blue hour.',
				dial: { colors: TIME_SKY, names: TIME_NAMES },
			},
		},
		sliderGroup('timelapse', 'Timelapse', {
			min: 10,
			max: 600,
			step: 10,
			value: state.timelapse,
			marks: [
				{ at: 10, label: 'x10' },
				{ at: 120, label: 'x120' },
				{ at: 300, label: 'x300' },
				{ at: 600, label: 'x600' },
			],
			tip: 'How many times faster than real time the sun and the clouds move.',
		}),
		sliderGroup('wind', 'Cloud speed', {
			min: 0,
			max: 3,
			step: 0.05,
			value: state.wind,
			marks: [
				{ at: 0, label: 'still' },
				{ at: 1, label: 'breeze' },
				{ at: 3, label: 'gale' },
			],
			tip: 'How fast the wind carries the clouds across the sky.',
		}),
		sliderGroup('thickness', 'Thickness', {
			min: 0.1,
			max: 1.6,
			step: 0.05,
			value: state.thickness,
			marks: [
				{ at: 0.1, label: 'thin' },
				{ at: 1.6, label: 'thick' },
			],
			tip: "How thick and solid the clouds look. The engine's cloud layer has a fixed depth, so this sets its density.",
		}),
		sliderGroup('cover', 'Cover', {
			min: 0.05,
			max: 0.95,
			step: 0.05,
			value: state.cover,
			marks: [
				{ at: 0.05, label: 'clear' },
				{ at: 0.95, label: 'overcast' },
			],
			tip: 'How much of the sky the clouds cover.',
		}),
		sliderGroup('growth', 'Growth', {
			min: 0,
			max: 1,
			step: 0.05,
			value: state.growth,
			marks: [
				{ at: 0, label: 'steady' },
				{ at: 1, label: 'strong' },
			],
			tip: 'How much the clouds swell and fade over time, and thin after sunset.',
		}),
		sliderGroup('size', 'Cloud size', {
			min: 0.4,
			max: 2.5,
			step: 0.05,
			value: state.size,
			marks: [
				{ at: 0.4, label: 'small' },
				{ at: 1, label: 'heaps' },
				{ at: 2.5, label: 'huge' },
			],
			tip: 'How large the clouds are: many small puffs, or a few large, chunky heaps.',
		}),
		sliderGroup('haze', 'Haze', {
			min: 0.2,
			max: 4,
			step: 0.1,
			value: state.haze,
			marks: [
				{ at: 0.2, label: 'clear' },
				{ at: 1.6, label: 'evening' },
				{ at: 4, label: 'dusty' },
			],
			tip: 'How much haze is in the air. More haze reddens the low sun, glows around it and softens the horizon.',
		}),
	];
}
