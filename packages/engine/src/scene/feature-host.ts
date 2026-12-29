// The live link between the sketch's quality and the add-on features of one add-on. Each feature's
// declared settings are resolved for the preset and the GPU path in use, its budget joins the
// sketch's budgets so that the frame-budget governor's steps reach the feature, and its figures
// travel to the page, where the stats overlay shows them beside the engine's own. The host follows a
// change of preset, of the sketch's settings and of the governor's budget scale, and calls a
// feature's quality callback whenever one of its own values changes.
//
// The code runs on the sketch's thread, where the add-on's code runs. It allocates when a value
// changes, never in a frame.

import { EngineError } from '../errors/engine-error';
import { BUILD_AHEAD, type BuildAhead, presetIndex, type QualityPreset } from '../quality/presets';
import { DEV } from '../shared/dev';
import { FEATURE_STATS_MESSAGE, type FeatureStatsMessage } from '../shared/feature-stats';
import type { Tier } from '../shared/tier';
import type { Quality, QualityBudget } from '../sketch/quality';
import { registerAddonDebugView, unregisterAddonDebugView } from './addon-debug-views';
import {
	type FeatureDescription,
	FeatureRegistry,
	type FeatureSetting,
	type FeatureStats,
	type FeatureValue,
	featureSettingValue,
	governedValue,
} from './features';
import {
	type AddonNamespace,
	type AddonNamespaces,
	addonNamespaces,
	type ExportedNames,
} from './namespaces';

/**
 * What a feature host reads, and where its figures go.
 *
 * @category api/features
 */
export interface FeatureHostOptions {
	/** The sketch's `quality`, which gives the preset, the settings and the budgets' scale. */
	readonly quality: Quality;
	/** The GPU path, which picks a setting's WebGL2 values where it gives them. */
	readonly tier?: Tier;
	/**
	 * The sketch's channel to the page, which carries the figures to the stats overlay. A host
	 * without it keeps its figures to itself.
	 */
	readonly page?: { post(type: string, data?: unknown): void };
	/**
	 * The add-on's namespace, which `declareAddonNamespace` claims as the add-on loads. Its name
	 * scopes the features' budgets, and the names that the features export are checked against
	 * every other add-on of the thread.
	 */
	readonly namespace: AddonNamespace;
	/**
	 * The thread's registry of add-on namespaces. It is the thread's own by default, which every
	 * add-on shares. Give another one only to keep a test's names to itself.
	 */
	readonly namespaces?: AddonNamespaces;
}

/** One add-on feature in a host: its resolved values and its budget's state. */
interface Hosted {
	readonly feature: FeatureDescription;
	/** The budget that the governor steps, or undefined without a declared budget. */
	budget: QualityBudget | undefined;
	/** The preset that the budget's full time was registered for. */
	preset: QualityPreset;
	/** The feature's settings, resolved for the preset, the GPU path and the budget's scale. */
	readonly settings: Record<string, FeatureValue>;
	/** What the quality callback reads, which holds the same settings object. */
	readonly quality: {
		settings: Record<string, FeatureValue>;
		budgetScale: number;
		budgetMs: number;
	};
	budgetScale: number;
	/** The figures as the overlay reads them, rebuilt when a value changes. */
	stats: FeatureStats;
	/** True once the quality callback heard of this feature's values. */
	announced: boolean;
}

/** The key of the thread's counter of feature hosts on its global object. */
const HOSTS = Symbol.for('null3d.featureHosts');

/** Returns the next host number of this thread, shared by every copy of this module. */
function nextHost(): number {
	const thread = globalThis as { [HOSTS]?: number };
	const host = (thread[HOSTS] ?? 0) + 1;
	thread[HOSTS] = host;
	return host;
}

/** The name of the budget that a feature of one host registers with the sketch's quality. */
function budgetName(addon: string, feature: string, host: number): string {
	return `feature:${addon}:${feature}:${host}`;
}

