import { describe, expect, it } from 'bun:test';
import {
	applyCloudControl,
	type CloudClock,
	type CloudSkyOut,
	cloudPanel,
	cloudSettings,
	LOOP,
	START,
	startState,
	tick,
} from './panel';

/** An out object with the sea and the towers, and clear values. */
function skyOut(): CloudSkyOut {
	return {
		altitude: 0,
		haze: 0,
		time: 0,
		clouds: {
			boil: 0,
			growth: 0,
			layers: [
				{ coverage: 0, size: 0 },
				{ coverage: 0, size: 0 },
			],
		},
	};
}

describe('the sea of cloud panel', () => {
	it('sets each slider from its posted string and keeps it in range', () => {
		expect(applyCloudControl(START, 'altitude', '9000').altitude).toBe(6000);
		expect(applyCloudControl(START, 'altitude', '0').altitude).toBe(1500);
		expect(applyCloudControl(START, 'cover', '0').cover).toBe(0.05);
		expect(applyCloudControl(START, 'hour', '25').hour).toBe(1);
		expect(applyCloudControl(START, 'size', '0').size).toBe(0.4);
		expect(applyCloudControl(START, 'variety', '2').variety).toBe(1);
		expect(applyCloudControl(START, 'haze', '2.5').haze).toBe(2.5);
		expect(applyCloudControl(START, 'timelapse', '0').timelapse).toBe(1);
		expect(applyCloudControl(START, 'timelapse', '900').timelapse).toBe(300);
	});

	it('makes larger clouds with a larger pattern', () => {
		const out = skyOut();
		cloudSettings({ hour: 17, cloud: 0, drift: 0 }, { ...START, size: 0.5, haze: 3 }, out);
		expect(out.haze).toBe(3);
		const small = out.clouds.layers[0].size;
		const smallTowers = out.clouds.layers[1].size;
		cloudSettings({ hour: 17, cloud: 0, drift: 0 }, { ...START, size: 2 }, out);
		expect(out.clouds.layers[0].size).toBeGreaterThan(small);
		expect(out.clouds.layers[1].size).toBeGreaterThan(smallTowers);
		expect(out.haze).toBe(START.haze);
	});

	it('passes the camera height, the cloud time and the growth on', () => {
		const out = skyOut();
		cloudSettings(
			{ hour: 17, cloud: 900, drift: 0 },
			{ ...START, altitude: 4200, growth: 0.5 },
			out,
		);
		expect(out.altitude).toBe(4200);
		expect(out.time).toBe(900);
		expect(out.clouds.growth).toBe(1);
		expect(out.clouds.boil).toBe(1);
		expect(out.clouds.variety).toBe(START.variety);
	});

	it('toggles play, switches the hour between Auto and Manual, and ignores other messages', () => {
		expect(applyCloudControl(START, 'play', 'toggle').playing).toBe(!START.playing);
		expect(applyCloudControl(START, 'hour', 'Manual')).toEqual({ ...START, auto: false });
		expect(applyCloudControl({ ...START, auto: false }, 'hour', 'auto')).toEqual({
			...START,
			auto: true,
		});
		expect(applyCloudControl(START, 'camera', 'Auto')).toBe(START);
		expect(applyCloudControl(START, 'movement', '2').movement).toBe(1);
		expect(applyCloudControl(START, 'move', 'toggle').moving).toBe(!START.moving);
		expect(applyCloudControl(START, 'wind', 'fast')).toBe(START);
	});

	it('puts the play button on the timelapse and the hour flow on the time of day', () => {
		const paused = { ...START, playing: false, auto: false };
		const groups = cloudPanel(paused);
		expect(groups[0]?.title).toBe('Time of day');
		expect(groups[0]?.radio).toBe(true);
		expect(groups[0]?.buttons.map((button) => button.label)).toEqual(['Auto', 'Manual']);
		expect(groups[0]?.buttons.map((button) => button.active)).toEqual([false, true]);
		expect(groups[0]?.slider?.live).toBe(false);
		expect(groups[1]?.title).toBe('Timelapse');
		expect(groups[1]?.buttons[0]?.label).toBe('Play');
		expect(groups[1]?.slider?.value).toBe(START.timelapse);
		expect(groups[1]?.slider?.min).toBe(1);
		expect(groups[1]?.slider?.max).toBe(300);
	});
});

describe("the demo's opening state", () => {
	it('takes an hour, a held or moving clock and a cloud style from the address', () => {
		expect(startState(new URLSearchParams(''))).toEqual(START);
		const held = startState(new URLSearchParams('hour=21.5&auto=off&definition=0'));
		expect(held.hour).toBe(21.5);
		expect(held.auto).toBe(false);
		expect(held.definition).toBe(0);
		expect(startState(new URLSearchParams('hour=18')).auto).toBe(true);
	});
});

