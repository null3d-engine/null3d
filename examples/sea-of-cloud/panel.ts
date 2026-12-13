// The sea of cloud demo's control panel and the timelapse clock it drives: the hour on a dial that
// flows in Auto or holds in Manual, the timelapse's play button and speed, the camera's height, the
// clouds' speed, the depth of the sea, the towers and the storms, cover, growth, size, and the haze
// in the air. The panel's state turns into the physical sky's layered-cloud settings each frame.
import { math } from '@null3d/engine';
import { type HudGroup, TIME_MARKS, TIME_NAMES, TIME_SKY } from '../lib/controls';

/** The demo's adjustable state, as the panel shows it. */
export interface CloudControls {
	/** The hour now, which the clock moves while it is in Auto. */
	hour: number;
	/** True while the hour flows by itself; false holds the hour that the dial set. */
	auto: boolean;
	/** True while the clouds drift and boil; false holds their shapes. */
	playing: boolean;
	/** Simulated seconds per real second. */
	timelapse: number;
	/** The camera's height above the ground, in meters. */
	altitude: number;
	/** The wind's speed, which also sets how fast the cloud clock runs. */
	wind: number;
	/** The depth of the sea's body, in meters. */
	seaDepth: number;
	/** The depth of the cumulus towers' body, in meters. */
	towerDepth: number;
	/** The depth of the storm towers' body, in meters. */
	stormDepth: number;
	/** The share of the sky that the sea covers. */
	cover: number;
	/** How fast the towers grow and the clouds' shapes boil, from 0 to 1. */
	growth: number;
	/** The size of the clouds, as a factor of large, low heaps. */
	size: number;
	/** The haze in the air, which reddens the low sun and glows around it. */
	haze: number;
}

/** The demo's opening state: late afternoon, flowing at 120 times real speed. */
export const START: CloudControls = {
	hour: 17.82,
	auto: true,
	playing: true,
	timelapse: 120,
	altitude: 3000,
	wind: 1,
	seaDepth: 500,
	towerDepth: 700,
	stormDepth: 1000,
	cover: 0.8,
	growth: 0.6,
	size: 1,
	haze: 1.6,
};

/**
 * The hours that an Auto clock loops over: late afternoon through sunset and the blue hour into
 * the night, while the moon stands high. The moon's light and the open night show the clouds as a
 * moonlit sea before the loop returns to the afternoon.
 */
export const LOOP = [16.5, 21.5] as const;

/** The sea's pattern width at size 1, in meters: a few lumps to the view's width. */
const SEA_SIZE = 1800;
/** The cumulus towers' pattern width at size 1, in meters. */
const TOWER_SIZE = 2600;

/** The clock's state: the hour, and the seconds of the cloud clock. */
export interface CloudClock {
	hour: number;
	/**
	 * The sky's cloud time: the drift, the boil and the towers' growth all read it. It runs at the
	 * timelapse's speed times the wind's, so a change of either never makes the clouds jump.
	 */
	cloud: number;
}

/**
 * Moves the clock on by `dt` real seconds. In Auto the hour runs through its loop; in Manual it
 * holds. The cloud clock runs while the timelapse plays, whatever the hour does, so a held sky
 * can keep a flowing sea.
 */
export function tick(clock: CloudClock, state: CloudControls, dt: number): void {
	const seconds = dt * state.timelapse;
	if (state.auto) {
		const [from, to] = LOOP;
		const hour = clock.hour + seconds / 3600;
		clock.hour =
			clock.hour < to && hour >= to
				? from + ((hour - from) % (to - from))
				: math.euclideanModulo(hour, 24);
	}
	if (state.playing) clock.cloud += seconds * state.wind;
}

/** The layer values that the controls set, in layer order: the sea, the towers and the storms. */
export interface CloudLayerOut {
	thickness: number;
	coverage: number;
	size: number;
}

/** The sky values that the controls set, written into `out` and the layers under its clouds. */
export interface CloudSkyOut {
	altitude: number;
	haze: number;
	time: number;
	clouds: {
		boil?: number;
		growth?: number;
		layers: readonly CloudLayerOut[];
	};
}

