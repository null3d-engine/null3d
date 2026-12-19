import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { ShaderLoadError } from './device-shaders';
import { JoinedBuilds } from './effect-join';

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
