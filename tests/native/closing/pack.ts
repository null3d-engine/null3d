// The task that packs a save of the closing test: a checksum over the numbers of the game.

/** Packs the save's numbers. */
export function run(input: unknown): { output: string } {
	const numbers = input as Uint32Array;
	let sum = 0;
	for (const n of numbers) sum = (Math.imul(sum, 31) + n) >>> 0;
	return { output: `${numbers.length} numbers, checksum ${sum}` };
}