/**
 * A feature that a host registered: the values that its own code reads in each frame, and the
 * figures that the stats overlay shows.
 *
 * @category api/features
 */
export interface FeatureHandle {
	/** The feature's name. */
	readonly name: string;
	/**
	 * The feature's own settings, as the engine resolved them now. Read a value by its name in each
	 * frame: the object stays the same and its values change in place.
	 */
	readonly settings: Readonly<Record<string, FeatureValue>>;
	/** The budget's share of full quality, from 0 to 1, or 1 without a budget. */
	readonly budgetScale: number;
	/** The time in ms that the feature may take in each frame now, or 0 without a budget. */
	readonly budgetMs: number;
	/** The feature's figures, as the stats overlay shows them. */
	readonly stats: FeatureStats;
	/**
	 * Reads the feature's figures afresh and sends them to the stats overlay. Call it when a figure
	 * changes outside the engine's own changes of quality, such as the memory that the feature's
	 * `memory` callback reports. It allocates, so call it between frames, never in a frame.
	 */
	refresh(): void;
	/** Removes the feature and its budget. It does not call the feature's `destroy`. */
	remove(): void;
}

/**
 * One add-on's features, kept in step with the sketch's quality. `add` registers a feature, resolves
 * its settings for the preset and the GPU path in use, and registers its budget with the sketch's
 * budgets, so that the frame-budget governor's steps reach it. The host calls the feature's `quality`
 * callback when a value changes, and reports the features' figures to the page's stats overlay.
 *
 * Call `destroy` when the add-on stops, so that its budgets and its change handler go away.
 *
 * @category api/features
 */
export class FeatureHost {
	/** This host's number, which gives its figures and budgets a key of their own. */
	private readonly id = nextHost();
	private readonly registry = new FeatureRegistry();
	private readonly hosted = new Map<string, Hosted>();
	private readonly namespaces: AddonNamespaces;
	private readonly addon: string;
	private readonly forget: () => void;
	/** The engine's builds ahead, where the sketch's quality has them. */
	private readonly ahead: BuildAhead | undefined;
	private figures: readonly FeatureStats[] = Object.freeze([]);
	private stopped = false;

	/** Starts following the sketch's quality. */
	constructor(private readonly options: FeatureHostOptions) {
		this.namespaces = options.namespaces ?? addonNamespaces();
		this.addon = options.namespace.name;
		if (this.namespaces.get(this.addon) === undefined)
			throw new EngineError(
				'E1225',
				`FeatureHost() got the add-on '${this.addon}', which has no namespace in this thread. Claim it with declareAddonNamespace() as the add-on loads.`,
			);
		this.ahead = (options.quality as Partial<Record<typeof BUILD_AHEAD, BuildAhead>>)[BUILD_AHEAD];
		const follow = () => this.follow();
		const forget = options.quality.onChange(follow);
		this.ahead?.hosts.add(follow);
		this.forget = () => {
			forget();
			this.ahead?.hosts.delete(follow);
		};
	}

	/**
	 * The preset whose settings the features take: a heavier one while the engine builds its
	 * shaders ahead, else the one that runs. Budgets always follow the one that runs.
	 */
	private get settingsPreset(): QualityPreset {
		return this.ahead?.preset ?? this.options.quality.preset;
	}

	/**
	 * Checks a description, registers it, and returns the feature's handle. Throws E1223 for a
	 * description that `defineFeature` refuses, and for a feature or output name that another
	 * feature of this host has. Throws E1225 for a feature name, output or lighting slot that
	 * another add-on registers.
	 */
	add(description: FeatureDescription): FeatureHandle {
		if (this.stopped)
			throw new EngineError(
				'E1223',
				'FeatureHost.add() ran after the host stopped. Make a new host for a new feature.',
			);
		const feature = this.registry.add(description);
		try {
			this.namespaces.claimFeature(this.addon, exportedNames(feature));
		} catch (error) {
			this.registry.remove(feature.name);
			throw error;
		}
		const { quality } = this.options;
		const hosted: Hosted = {
			feature,
			budget: undefined,
			preset: quality.preset,
			settings: {},
			quality: { settings: {}, budgetScale: 1, budgetMs: 0 },
			budgetScale: 1,
			stats: figuresOf(feature, {}, 1, 0),
			announced: false,
		};
		hosted.quality.settings = hosted.settings;
		this.hosted.set(feature.name, hosted);
		// A debug view draws in development builds only, so a release build registers none.
		if (DEV) for (const view of feature.debugViews ?? []) registerAddonDebugView(view);
		if (feature.budget) this.registerBudget(hosted, feature.budget);
		this.update(hosted);
		if (!hosted.announced) this.announce(hosted);
		this.report();
		return this.handleOf(hosted);
	}

