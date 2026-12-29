// The live link between a sketch's quality and an add-on's features: a feature's settings follow the
// preset, the GPU path and the frame-budget governor, its budget joins the sketch's budgets, and its
// figures name its values and its budget. The feature here is a small one with no frame work, which
// keeps the test to the link itself.
import { beforeEach, describe, expect, it } from 'bun:test';
import { setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES } from '../errors/fixes';
import { presetSettings, type QualityPreset, type QualitySettings } from '../quality/presets';
import type { FeatureStatsMessage } from '../shared/feature-stats';
import { SketchQuality } from '../sketch/quality';
import { activateAddonDebugView, hasAddonDebugView } from './addon-debug-views';
import { FeatureHost, type FeatureHostOptions } from './feature-host';
import { defineFeature, type FeatureDescription, type FeatureStats } from './features';
import { AddonNamespaces } from './namespaces';

// The page sets the table of fixes that ends each error's message before it can raise an error.
beforeEach(() => setErrorFixes(ERROR_FIXES));

/** A sketch's quality API on `preset`, with no page options. */
function qualityOn(preset: QualityPreset = 'medium'): SketchQuality {
	return new SketchQuality(
		{ preset, settings: presetSettings(preset), options: {}, highest: 'ultra' },
		() => {},
		async () => {},
		() => 1,
	);
}

/** Moves the sketch's budgets to the governor's step `level`, as the frame loop does. */
function stepTo(quality: SketchQuality, level: number): void {
	quality.budgets.follow(level, (error) => {
		throw error;
	});
}

/** Tells the sketch's change handlers of a change, as the frame loop does. */
function notify(quality: SketchQuality): void {
	for (const handler of quality.handlers) handler(quality);
}

/** A feature host for one add-on, on a namespace registry of the test's own. */
function hostOn(
	options: Omit<FeatureHostOptions, 'namespace' | 'namespaces'>,
	addon = 'test',
): FeatureHost {
	const namespaces = new AddonNamespaces();
	const namespace = namespaces.claim({ name: addon, package: `@test/${addon}` });
	return new FeatureHost({ ...options, namespace, namespaces });
}

/** Two feature hosts of different add-ons, which share one namespace registry. */
function twoHosts(quality = qualityOn()): { water: FeatureHost; terrain: FeatureHost } {
	const namespaces = new AddonNamespaces();
	return {
		water: new FeatureHost({
			quality,
			tier: 'webgpu',
			namespace: namespaces.claim({ name: 'water', package: '@test/water' }),
			namespaces,
		}),
		terrain: new FeatureHost({
			quality,
			tier: 'webgpu',
			namespace: namespaces.claim({ name: 'terrain', package: '@test/terrain' }),
			namespaces,
		}),
	};
}

/** A feature whose setting falls with the governor's scale, and whose cadence doubles. */
function glow(overrides: Partial<FeatureDescription> = {}): FeatureDescription {
	return defineFeature({
		name: 'glow',
		settings: {
			samples: { presets: [0, 22, 43, 71], values: [0, 16, 22, 43, 71], governor: 'scale' },
			cadence: {
				presets: [1, 1, 2, 4],
				webgl2: [1, 1, 1, 2],
				values: { min: 1, max: 16, whole: true },
				governor: 'double',
			},
		},
		budget: { presets: [2, 4, 8, 12], min: 0 },
		memory: () => 1024 * 1024,
		...overrides,
	});
}

