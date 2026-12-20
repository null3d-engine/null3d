import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { CustomShader } from '../shared/images';
import { type DeviceShaderSet, ShaderLoadError } from './device-shaders';
import { JoinedBuilds } from './effect-join';

/** The longest wait for the joiner's tries, which a busy machine can stretch, and for a test of them. */
const ANSWER_LIMIT_MS = 20_000;
const TEST_LIMIT_MS = 30_000;

describe('JoinedBuilds', () => {
	const warn = spyOn(console, 'warn').mockImplementation(() => {});
	afterEach(() => warn.mockClear());

	it('sends a failed build back to separate passes, and warns', () => {
		const joins = new JoinedBuilds(new Map());
		const heard: number[] = [];
		joins.onFailed = (template) => heard.push(template);
		joins.failed(70, new Error('its link failed'));
		expect(heard).toEqual([70]);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0]?.[0])).toContain('its link failed');
	});

	it('says once for each cause that effects still draw when their shaders did not load', () => {
		const joins = new JoinedBuilds(new Map());
		const heard: number[] = [];
		joins.onFailed = (template) => heard.push(template);
		for (const template of [73, 74])
			joins.failed(template, new ShaderLoadError(undefined, 'no network'));
		joins.failed(75, new ShaderLoadError(undefined, '404 Not Found'));
		expect(heard).toEqual([73, 74, 75]);
		expect(warn.mock.calls.map(([message]) => String(message))).toEqual(
			['no network', '404 Not Found'].map(
				(cause) =>
					`null3D: the shaders that join custom effects did not load, so those effects draw one pass each: ${cause}`,
			),
		);
	});

	/** Joined builds whose joiner loads with `load`, and a call that asks for a group's shader. */
	function asking(load: () => Promise<typeof import('./effect-joiner')>) {
		const joins = new JoinedBuilds(new Map(), load, [1, 1, undefined]);
		const group: CustomShader = {
			kind: 'effectGroup',
			variants: {},
			locations: [],
			textures: 0,
			members: [],
		};
		const set = { shaders: {}, ready: () => true } as unknown as DeviceShaderSet;
		return () => joins.ready(group, set, 'wgsl');
	}

	/** Asks again, as the backends do, until the answer is not "wait" or the time limit passes. */
	async function answerOf(ask: () => boolean): Promise<boolean> {
		const end = performance.now() + ANSWER_LIMIT_MS;
		while (!ask()) {
			if (performance.now() > end) return false;
			await Bun.sleep(1);
		}
		return true;
	}

	it(
		'stops waiting for a joiner that never loads, after a few tries',
		async () => {
			let loads = 0;
			const ask = asking(() => {
				loads++;
				return Promise.reject(new Error('404 Not Found'));
			});
			expect(ask()).toBe(false);
			expect(ask()).toBe(false);
			expect(loads).toBe(1);
			await expect(answerOf(ask)).rejects.toThrow(ShaderLoadError);
			for (let poll = 0; poll < 3; poll++) expect(ask).toThrow(ShaderLoadError);
			expect(ask).toThrow('could not download the code that joins custom effects: 404 Not Found');
			expect(loads).toBe(3);
		},
		TEST_LIMIT_MS,
	);

	it(
		'joins once a later try loads the joiner',
		async () => {
			let loads = 0;
			const ask = asking(() =>
				loads++ === 0
					? Promise.reject(new Error('no network'))
					: Promise.resolve({ joinShaders: () => ({}) } as never),
			);
			expect(ask()).toBe(false);
			expect(await answerOf(ask)).toBe(true);
			expect(loads).toBe(2);
		},
		TEST_LIMIT_MS,
	);

	it('sends shaders that a device without background compiles keeps apart back, and says why once', () => {
		const joins = new JoinedBuilds(new Map());
		const heard: number[] = [];
		joins.onFailed = (template) => heard.push(template);
		joins.keptApart(71);
		joins.keptApart(72);
		expect(heard).toEqual([71, 72]);
		expect(warn).toHaveBeenCalledTimes(1);
		const message = String(warn.mock.calls[0]?.[0]);
		expect(message).toContain('before the first frame');
		expect(message).not.toContain('failed');
	});
});
