import { afterEach, describe, expect, it, jest } from 'bun:test';
import { BuildQueue, buildsAtOnce } from './build-queue';
import { STUCK_BUILD_MS } from './running-builds';

/** Lets the promises that are settled run what waits for them. */
const settle = async () => {
	for (let k = 0; k < 8; k++) await Promise.resolve();
};

/** A queue whose builds start and end as a test asks, with the names of those started. */
function named(limit: number) {
	const queue = new BuildQueue(limit);
	const started: string[] = [];
	const builds = new Map<string, PromiseWithResolvers<string>>();
	const run = (name: string, ...turn: ['early' | 'ahead'] | []) =>
		queue.run(
			() => {
				started.push(name);
				const build = Promise.withResolvers<string>();
				builds.set(name, build);
				return build.promise;
			},
			...turn,
		);
	const end = async (name: string) => {
		builds.get(name)?.resolve(name);
		await settle();
	};
	return { queue, started, builds, run, end };
}

describe('BuildQueue', () => {
	afterEach(() => {
		jest.useRealTimers();
	});

	it('runs no more builds at once than its limit, and those that a frame needs first', async () => {
		const { queue, started, run, end } = named(2);
		void run('ahead 1', 'ahead');
		void run('early 1', 'early');
		void run('ahead 2', 'ahead');
		void run('early 2', 'early');
		const frame = run('frame 1');
		// The first two found room, and the rest wait: the browser runs two.
		expect([started, queue.runs.compiling(), queue.full]).toEqual([
			['ahead 1', 'early 1'],
			2,
			true,
		]);
		await end('ahead 1');
		expect(started.at(-1)).toBe('frame 1');
		await end('frame 1');
		expect(await frame).toBe('frame 1');
		expect(started.at(-1)).toBe('early 2');
		await end('early 1');
		expect(started.at(-1)).toBe('ahead 2');
		await end('early 2');
		expect(queue.idle).toBe(false);
		await end('ahead 2');
		expect([queue.idle, queue.full, queue.runs.size]).toEqual([true, false, 0]);
	});

	it('moves a build that a frame comes to need before the others that wait', async () => {
		const { queue, started, run, end } = named(1);
		void run('first');
		void run('ahead 1', 'ahead');
		const wanted = run('ahead 2', 'ahead');
		queue.want(wanted);
		await end('first');
		expect(started).toEqual(['first', 'ahead 2']);
		expect(await Promise.all([end('ahead 2'), wanted])).toEqual([undefined, 'ahead 2']);
	});

	it("refuses the waiting builds of the last start's list, and no other", async () => {
		const { queue, started, run, end } = named(1);
		void run('first', 'early');
		const early = run('early', 'early');
		void run('ahead', 'ahead');
		queue.dropEarly();
		await expect(early).rejects.toThrow('no frame took the build');
		await end('first');
		expect(started).toEqual(['first', 'ahead']);
	});

	it('goes on after a build that fails or throws', async () => {
		const { queue, started, builds, run, end } = named(1);
		const failing = run('fails');
		const throwing = queue.run<string>(() => {
			throw new Error('no such shader');
		});
		void run('last');
		builds.get('fails')?.reject(new Error('refused'));
		const ends = await Promise.allSettled([failing, throwing]);
		expect(ends.map((ended) => (ended as PromiseRejectedResult).reason.message)).toEqual([
			'refused',
			'no such shader',
		]);
		await settle();
		expect(started).toEqual(['fails', 'last']);
		await end('last');
		expect(queue.idle).toBe(true);
	});

	it('gives the place of a build that never ends to one that waits', async () => {
		jest.useFakeTimers();
		const { queue, started, run, end } = named(1);
		void run('hangs');
		void run('second');
		void run('third');
		jest.advanceTimersByTime(STUCK_BUILD_MS - 1);
		expect(started).toEqual(['hangs']);
		jest.advanceTimersByTime(1);
		expect(started).toEqual(['hangs', 'second']);
		await end('second');
		expect(started).toEqual(['hangs', 'second', 'third']);
		await end('third');
		// The build that hangs still runs in the browser, but it holds no other work.
		expect([queue.idle, queue.runs.size]).toEqual([true, 1]);
	});

	it('starts nothing more once it stops', async () => {
		const { queue, started, run, end } = named(1);
		void run('first');
		const second = run('second');
		queue.stop();
		// Nothing waits for a build that never starts.
		await expect(second).rejects.toThrow('the device went');
		await expect(run('third')).rejects.toThrow('the device went');
		await end('first');
		expect(started).toEqual(['first']);
	});

	it('runs a build for each processor, and some where the browser names none', () => {
		expect(buildsAtOnce(16)).toBe(16);
		expect(buildsAtOnce(undefined)).toBe(buildsAtOnce(1));
		expect(buildsAtOnce(1)).toBeGreaterThan(1);
	});
});