describe('the preset rows of an add-on feature', () => {
	it('gives each preset and GPU path its own value', async () => {
		const quality = qualityOn('medium');
		const host = hostOn({ quality, tier: 'webgpu' });
		const feature = host.add(glow());
		expect(feature.settings.samples).toBe(22);
		expect(feature.settings.cadence).toBe(1);
		await quality.setPreset('ultra');
		notify(quality);
		expect(feature.settings.samples).toBe(71);
		expect(feature.settings.cadence).toBe(4);
		host.destroy();
	});

	it('takes the WebGL2 column where a row gives one', () => {
		const host = hostOn({ quality: qualityOn('ultra'), tier: 'webgl2' });
		const feature = host.add(glow());
		expect(feature.settings.cadence).toBe(2);
		host.destroy();
	});

	it('calls the quality callback with the feature’s own values and budget', async () => {
		const quality = qualityOn('high');
		const seen: { preset: QualityPreset; settings: Readonly<QualitySettings>; samples: unknown }[] =
			[];
		const host = hostOn({ quality, tier: 'webgpu' });
		host.add(
			glow({
				quality: (preset, settings, feature) => {
					seen.push({ preset, settings, samples: feature.settings.samples });
				},
			}),
		);
		expect(seen.length).toBe(1);
		expect(seen[0]?.preset).toBe('high');
		expect(seen[0]?.settings).toBe(quality.settings as Readonly<QualitySettings>);
		expect(seen[0]?.samples).toBe(43);
		await quality.setPreset('low');
		notify(quality);
		expect(seen.at(-1)?.preset).toBe('low');
		expect(seen.at(-1)?.samples).toBe(0);
		host.destroy();
	});

	it('takes a heavier preset’s values while the engine builds it ahead, and its budget stays', () => {
		const quality = qualityOn('low');
		const seen: QualityPreset[] = [];
		const host = hostOn({ quality, tier: 'webgpu' });
		const feature = host.add(glow({ quality: (preset) => seen.push(preset) }));
		expect([feature.settings.samples, feature.budgetMs]).toEqual([0, 2]);
		quality.buildAhead('high');
		expect([feature.settings.samples, feature.budgetMs]).toEqual([43, 2]);
		quality.buildAhead(undefined);
		expect([feature.settings.samples, feature.budgetMs]).toEqual([0, 2]);
		expect(seen).toEqual(['low', 'high', 'low']);
		// A host that stopped follows the builds no more.
		host.destroy();
		quality.buildAhead('high');
		expect(seen).toEqual(['low', 'high', 'low']);
	});

	it('follows each step of the preset check at once, with no frame to tell the handlers', async () => {
		const quality = qualityOn('low');
		const host = hostOn({ quality, tier: 'webgpu' });
		const feature = host.add(glow());
		await quality.step(undefined, 'medium');
		expect([feature.settings.samples, feature.budgetMs]).toEqual([22, 4]);
		host.destroy();
	});

	it('refuses a row that the engine cannot read', () => {
		expect(() =>
			defineFeature({
				name: 'a',
				settings: { s: { presets: [true, true, true] as never, values: 'flag' } },
			}),
		).toThrow(/E1223/);
		expect(() =>
			defineFeature({
				name: 'a',
				settings: { s: { presets: [1, 2, 3, 4], values: { min: 0, max: 2 } } },
			}),
		).toThrow(/E1223/);
		expect(() =>
			defineFeature({
				name: 'a',
				settings: { s: { presets: [true, true, true, true], values: 'flag', governor: 'scale' } },
			}),
		).toThrow(/budget/);
		expect(() => defineFeature({ name: 'a', budget: { presets: [0, 1, 1, 1] } })).toThrow(/E1223/);
		expect(() => defineFeature({ name: 'a', budget: { presets: [1, 1, 1, 1], min: 2 } })).toThrow(
			/E1223/,
		);
	});
});

describe('the governor’s steps reaching an add-on feature', () => {
	it('registers the budget on each preset and follows the budget scale', async () => {
		const quality = qualityOn('medium');
		const host = hostOn({ quality, tier: 'webgpu' });
		const feature = host.add(glow());
		expect(feature.budgetScale).toBe(1);
		expect(feature.budgetMs).toBe(4);
		// One step of the budgets' scale is a quarter less, so a setting that scales falls to
		// three quarters, and an interval doubles.
		stepTo(quality, 1);
		expect(feature.budgetScale).toBe(0.75);
		expect(feature.budgetMs).toBe(3);
		expect(feature.settings.samples).toBe(17);
		expect(feature.settings.cadence).toBe(2);
		stepTo(quality, 2);
		expect(feature.settings.samples).toBe(11);
		expect(feature.settings.cadence).toBe(4);
		// A new preset gives the budget its own time there, and the settings their values.
		await quality.setPreset('ultra');
		notify(quality);
		expect(feature.stats.budgetMs).toBe(12);
		expect(feature.stats.allowedMs).toBe(6);
		expect(feature.settings.samples).toBe(36);
		host.destroy();
	});

	it('keeps a setting inside the highest value of its range', () => {
		const quality = qualityOn('ultra');
		const host = hostOn({ quality, tier: 'webgpu' });
		const feature = host.add(glow());
		stepTo(quality, 4);
		expect(feature.settings.cadence).toBe(16);
		host.destroy();
	});

	it('stops the steps when the host is destroyed', () => {
		const quality = qualityOn('medium');
		const host = hostOn({ quality, tier: 'webgpu' });
		const feature = host.add(glow());
		host.destroy();
		expect(quality.budgets.steps).toBe(0);
		expect(feature.settings.samples).toBe(22);
	});
});

