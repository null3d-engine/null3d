// Counts the calls that an add-on makes into its WebAssembly module. An add-on whose module did not
// load runs a TypeScript form without a word, so a check of the module's calls can pass and check
// none of them. A page counts one frame's calls with this after the measurement, and its test
// expects them.

/**
 * How often `frame` calls each function of an add-on's loaded module, by name. `math` is what the
 * add-on's loader gives, or undefined when no module loaded, and `use` puts one in its place. The
 * module itself does the work, and is back in its place at the end.
 */
export function moduleCalls<T extends object>(
	math: T | undefined,
	use: (math: T) => void,
	frame: () => void,
): Record<string, number> {
	const calls: Record<string, number> = {};
	if (!math) return calls;
	const counting = Object.entries(math).map(([name, part]) => [
		name,
		typeof part !== 'function'
			? part
			: (...args: unknown[]) => {
					calls[name] = (calls[name] ?? 0) + 1;
					return part(...args);
				},
	]);
	use(Object.fromEntries(counting) as T);
	try {
		frame();
	} finally {
		use(math);
	}
	return calls;
}
