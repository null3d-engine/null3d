// The split of a list of work into parts of about equal weight, for jobs that each do one part.

/** One part of a split into `count` parts: `index` runs from 1 to `count`. */
export interface PartSpec {
	index: number;
	count: number;
}

/** Reads a part as `<i>/<n>`, such as `2/6`. */
export function parsePartSpec(text: string): PartSpec {
	const match = /^(\d+)\/(\d+)$/.exec(text);
	const index = Number(match?.[1]);
	const count = Number(match?.[2]);
	if (!match || index < 1 || index > count)
		throw new Error(`a part is <i>/<n>, with i from 1 to n, such as 2/6, not ${text}`);
	return { index, count };
}

/** One piece of the work: its name, unlike every other's, and its weight in any unit. */
export interface WorkItem {
	readonly name: string;
	readonly weight: number;
}

/**
 * The names of the items that part `index` of `count` takes. The items go out heaviest first, each
 * to the part with the least weight so far, so the parts take about equal time. Every run with the
 * same items makes the same split, so each item falls in exactly one part.
 */
export function partShare(items: readonly WorkItem[], { index, count }: PartSpec): Set<string> {
	const loads = new Array<number>(count).fill(0);
	const share = new Set<string>();
	const order = items
		.map((item, at) => ({ item, at }))
		.sort((a, b) => b.item.weight - a.item.weight || a.at - b.at);
	for (const { item } of order) {
		let lightest = 0;
		for (let part = 1; part < count; part++) if (loads[part]! < loads[lightest]!) lightest = part;
		loads[lightest]! += item.weight;
		if (lightest === index - 1) share.add(item.name);
	}
	return share;
}