describe('the figures of an add-on feature', () => {
	it('names its values, its budget and its memory, with one GPU scope', () => {
		const quality = qualityOn('medium');
		const reported: FeatureStatsMessage[] = [];
		const host = hostOn({
			quality,
			tier: 'webgpu',
			page: { post: (_name, data) => reported.push(data as FeatureStatsMessage) },
		});
		host.add(glow());
		const figures = host.stats;
		expect(figures.length).toBe(1);
		const [figure] = figures;
		expect(figure?.name).toBe('glow');
		expect(figure?.settings).toEqual({ samples: 22, cadence: 1 });
		expect(figure?.budgetMs).toBe(4);
		expect(figure?.allowedMs).toBe(4);
		expect(figure?.bytes).toBe(1024 * 1024);
		// The feature records no frame work, so the engine times none of its GPU scope.
		expect(figure?.gpuMs).toBeNull();
		expect(reported.at(-1)).toMatchObject({ addon: 'test', features: figures });
		expect(typeof reported.at(-1)?.host).toBe('string');
		host.destroy();
		expect(reported.at(-1)).toMatchObject({ addon: 'test', features: [] });
	});

	it('reports a figure that changes after the link is made when the add-on refreshes it', () => {
		const quality = qualityOn('medium');
		let bytes = 1024;
		const reported: FeatureStatsMessage[] = [];
		const host = hostOn({
			quality,
			tier: 'webgpu',
			page: { post: (_name, data) => reported.push(data as FeatureStatsMessage) },
		});
		const feature = host.add(glow({ memory: () => bytes }));
		expect(feature.stats.bytes).toBe(1024);
		bytes = 4096;
		feature.refresh();
		expect(feature.stats.bytes).toBe(4096);
		expect(reported.at(-1)?.features[0]?.bytes).toBe(4096);
		host.destroy();
	});

	it('removes a feature and gives its budget back', () => {
		const quality = qualityOn('medium');
		const host = hostOn({ quality, tier: 'webgpu' });
		const feature = host.add(glow());
		expect(quality.budgets.steps).toBe(4);
		feature.remove();
		expect(host.stats).toEqual([]);
		expect(host.get('glow')).toBeUndefined();
		expect(quality.budgets.steps).toBe(0);
		host.destroy();
	});
});