	/** Removes the feature `name` and its budget. Returns false when the host has no such feature. */
	remove(name: string): boolean {
		const hosted = this.hosted.get(name);
		if (hosted === undefined) return false;
		if (DEV)
			for (const view of hosted.feature.debugViews ?? []) unregisterAddonDebugView(view.name, view);
		hosted.budget?.remove();
		this.hosted.delete(name);
		this.registry.remove(name);
		this.namespaces.releaseFeature(this.addon, exportedNames(hosted.feature));
		this.report();
		return true;
	}

	/** The handle of the feature `name`, or undefined. */
	get(name: string): FeatureHandle | undefined {
		const hosted = this.hosted.get(name);
		return hosted === undefined ? undefined : this.handleOf(hosted);
	}

	/** The features of this host, in the order that they were added. */
	features(): readonly FeatureHandle[] {
		const handles: FeatureHandle[] = [];
		for (const name of this.hosted.keys()) {
			const handle = this.get(name);
			if (handle) handles.push(handle);
		}
		return handles;
	}

	/** The features' figures, as the stats overlay shows them. */
	get stats(): readonly FeatureStats[] {
		return this.figures;
	}

	/**
	 * Reads each feature's figures afresh and sends them to the stats overlay. Call it when a
	 * figure changes outside the engine's own changes of quality, such as a memory figure. It
	 * allocates, so call it between frames, never in a frame.
	 */
	refresh(): void {
		if (this.stopped) return;
		for (const hosted of this.hosted.values()) this.update(hosted);
		this.report();
	}

	/** Stops following the sketch's quality and removes every budget. */
	destroy(): void {
		if (this.stopped) return;
		this.stopped = true;
		this.forget();
		for (const hosted of this.hosted.values()) {
			if (DEV)
				for (const view of hosted.feature.debugViews ?? [])
					unregisterAddonDebugView(view.name, view);
			hosted.budget?.remove();
			this.namespaces.releaseFeature(this.addon, exportedNames(hosted.feature));
		}
		this.hosted.clear();
		this.figures = Object.freeze([]);
		this.post();
	}

	/** A handle over one hosted feature, which reads the values that the host keeps current. */
	private handleOf(hosted: Hosted): FeatureHandle {
		const { name } = hosted.feature;
		const host = this;
		return Object.freeze({
			name,
			get settings() {
				return hosted.settings;
			},
			get budgetScale() {
				return hosted.budgetScale;
			},
			get budgetMs() {
				return hosted.quality.budgetMs;
			},
			get stats() {
				return hosted.stats;
			},
			refresh() {
				host.refreshFeature(hosted);
			},
			remove() {
				host.remove(name);
			},
		});
	}

	/** Reads one feature's figures afresh and sends them to the page. */
	private refreshFeature(hosted: Hosted): void {
		if (this.stopped || !this.hosted.has(hosted.feature.name)) return;
		this.update(hosted);
		this.report();
	}

	/** Registers the feature's budget for the preset in use, or updates its full time. */
	private registerBudget(hosted: Hosted, budget: NonNullable<FeatureDescription['budget']>): void {
		const { name } = hosted.feature;
		const ms = budget.presets[presetIndex(hosted.preset)] as number;
		const registered = this.options.quality.setBudget({
			name: budgetName(this.addon, name, this.id),
			ms,
			min: budget.min ?? 0,
			onScale: (scale) => {
				if (hosted.budgetScale === scale) return;
				hosted.budgetScale = scale;
				this.update(hosted);
				this.report();
			},
		});
		hosted.budget = registered;
		hosted.budgetScale = registered.scale;
	}

