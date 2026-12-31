// Values that change over the island's day, as tables of hours.

/** A table's value at an hour, on the straight line between the two rows that the hour lies between. */
export function valueAt(table: readonly (readonly [number, number])[], hours: number): number {
	const after = table.findIndex(([hour]) => hour > hours);
	if (after < 0) return (table[table.length - 1] as readonly [number, number])[1];
	const [to, high] = table[after] as readonly [number, number];
	const [from, low] = table[after - 1] ?? [to - 1, high];
	return low + ((high - low) * (hours - from)) / (to - from);
}