describe('names that two add-ons cannot share', () => {
	it('refuses a host for an add-on that declared no namespace', () => {
		expect(
			() =>
				new FeatureHost({
					quality: qualityOn('medium'),
					namespace: { name: 'undeclared', package: '@test/undeclared' },
					namespaces: new AddonNamespaces(),
				}),
		).toThrow(
			/E1225: FeatureHost\(\) got the add-on 'undeclared', which has no namespace in this thread\./,
		);
	});

	it('refuses a feature name that another add-on registers, and names both', () => {
		const quality = qualityOn('medium');
		const { water, terrain } = twoHosts(quality);
		water.add(glow({ name: 'waves' }));
		expect(() => terrain.add(glow({ name: 'waves' }))).toThrow(
			/E1225: FeatureHost.add\(\) got the feature 'waves' for the add-on 'terrain', which the add-on 'water' registers already\./,
		);
		// The refused feature left nothing behind in its own host or in the shared names.
		expect(terrain.get('waves')).toBeUndefined();
		expect(terrain.stats).toEqual([]);
		water.destroy();
		terrain.destroy();
	});

	it('gives each host of one add-on its own budget, so both follow the governor', () => {
		const quality = qualityOn('medium');
		const namespaces = new AddonNamespaces();
		const namespace = namespaces.claim({ name: 'water', package: '@test/water' });
		const first = new FeatureHost({ quality, tier: 'webgpu', namespace, namespaces });
		const second = new FeatureHost({ quality, tier: 'webgpu', namespace, namespaces });
		const one = first.add(glow({ name: 'water' }));
		const two = second.add(glow({ name: 'water' }));
		stepTo(quality, 2);
		expect([one.budgetScale, two.budgetScale]).toEqual([0.5, 0.5]);
		expect([one.settings.cadence, two.settings.cadence]).toEqual([4, 4]);
		two.remove();
		stepTo(quality, 3);
		expect(one.budgetScale).toBe(0.25);
		expect(one.settings.cadence).toBe(8);
		expect(one.budgetMs).toBe(1);
		first.destroy();
		second.destroy();
	});

	it('restores the first host’s debug view when the second host lets its view go', () => {
		const quality = qualityOn('medium');
		const namespaces = new AddonNamespaces();
		const namespace = namespaces.claim({ name: 'water', package: '@test/water' });
		const first = new FeatureHost({ quality, tier: 'webgpu', namespace, namespaces });
		const second = new FeatureHost({ quality, tier: 'webgpu', namespace, namespaces });
		const firstCalls: boolean[] = [];
		const secondCalls: boolean[] = [];
		first.add(
			glow({
				name: 'water',
				debugViews: [{ name: 'test-water-restore', set: (active) => firstCalls.push(active) }],
			}),
		);
		second.add(
			glow({
				name: 'water',
				debugViews: [{ name: 'test-water-restore', set: (active) => secondCalls.push(active) }],
			}),
		);
		try {
			expect(activateAddonDebugView('test-water-restore')).toBe(true);
			expect(secondCalls).toEqual([true]);
			second.remove('water');
			expect(secondCalls).toEqual([true, false]);
			expect(firstCalls).toEqual([true]);
			expect(hasAddonDebugView('test-water-restore')).toBe(true);
			activateAddonDebugView(undefined);
			expect(firstCalls).toEqual([true, false]);
		} finally {
			activateAddonDebugView(undefined);
			first.destroy();
			second.destroy();
		}
	});

	it('keeps the debug view of a second host of one add-on when the first lets its view go', () => {
		const quality = qualityOn('medium');
		const namespaces = new AddonNamespaces();
		const namespace = namespaces.claim({ name: 'water', package: '@test/water' });
		const first = new FeatureHost({ quality, tier: 'webgpu', namespace, namespaces });
		const second = new FeatureHost({ quality, tier: 'webgpu', namespace, namespaces });
		const view = [{ name: 'test-water-bounds', set: () => {} }];
		first.add(glow({ name: 'water', debugViews: view }));
		second.add(glow({ name: 'water', debugViews: view }));
		first.remove('water');
		expect(hasAddonDebugView('test-water-bounds')).toBe(true);
		second.remove('water');
		expect(hasAddonDebugView('test-water-bounds')).toBe(false);
		first.destroy();
		second.destroy();
	});

	it('lets one add-on add the same feature name to two hosts, and keeps the name until both let it go', () => {
		const quality = qualityOn('medium');
		const namespaces = new AddonNamespaces();
		const namespace = namespaces.claim({ name: 'water', package: '@test/water' });
		const terrain = new FeatureHost({
			quality,
			tier: 'webgpu',
			namespace: namespaces.claim({ name: 'terrain', package: '@test/terrain' }),
			namespaces,
		});
		const first = new FeatureHost({ quality, tier: 'webgpu', namespace, namespaces });
		const second = new FeatureHost({ quality, tier: 'webgpu', namespace, namespaces });
		const one = first.add(glow({ name: 'water' }));
		const two = second.add(glow({ name: 'water' }));
		expect([one.name, two.name]).toEqual(['water', 'water']);
		expect(() => terrain.add(glow({ name: 'water' }))).toThrow(/E1225/);
		second.remove('water');
		expect(() => terrain.add(glow({ name: 'water' }))).toThrow(/E1225/);
		first.remove('water');
		expect(terrain.add(glow({ name: 'water' })).name).toBe('water');
		first.destroy();
		second.destroy();
		terrain.destroy();
	});

	it('refuses an output name that another add-on publishes', () => {
		const { water, terrain } = twoHosts();
		water.add(glow({ name: 'waves', outputs: { spray: { default: 'black' } } }));
		expect(() =>
			terrain.add(glow({ name: 'rock', outputs: { spray: { default: 'white' } } })),
		).toThrow(
			/E1225: .*got the output 'spray' for the add-on 'terrain', which the add-on 'water' publishes already\./,
		);
		terrain.destroy();
		water.destroy();
	});

	it('refuses a lighting slot that another add-on provides', () => {
		const { water, terrain } = twoHosts();
		water.add(glow({ name: 'waves', provides: ['sky'] }));
		expect(() => terrain.add(glow({ name: 'rock', provides: ['sky'] }))).toThrow(
			/E1225: .*got the slot 'sky' for the add-on 'terrain', which the add-on 'water' provides already\./,
		);
		terrain.destroy();
		water.destroy();
	});

	it('gives a removed feature’s names to another add-on', () => {
		const { water, terrain } = twoHosts();
		const waves = water.add(glow({ name: 'waves' }));
		expect(() => terrain.add(glow({ name: 'waves' }))).toThrow(/E1225/);
		waves.remove();
		expect(terrain.add(glow({ name: 'waves' })).name).toBe('waves');
		terrain.destroy();
		water.destroy();
	});

	it('gives each add-on’s features their own budgets', () => {
		const quality = qualityOn('medium');
		const { water, terrain } = twoHosts(quality);
		const waves = water.add(glow({ name: 'waves' }));
		const rock = terrain.add(glow({ name: 'rock' }));
		// One governor step reaches the budgets of both add-ons.
		stepTo(quality, 1);
		expect(waves.budgetScale).toBe(0.75);
		expect(rock.budgetScale).toBe(0.75);
		rock.remove();
		expect(waves.budgetScale).toBe(0.75);
		expect(quality.budgets.steps).toBe(4);
		terrain.destroy();
		water.destroy();
	});
});

