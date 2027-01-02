// The sea of cloud demo's control panel and the timelapse clock it drives: the hour on a dial that
// flows in Auto or holds in Manual, the timelapse's play button and speed, the camera's height, the
// clouds' speed, cover, growth, size, and the haze in the air. The panel's state turns into the
// physical sky's layered-cloud settings each frame.
import { math } from '@null3d/engine';
import { type HudGroup, TIME_MARKS, TIME_NAMES, TIME_SKY } from '../lib/controls';

/** The demo's adjustable state, as the panel shows it. */
export interface CloudControls {
	/** The hour now, which the clock moves while it is in Auto. */
	hour: number;
	/** True while the hour flows by itself; false holds the hour that the dial set. */
	auto: boolean;
	/** True while the clouds drift and reshape; false holds their shapes. */
	playing: boolean;
	/** Simulated seconds per real second. */
	timelapse: number;
	/** The camera's height above the ground, in meters. */
	altitude: number;
	/**
	 * How fast the wind carries the clouds from the view's right to its left, from 0 to 1. At 0 the
	 * clouds also hold their shapes: nothing reshapes the towers or the fine detail.
	 */
	movement: number;
	/** True while the wind carries the clouds; false holds them in place as they still grow. */
	moving: boolean;
	/** The share of the sky that the sea covers. */
	cover: number;
	/** How fast the towers grow and the fine detail reshapes, from 0 to 1. */
	growth: number;
	/**
	 * How far the towers differ from each other, from 0 for alike to 1 for the widest spread, and
	 * how often neighbouring towers grow together into one mass.
	 */
	variety: number;
	/** How solid the clouds look: 0 keeps a soft, spraying edge, 1 a crisp cauliflower one. */
	definition: number;
	/** The size of the clouds, as a factor of large, low heaps. */
	size: number;
	/** The haze in the air, which reddens the low sun and glows around it. */
	haze: number;
}

/** The demo's opening state: a held sunset, flowing at 60 times real speed with a gentle wind. */
export const START: CloudControls = {
	hour: 17.8,
	auto: false,
	playing: true,
	timelapse: 60,
	altitude: 2800,
	movement: 0.4,
	moving: true,
	cover: 0.8,
	growth: 0.5,
	variety: 0.6,
	definition: 0.8,
	size: 1,
	haze: 1,
};

/**
 * The opening state that the page's address asks for: `?hour=` starts at that hour and `?auto=off`
 * holds it, and `?definition=` starts the cloud style at that value. Without them the demo opens
 * on its own sunset.
 */
export function startState(search: URLSearchParams): CloudControls {
	const state: CloudControls = { ...START };
	const hour = Number(search.get('hour'));
	if (search.has('hour') && Number.isFinite(hour)) {
		state.hour = hour;
		state.auto = search.get('auto') !== 'off';
	}
	const definition = Number(search.get('definition'));
	if (search.has('definition') && Number.isFinite(definition)) {
		state.definition = math.clamp(definition, 0, 1);
	}
	return state;
}

/**
 * The hours that an Auto clock loops over: late afternoon through sunset and the blue hour into
 * the night, while the moon stands high. The moon's light and the open night show the clouds as a
 * moonlit sea before the loop returns to the afternoon.
 */
export const LOOP = [16.5, 21.5] as const;

/** The wind at full movement, in metres a second: a brisk breeze that crosses the view in a time-lapse. */
const WIND_SPEED = 4;

/** The sea's pattern width at size 1, in meters: a few lumps to the view's width. */
const SEA_SIZE = 1800;
/** The cumulus towers' pattern width at size 1, in meters. */
const TOWER_SIZE = 2200;

/** The clock's state: the hour, the seconds of the cloud clock and the wind's distance. */
export interface CloudClock {
	hour: number;
	/**
	 * The sky's cloud time: the boil and the towers' growth read it, and it runs at the timelapse's
	 * speed.
	 */
	cloud: number;
	/**
	 * How far along the wind's direction the pattern has moved, in metres. The demo adds the wind's
	 * speed to it as the clock runs, so a change of speed carries the clouds on from where they are
	 * instead of moving them at once.
	 */
	drift: number;
}

/**
 * How far the clouds move, from 0 at still to 1 from a gentle wind up. The towers and the fine
 * detail keep their shapes at still, and reshape at the timelapse's own speed once the wind blows.
 * The opening wind is gentle, so its reshaping speed stays as it was.
 */
const RESHAPE_FROM = 0.15;
function reshaping(movement: number): number {
	return math.smoothstep(movement, 0, RESHAPE_FROM);
}