	/**
	 * Follows a change of the preset or of the sketch's settings, and reports the figures afresh:
	 * the memory that a feature reports can change with the sketch's own settings.
	 */
	private follow(): void {
		if (this.stopped) return;
		const { preset } = this.options.quality;
		for (const hosted of this.hosted.values()) {
			const { budget } = hosted.feature;
			if (budget && hosted.preset !== preset) {
				hosted.preset = preset;
				this.registerBudget(hosted, budget);
			}
			this.update(hosted);
		}
		this.report();
	}

	/**
	 * Resolves a feature's settings for the preset, the GPU path and the budget's scale, and calls
	 * its quality callback when one of them changed.
	 */
	private update(hosted: Hosted): void {
		const { quality } = this.options;
		const { feature } = hosted;
		// A feature without a budget keeps the full share, which the governor never moves.
		const scale = hosted.budgetScale;
		const full =
			feature.budget === undefined
				? 0
				: (feature.budget.presets[presetIndex(quality.preset)] as number);
		let changed = false;
		const rows = feature.settings;
		if (rows !== undefined)
			for (const name of Object.keys(rows)) {
				const setting: FeatureSetting | undefined = rows[name];
				if (setting === undefined) continue;
				const value = governedValue(
					setting,
					featureSettingValue(setting, this.settingsPreset, this.options.tier),
					scale,
				);
				if (hosted.settings[name] !== value) {
					hosted.settings[name] = value;
					changed = true;
				}
			}
		if (hosted.quality.budgetScale !== scale || hosted.quality.budgetMs !== full * scale) {
			hosted.quality.budgetScale = scale;
			hosted.quality.budgetMs = full * scale;
			changed = true;
		}
		hosted.stats = figuresOf(feature, hosted.settings, full, full * scale);
		if (changed) this.announce(hosted);
	}

	/** Calls the feature's quality callback with the values that the engine resolved. */
	private announce(hosted: Hosted): void {
		const { quality } = this.options;
		hosted.announced = true;
		hosted.feature.quality?.(this.settingsPreset, quality.settings, hosted.quality);
	}

	/** Sends the features' figures to the stats overlay. */
	private report(): void {
		const figures: FeatureStats[] = [];
		for (const hosted of this.hosted.values()) figures.push(hosted.stats);
		this.figures = Object.freeze(figures);
		this.post();
	}

	/** Sends this host's newest figures to the page, which keeps a list for each host. */
	private post(): void {
		const message: FeatureStatsMessage = {
			addon: this.addon,
			host: String(this.id),
			features: this.figures,
		};
		this.options.page?.post(FEATURE_STATS_MESSAGE, message);
	}
}

/** The names that one feature exports to every add-on of the thread. */
function exportedNames(feature: FeatureDescription): ExportedNames {
	return {
		feature: feature.name,
		outputs: Object.keys(feature.outputs ?? {}),
		slots: feature.provides ?? [],
		debugViews: (feature.debugViews ?? []).map((view) => view.name),
	};
}

/** A feature's figures, from its resolved settings and its budget's times. */
function figuresOf(
	feature: FeatureDescription,
	settings: Readonly<Record<string, FeatureValue>>,
	budgetMs: number,
	allowedMs: number,
): FeatureStats {
	const { memory } = feature;
	return Object.freeze({
		name: feature.name,
		settings: Object.freeze({ ...settings }),
		gpuMs: null,
		scope: feature.gpu?.passes ?? Object.freeze([]),
		bytes: memory === undefined ? null : memory(),
		budgetMs: feature.budget === undefined ? null : budgetMs,
		allowedMs: feature.budget === undefined ? null : allowedMs,
	});
}
