// The sketch message that carries an add-on feature's figures to the page, where the stats overlay
// shows them. The feature host sends its newest list whenever a figure changes, and the page keeps
// one list for each host, so two add-ons or two hosts of one add-on show side by side. The module
// holds the name and the merge alone; the feature code stays with the add-on that declares it.

import type { FeatureStats } from '../scene/features';

/** The sketch message name that carries the features' figures to the page. */
export const FEATURE_STATS_MESSAGE = 'null3d:feature-stats';

/** One add-on host's figures, as it sends them: the add-on's name and its features'. */
export interface FeatureStatsMessage {
	/** The add-on's name, which keeps its rows apart from another add-on's. */
	readonly addon: string;
	/**
	 * The host's own id, which keeps the figures of two hosts of one add-on apart. A message
	 * without one replaces the add-on's one list, as a host that sends the host-less form does.
	 */
	readonly host?: string;
	/** The add-on's features' figures, in the order that they were added. */
	readonly features: readonly FeatureStats[];
}

/**
 * Keeps the newest list of each host that reports figures in `lists`, and returns every host's
 * figures together. A message with no features removes that host's rows, so a host that stops
 * leaves the other hosts' and add-ons' rows in place. A message of another shape changes nothing.
 */
export function mergeFeatureStats(
	lists: Map<string, readonly FeatureStats[]>,
	message: unknown,
): readonly FeatureStats[] {
	const data = message as Partial<FeatureStatsMessage> | null;
	if (typeof data === 'object' && data !== null) {
		if (typeof data.addon === 'string' && Array.isArray(data.features)) {
			const key = data.host === undefined ? data.addon : `${data.addon}\u0000${data.host}`;
			if (data.features.length === 0) lists.delete(key);
			else lists.set(key, data.features as readonly FeatureStats[]);
		}
	}
	const figures: FeatureStats[] = [];
	for (const features of lists.values()) for (const figure of features) figures.push(figure);
	return figures;
}