/**
 * Moves the clock on by `dt` real seconds. In Auto the hour runs through its loop; in Manual it
 * holds. The cloud clock runs while the timelapse plays and the Movement slider leaves still, so a
 * held sky has a flowing sea and a still Movement holds the clouds as they are. The wind carries
 * the pattern only while the clouds move.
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
	if (!state.playing) return;
	clock.cloud += seconds * reshaping(state.movement);
	if (state.moving) clock.drift += WIND_SPEED * state.movement * seconds;
}

/** The layer values that the controls set, in layer order: the sea and the towers. */
export interface CloudLayerOut {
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
		variety?: number;
		definition?: number;
		wind?: number;
		windDirection?: number;
		windOffset?: number;
		layers: readonly CloudLayerOut[];
	};
}

/** The physical sky's layered-cloud and haze settings that `clock` and `state` give, into `out`. */
export function cloudSettings(clock: CloudClock, state: CloudControls, out: CloudSkyOut): void {
	// The clouds thin as the evening cools past sunset, as heaped clouds do when the ground stops
	// heating the air under them.
	const evening = math.smoothstep(clock.hour, 18.2, 19.4);
	const thin = 1 - evening * state.growth * 0.2;
	const [sea, towers] = out.clouds.layers;
	out.altitude = state.altitude;
	out.haze = state.haze;
	out.time = clock.cloud;
	out.clouds.boil = state.growth * 2;
	out.clouds.growth = state.growth * 2;
	out.clouds.variety = state.variety;
	out.clouds.definition = state.definition;
	// The demo integrates the wind itself, so a change of its speed carries the pattern on from
	// where it is rather than moving it at once.
	out.clouds.wind = 0;
	out.clouds.windOffset = clock.drift;
	sea.coverage = math.clamp(state.cover * 1.1 * thin, 0.02, 1);
	sea.size = SEA_SIZE * state.size;
	towers.coverage = math.clamp((0.15 + state.cover * 0.5) * thin, 0, 1);
	towers.size = TOWER_SIZE * state.size;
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
	if (name === 'move') return { ...state, moving: !state.moving };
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
			return { ...state, timelapse: math.clamp(number, 1, 300) };
		case 'altitude':
			return { ...state, altitude: math.clamp(number, 1500, 6000) };
		case 'movement':
			return { ...state, movement: math.clamp(number, 0, 1) };
		case 'cover':
			return { ...state, cover: math.clamp(number, 0.05, 0.95) };
		case 'growth':
			return { ...state, growth: math.clamp(number, 0, 1) };
		case 'variety':
			return { ...state, variety: math.clamp(number, 0, 1) };
		case 'definition':
			return { ...state, definition: math.clamp(number, 0, 1) };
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
					tip: 'Hold the clouds still, or let them drift, reshape and grow again.',
					active: state.playing,
				},
			],
			slider: {
				min: 1,
				max: 300,
				step: 1,
				value: state.timelapse,
				live: false,
				marks: [
					{ at: 1, label: 'x1' },
					{ at: 60, label: 'x60' },
					{ at: 150, label: 'x150' },
					{ at: 300, label: 'x300' },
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
			tip: 'The height of the camera above the ground. Higher sees more of the sea below; at night the view rises on its own, to look down on the tops that the moon lights.',
		}),
		{
			name: 'movement',
			title: 'Movement',
			radio: false,
			buttons: [
				{
					id: 'toggle',
					name: 'move',
					label: state.moving ? 'Pause' : 'Move',
					tip: 'Hold the clouds in place while they still grow, or let the wind carry them again.',
					active: state.moving,
				},
			],
			slider: {
				min: 0,
				max: 1,
				step: 0.05,
				value: state.movement,
				live: false,
				marks: [
					{ at: 0, label: 'still' },
					{ at: 0.5, label: 'gentle' },
					{ at: 1, label: 'brisk' },
				],
				tip: 'How fast the wind carries the clouds from the view’s right to its left and how fast they reshape. At still the clouds hold the shapes they have; above it the towers grow and fade on the timelapse clock, slowly just above still and at its full speed by a light breeze.',
			},
		},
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
			tip: 'How fast the towers and the large lobes grow and fade, how fast the fine detail reshapes, and how much the clouds thin after sunset.',
		}),
		sliderGroup('variety', 'Variety', {
			min: 0,
			max: 1,
			step: 0.05,
			value: state.variety,
			marks: [
				{ at: 0, label: 'alike' },
				{ at: 1, label: 'wild' },
			],
			tip: 'How far the towers differ in size, height and timing, and how often neighbours grow together into one heaped mass. At lower values the towers stand alone and alike; higher values bring clusters that rise and merge.',
		}),
		sliderGroup('definition', 'Definition', {
			min: 0,
			max: 1,
			step: 0.05,
			value: state.definition,
			marks: [
				{ at: 0, label: 'soft' },
				{ at: 1, label: 'crisp' },
			],
			tip: 'How solid the clouds look. Soft keeps a blurry edge that sprays as the detail moves; crisp draws the solid, defined cauliflower heads.',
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
