// Prints the far-cards demo pine's bounds and triangle count.
const { pineArrays } = await import('/private/tmp/claude-501/-Users-ram-orca-workspaces-null3d-encantado/6e7fd26f-e192-4c86-93be-b8acf83ab1ee/scratchpad/review-far-head/examples/impostors/pine.ts');
const a = pineArrays(0);
const min = [Infinity, Infinity, Infinity];
const max = [-Infinity, -Infinity, -Infinity];
for (let i = 0; i < a.positions.length; i += 3)
	for (let k = 0; k < 3; k++) {
		min[k] = Math.min(min[k], a.positions[i + k]);
		max[k] = Math.max(max[k], a.positions[i + k]);
	}
console.log(min, max, a.indices.length / 3);