describe('the debug views that features add', () => {
	it('starts a view when the page or the sketch picks it, and stops it when another replaces it', () => {
		const host = hostOn({ quality: qualityOn() });
		const calls: boolean[] = [];
		host.add(
			glow({
				name: 'terrain',
				debugViews: [{ name: 'test-terrain-blocks', set: (active) => calls.push(active) }],
			}),
		);
		expect(hasAddonDebugView('test-terrain-blocks')).toBe(true);
		expect(activateAddonDebugView('test-terrain-blocks')).toBe(true);
		expect(calls).toEqual([true]);
		expect(activateAddonDebugView('lit')).toBe(false);
		expect(calls).toEqual([true, false]);
		expect(activateAddonDebugView(undefined)).toBe(true);
		host.destroy();
		expect(hasAddonDebugView('test-terrain-blocks')).toBe(false);
	});

	it('starts a view that the page asked for before the feature registered it', () => {
		const host = hostOn({ quality: qualityOn() });
		expect(activateAddonDebugView('test-late')).toBe(false);
		const calls: boolean[] = [];
		host.add(
			glow({
				name: 'terrain',
				debugViews: [{ name: 'test-late', set: (active) => calls.push(active) }],
			}),
		);
		expect(calls).toEqual([true]);
		host.destroy();
		activateAddonDebugView(undefined);
	});

	it('refuses a view name that another add-on adds, and a name of the engine’s own', () => {
		const { water, terrain } = twoHosts();
		const view = (name: string) => [{ name, set: () => {} }];
		water.add(glow({ name: 'waves', debugViews: view('test-blocks') }));
		expect(() => terrain.add(glow({ name: 'rock', debugViews: view('test-blocks') }))).toThrow(
			/E1225/,
		);
		expect(() => terrain.add(glow({ name: 'rock', debugViews: view('levels') }))).toThrow(/E1223/);
		terrain.destroy();
		water.destroy();
	});
});
