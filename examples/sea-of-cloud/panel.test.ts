import { describe, expect, it } from 'bun:test';
import {
	applyCloudControl,
	type CloudClock,
	cloudPanel,
	cloudSettings,
	LOOP,
	START,
	tick,
} from './panel';

describe('the sea of cloud panel', () => {
	it('sets each slider from its posted string and keeps it in range', () => {
		expect(applyCloudControl(START, 'wind', '2.5').wind).toBe(2.5);
		expect(applyCloudControl(START, 'thickness', '9').thickness).toBe(1.6);
		expect(applyCloudControl(START, 'cover', '0').cover).toBe(0.05);
		expect(applyCloudControl(START, 'hour', '25').hour).toBe(1);
		expect(applyCloudControl(START, 'size', '0').size).toBe(0.4);
		expect(applyCloudControl(START, 'haze', '2.5').haze).toBe(2.5);
	});

	it('makes larger clouds with a smaller pattern scale, and passes the haze on', () => {
		const small: { cloudScale?: number; haze?: number } = {};
		const large: { cloudScale?: number } = {};
		cloudSettings({ hour: 17, drift: 0, growth: 0 }, { ...START, size: 0.5, haze: 3 }, small);
		cloudSettings({ hour: 17, drift: 0, growth: 0 }, { ...START, size: 2 }, large);
		expect(large.cloudScale).toBeLessThan(small.cloudScale ?? 0);
		expect(small.haze).toBe(3);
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
		const clock: CloudClock = { hour: LOOP[1] - 0.01, drift: 0, growth: 0 };
		tick(clock, START, 1);
		expect(clock.hour).toBeGreaterThanOrEqual(LOOP[0]);
		expect(clock.hour).toBeLessThan(LOOP[0] + 0.1);
		const held = { ...clock };
		tick(clock, { ...START, playing: false }, 1);
		expect(clock).toEqual(held);
	});

	it('runs on from an hour set past the evening, through midnight, into the loop', () => {
		const clock: CloudClock = { hour: 21, drift: 0, growth: 0 };
		tick(clock, START, 1);
		expect(clock.hour).toBeGreaterThan(21);
		clock.hour = 23.99;
		tick(clock, START, 1);
		expect(clock.hour).toBeLessThan(0.1);
		clock.hour = LOOP[0] - 0.01;
		tick(clock, START, 1);
		expect(clock.hour).toBeGreaterThan(LOOP[0]);
	});

	it('carries the clouds by the wind alone, and keeps the speed setting fixed', () => {
		const clock: CloudClock = { hour: 17, drift: 0, growth: 0 };
		tick(clock, { ...START, wind: 0 }, 1);
		expect(clock.drift).toBe(0);
		tick(clock, { ...START, wind: 2 }, 1);
		const sky: { cloudSpeed?: number; time?: number } = {};
		cloudSettings(clock, START, sky);
		const speed = sky.cloudSpeed;
		expect(sky.time).toBe(clock.drift);
		expect(clock.drift).toBeGreaterThan(0);
		cloudSettings(clock, { ...START, wind: 3 }, sky);
		expect(sky.time).toBe(clock.drift);
		expect(sky.cloudSpeed).toBe(speed);
	});

	it('thins the clouds after sunset when they grow', () => {
		const sky: { cloudCoverage?: number } = {};
		cloudSettings({ hour: 17, drift: 0, growth: 0 }, START, sky);
		const afternoon = sky.cloudCoverage ?? 0;
		cloudSettings({ hour: 19.4, drift: 0, growth: 0 }, START, sky);
		expect(sky.cloudCoverage).toBeLessThan(afternoon);
		cloudSettings({ hour: 19.4, drift: 0, growth: 0 }, { ...START, growth: 0 }, sky);
		expect(sky.cloudCoverage).toBe(START.cover);
	});
});
