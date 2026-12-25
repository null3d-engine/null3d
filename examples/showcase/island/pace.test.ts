import { expect, test } from 'bun:test';
import { inTurns } from './pace';

test('a part waits for the builds of the part before it', async () => {
	const ends: (() => void)[] = [];
	const pace = inTurns({ warmUp: () => new Promise<void>((resolve) => ends.push(resolve)) });
	const passed: string[] = [];
	const first = pace().then(() => passed.push('first'));
	const second = pace().then(() => passed.push('second'));
	await Promise.resolve();
	expect(ends.length).toBe(1);
	ends[0]?.();
	await first;
	expect(passed).toEqual(['first']);
	await Promise.resolve();
	ends[1]?.();
	await second;
	expect(passed).toEqual(['first', 'second']);
});
