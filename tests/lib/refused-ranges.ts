// Acts out a browser that does not hand out the memory of a mapped GPU buffer, as Safari does while
// its GPU process is busy for long. The call throws, or it gives an empty range and no error.

/** The two answers of a browser that has no memory to hand out. */
export const REFUSALS = ['throws', 'gives an empty range'] as const;

/**
 * Code for `prefixEngineScripts` that refuses the first request for the memory of each buffer that
 * was made with a usage in `usages`, a list of the names in `GPUBufferUsage`.
 */
export const refuseRanges = (
	how: (typeof REFUSALS)[number],
	usages: ('MAP_READ' | 'MAP_WRITE')[],
): string => `if (typeof GPUBuffer !== 'undefined' && !globalThis.rangesRefused) {
	globalThis.rangesRefused = new WeakSet();
	const usages = ${usages.map((usage) => `GPUBufferUsage.${usage}`).join(' | ')};
	const range = GPUBuffer.prototype.getMappedRange;
	GPUBuffer.prototype.getMappedRange = function (...at) {
		if ((this.usage & usages) === 0 || rangesRefused.has(this)) return range.apply(this, at);
		rangesRefused.add(this);
		${how === 'throws' ? "throw new DOMException('getMappedRange failed', 'OperationError');" : 'return new ArrayBuffer(0);'}
	};
}`;