/** The physical sky's layered-cloud and haze settings that `clock` and `state` give, into `out`. */
export function cloudSettings(clock: CloudClock, state: CloudControls, out: CloudSkyOut): void {
	// The clouds thin as the evening cools past sunset, as heaped clouds do when the ground stops
	// heating the air under them.
	const evening = math.smoothstep(clock.hour, 18.2, 19.4);
	const thin = 1 - evening * state.growth * 0.2;
	const [sea, towers, storms] = out.clouds.layers;
	out.altitude = state.altitude;
	out.haze = state.haze;
	out.time = clock.cloud;
	out.clouds.boil = state.growth * 2;
	out.clouds.growth = state.growth * 2;
	sea.thickness = state.seaDepth;
	sea.coverage = math.clamp(state.cover * thin, 0.02, 1);
	sea.size = SEA_SIZE * state.size;
	towers.thickness = state.towerDepth;
	towers.coverage = math.clamp((0.12 + state.cover * 0.55) * thin, 0, 1);
	towers.size = TOWER_SIZE * state.size;
	storms.thickness = state.stormDepth;
	storms.coverage = math.clamp(0.18 * thin, 0, 1);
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
	if (name === 'hour') {
		const mode = String(value).toLowerCase();
		if (mode === 'auto') return { ...state, auto: true };
		if (mode === 'manual') return { ...state, auto: false };
	}
	const number = Number(value);
	if (!Number.isFinite(number)) return state;
	switch (name) {
		case 'hour':
			return { ...state, hour: math.euclideanModulo(number, 24) };
		case 'timelapse':
			return { ...state, timelapse: math.clamp(number, 10, 600) };
		case 'altitude':
			return { ...state, altitude: math.clamp(number, 1500, 6000) };
		case 'wind':
			return { ...state, wind: math.clamp(number, 0, 3) };
		case 'seaDepth':
			return { ...state, seaDepth: math.clamp(number, 200, 1200) };
		case 'towerDepth':
			return { ...state, towerDepth: math.clamp(number, 300, 1500) };
		case 'stormDepth':
			return { ...state, stormDepth: math.clamp(number, 400, 2000) };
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
			radio: true,
			buttons: [
				{
					id: 'Auto',
					label: 'Auto',
					tip: 'Let the hour run from the afternoon through sunset into the night, and repeat.',
					active: state.auto,
				},
				{
					id: 'Manual',
					label: 'Manual',
					tip: 'Hold the hour where the dial sets it, while the clouds keep moving.',
					active: !state.auto,
				},
			],
			slider: {
				min: 0,
				max: 24,
				step: 0.05,
				value: state.hour,
				live: state.auto,
				marks: TIME_MARKS,
				tip: 'Turn the dial to any hour. Auto runs on from it and repeats the evening and the night; Manual holds the hour that the dial sets.',
				dial: { colors: TIME_SKY, names: TIME_NAMES },
			},
		},
		{
			name: 'timelapse',
			title: 'Timelapse',
			radio: false,
			buttons: [
				{
					id: 'toggle',
					name: 'play',
					label: state.playing ? 'Pause' : 'Play',
					tip: 'Hold the clouds still, or let them drift, boil and grow again.',
					active: state.playing,
				},
			],
			slider: {
				min: 10,
				max: 600,
				step: 10,
				value: state.timelapse,
				live: false,
				marks: [
					{ at: 10, label: 'x10' },
					{ at: 120, label: 'x120' },
					{ at: 300, label: 'x300' },
					{ at: 600, label: 'x600' },
				],
				tip: 'How many times faster than real time the hour and the clouds move.',
			},
		},
		sliderGroup('altitude', 'Altitude', {
			min: 1500,
			max: 6000,
			step: 100,
			value: state.altitude,
			marks: [
				{ at: 1500, label: 'low' },
				{ at: 3000, label: 'sea' },
				{ at: 6000, label: 'high' },
			],
			tip: 'The height of the camera above the ground. Higher sees more of the sea below.',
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
			tip: 'How fast the wind carries the clouds, and the towers grow, boil and fade.',
		}),
		sliderGroup('seaDepth', 'Sea depth', {
			min: 200,
			max: 1200,
			step: 50,
			value: state.seaDepth,
			marks: [
				{ at: 200, label: 'thin' },
				{ at: 500, label: 'sea' },
				{ at: 1200, label: 'deep' },
			],
			tip: 'How deep the sea of cloud is, in meters. A deeper body looks darker and more solid.',
		}),
		sliderGroup('towerDepth', 'Tower depth', {
			min: 300,
			max: 1500,
			step: 50,
			value: state.towerDepth,
			marks: [
				{ at: 300, label: 'flat' },
				{ at: 700, label: 'heaps' },
				{ at: 1500, label: 'tall' },
			],
			tip: 'How deep the cumulus layer is, in meters. The towers rise from its top.',
		}),
		sliderGroup('stormDepth', 'Storm depth', {
			min: 400,
			max: 2000,
			step: 50,
			value: state.stormDepth,
			marks: [
				{ at: 400, label: 'slight' },
				{ at: 1000, label: 'storm' },
				{ at: 2000, label: 'heavy' },
			],
			tip: 'How deep the storm towers are, in meters. Their old tops spread into anvils.',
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
			tip: 'How much of the sky the sea and its towers cover.',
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
			tip: 'How fast the towers grow and fade, and how much the clouds boil, and thin after sunset.',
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
