import { describe, expect, it } from 'bun:test';
import {
	applyCloudControl,
	type CloudClock,
	type CloudSkyOut,
	cloudPanel,
	cloudSettings,
	LOOP,
	START,
	tick,
} from './panel';

/** An out object with the three volumetric layers and clear values. */
function skyOut(): CloudSkyOut {
	return {
		altitude: 0,
		haze: 0,
		time: 0,
		clouds: {
			boil: 0,
			growth: 0,
			layers: [
				{ thickness: 0, coverage: 0, size: 0 },
				{ thickness: 0, coverage: 0, size: 0 },
				{ thickness: 0, coverage: 0, size: 0 },
			],
		},
	};
}

describe('the sea of cloud panel', () => {
	it('sets each slider from its posted string and keeps it in range', () => {
		expect(applyCloudControl(START, 'altitude', '9000').altitude).toBe(6000);
		expect(applyCloudControl(START, 'altitude', '0').altitude).toBe(1500);
		expect(applyCloudControl(START, 'seaDepth', '9000').seaDepth).toBe(1200);
		expect(applyCloudControl(START, 'seaDepth', '9').seaDepth).toBe(200);
		expect(applyCloudControl(START, 'towerDepth', '0').towerDepth).toBe(300);
		expect(applyCloudControl(START, 'stormDepth', '5000').stormDepth).toBe(2000);
		expect(applyCloudControl(START, 'cover', '0').cover).toBe(0.05);
		expect(applyCloudControl(START, 'hour', '25').hour).toBe(1);
		expect(applyCloudControl(START, 'size', '0').size).toBe(0.4);
		expect(applyCloudControl(START, 'haze', '2.5').haze).toBe(2.5);
	});

	it('sets each layer its own depth, and makes larger clouds with a larger pattern', () => {
		const out = skyOut();
		cloudSettings(
			{ hour: 17, cloud: 0 },
			{ ...START, seaDepth: 900, towerDepth: 1200, stormDepth: 1600, size: 0.5, haze: 3 },
			out,
		);
		expect(out.clouds.layers.map((layer) => layer.thickness)).toEqual([900, 1200, 1600]);
		const small = out.clouds.layers[0].size;
		const smallTowers = out.clouds.layers[1].size;
		cloudSettings({ hour: 17, cloud: 0 }, { ...START, size: 2 }, out);
		expect(out.clouds.layers[0].size).toBeGreaterThan(small);
		expect(out.clouds.layers[1].size).toBeGreaterThan(smallTowers);
		expect(out.haze).toBe(START.haze);
	});

	it('passes the camera height, the cloud time and the growth on', () => {
		const out = skyOut();
		cloudSettings({ hour: 17, cloud: 900 }, { ...START, altitude: 4200, growth: 0.5 }, out);
		expect(out.altitude).toBe(4200);
		expect(out.time).toBe(900);
		expect(out.clouds.growth).toBe(1);
		expect(out.clouds.boil).toBe(1);
	});

	it('toggles play and ignores messages for other groups', () => {
		expect(applyCloudControl(START, 'play', 'toggle').playing).toBe(!START.playing);
		expect(applyCloudControl(START, 'camera', 'Auto')).toBe(START);
		expect(applyCloudControl(START, 'wind', 'fast')).toBe(START);
	});

	it('shows the play button as the clock stands', () => {
		const paused = { ...START, playing: false };
		const button = cloudPanel(paused)[0]?.buttons[0];
		expect(button?.label).toBe('Play');
		expect(cloudPanel(paused)[0]?.slider?.live).toBe(false);
	});
});

describe('the timelapse clock', () => {
	it('loops the evening and stands still while paused', () => {
		const clock: CloudClock = { hour: LOOP[1] - 0.01, cloud: 0 };
		tick(clock, START, 1);
		expect(clock.hour).toBeGreaterThanOrEqual(LOOP[0]);
		expect(clock.hour).toBeLessThan(LOOP[0] + 0.1);
		const held = { ...clock };
		tick(clock, { ...START, playing: false }, 1);
		expect(clock).toEqual(held);
	});

	it('runs on from an hour set past the evening, through midnight, into the loop', () => {
		const clock: CloudClock = { hour: 21, cloud: 0 };
		tick(clock, START, 1);
		expect(clock.hour).toBeGreaterThan(21);
		clock.hour = 23.99;
		tick(clock, START, 1);
		expect(clock.hour).toBeLessThan(0.1);
		clock.hour = LOOP[0] - 0.01;
		tick(clock, START, 1);
		expect(clock.hour).toBeGreaterThan(LOOP[0]);
	});

	it('carries the cloud clock by the wind alone, and a change of speed never jumps it', () => {
		const clock: CloudClock = { hour: 17, cloud: 0 };
		tick(clock, { ...START, wind: 0 }, 1);
		expect(clock.cloud).toBe(0);
		tick(clock, { ...START, wind: 2 }, 1);
		expect(clock.cloud).toBeGreaterThan(0);
		const out = skyOut();
		cloudSettings(clock, START, out);
		const time = out.time;
		expect(time).toBe(clock.cloud);
		cloudSettings(clock, { ...START, wind: 3 }, out);
		expect(out.time).toBe(time);
	});

	it('thins the sea, the towers and the storms after sunset when the clouds grow', () => {
		const out = skyOut();
		cloudSettings({ hour: 17, cloud: 0 }, START, out);
		const afternoon = out.clouds.layers.map((layer) => layer.coverage);
		cloudSettings({ hour: 19.4, cloud: 0 }, START, out);
		for (const [index, before] of afternoon.slice(0, 3).entries())
			expect(out.clouds.layers[index]?.coverage).toBeLessThan(before);
		cloudSettings({ hour: 19.4, cloud: 0 }, { ...START, growth: 0 }, out);
		expect(out.clouds.layers[0].coverage).toBe(START.cover);
	});
});