describe('the timelapse clock', () => {
	it('loops the evening and the night, and holds the hour in Manual', () => {
		const clock: CloudClock = { hour: LOOP[1] - 0.01, cloud: 0, drift: 0 };
		tick(clock, { ...START, auto: true }, 1);
		expect(clock.hour).toBeGreaterThanOrEqual(LOOP[0]);
		expect(clock.hour).toBeLessThan(LOOP[0] + 0.1);
		clock.hour = 18.5;
		tick(clock, { ...START, auto: false }, 1);
		expect(clock.hour).toBe(18.5);
	});

	it('runs on from an hour set past the loop, through midnight, into the loop', () => {
		const clock: CloudClock = { hour: 22, cloud: 0, drift: 0 };
		tick(clock, { ...START, auto: true }, 1);
		expect(clock.hour).toBeGreaterThan(22);
		clock.hour = 23.99;
		tick(clock, { ...START, auto: true }, 1);
		expect(clock.hour).toBeLessThan(0.1);
		clock.hour = LOOP[0] - 0.01;
		tick(clock, { ...START, auto: true }, 1);
		expect(clock.hour).toBeGreaterThan(LOOP[0]);
	});

	it('keeps the clouds flowing when the hour holds, and stops them on pause', () => {
		const manual: CloudClock = { hour: 18.5, cloud: 0, drift: 0 };
		tick(manual, { ...START, auto: false }, 1);
		expect(manual.hour).toBe(18.5);
		expect(manual.cloud).toBeGreaterThan(0);
		const paused: CloudClock = { hour: 18.5, cloud: 40, drift: 0 };
		tick(paused, { ...START, auto: true, playing: false }, 1);
		expect(paused.hour).toBeGreaterThan(18.5);
		expect(paused.cloud).toBe(40);
	});

	it('carries the cloud clock by the timelapse, and the wind by the movement', () => {
		const clock: CloudClock = { hour: 17, cloud: 0, drift: 0 };
		tick(clock, { ...START, movement: 0 }, 1);
		expect(clock.cloud).toBe(0);
		expect(clock.drift).toBe(0);
		const moving = { ...START, movement: 1 };
		tick(clock, moving, 1);
		expect(clock.cloud).toBeGreaterThan(0);
		expect(clock.drift).toBeGreaterThan(0);
		const out = skyOut();
		cloudSettings(clock, moving, out);
		const time = out.time;
		expect(time).toBe(clock.cloud);
		expect(out.clouds.wind).toBe(0);
		expect(out.clouds.windOffset).toBe(clock.drift);
		cloudSettings(clock, { ...START, moving: false }, out);
		expect(out.clouds.windOffset).toBe(clock.drift);
		expect(out.time).toBe(time);
	});

	it('holds the clouds as they are when the movement is still, while the hour still runs', () => {
		const clock: CloudClock = { hour: 18.5, cloud: 40, drift: 12 };
		tick(clock, { ...START, movement: 0, auto: true }, 1);
		expect(clock.cloud).toBe(40);
		expect(clock.drift).toBe(12);
		expect(clock.hour).toBeGreaterThan(18.5);
	});

	it('reshapes the clouds at the timelapse speed from a gentle wind up', () => {
		const gentle: CloudClock = { hour: 17, cloud: 0, drift: 0 };
		tick(gentle, { ...START, movement: 0.5, timelapse: 60 }, 1);
		expect(gentle.cloud).toBe(60);
		const faint: CloudClock = { hour: 17, cloud: 0, drift: 0 };
		tick(faint, { ...START, movement: 0.05, timelapse: 60 }, 1);
		expect(faint.cloud).toBeGreaterThan(0);
		expect(faint.cloud).toBeLessThan(60);
	});

	it('carries the clouds on when the movement changes, instead of moving them at once', () => {
		const clock: CloudClock = { hour: 17, cloud: 0, drift: 0 };
		tick(clock, { ...START, movement: 1 }, 1);
		const carried = clock.drift;
		expect(carried).toBeGreaterThan(0);
		const out = skyOut();
		cloudSettings(clock, { ...START, movement: 0 }, out);
		expect(out.clouds.windOffset).toBe(carried);
		expect(out.clouds.wind).toBe(0);
	});

	it('thins the sea and the towers after sunset when the clouds grow', () => {
		const out = skyOut();
		cloudSettings({ hour: 17, cloud: 0, drift: 0 }, START, out);
		const afternoon = out.clouds.layers.map((layer) => layer.coverage);
		cloudSettings({ hour: 19.4, cloud: 0, drift: 0 }, START, out);
		for (const [index, before] of afternoon.entries())
			expect(out.clouds.layers[index]?.coverage).toBeLessThan(before);
		cloudSettings({ hour: 19.4, cloud: 0, drift: 0 }, { ...START, growth: 0 }, out);
		expect(out.clouds.layers[0].coverage).toBe(START.cover * 1.1);
	});
});
