// Counts the calls of a record, so that a replay can show that it made the same ones.

const DRAWS = ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect'];
const DISPATCHES = ['dispatchWorkgroups', 'dispatchWorkgroupsIndirect'];

/** The number of each kind of call in `ops`, with the draws, dispatches and passes added up. */
export function countCalls(ops) {
	const calls = {};
	for (const [name] of ops) calls[name] = (calls[name] ?? 0) + 1;
	const sum = (names) => names.reduce((total, name) => total + (calls[name] ?? 0), 0);
	return {
		draws: sum(DRAWS),
		dispatches: sum(DISPATCHES),
		renderPasses: calls.beginRenderPass ?? 0,
		computePasses: calls.beginComputePass ?? 0,
		submits: calls.submit ?? 0,
		calls,
	};
}
