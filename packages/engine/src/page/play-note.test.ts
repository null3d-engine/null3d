import { afterEach, describe, expect, it, jest } from 'bun:test';
import { withVisibility } from './fake-visibility';
import { PlayNote, takePlayEnd } from './play-note';

const GAME = 'my-game';
const KEY = 'null3d.play:my-game';
const MINUTE = 60_000;

/** One browser: its storage and its Web Locks, which every page of a game shares. */
function browser() {
	const items = new Map<string, string>();
	const storage = {
		getItem: (key: string) => items.get(key) ?? null,
		setItem: (key: string, value: string) => void items.set(key, value),
		removeItem: (key: string) => void items.delete(key),
	} as unknown as Storage;
	const held = new Set<string>();
	const locks = {
		request: async (name: string, hold: () => Promise<void>) => {
			held.add(name);
			await hold();
			held.delete(name);
		},
		query: async () => ({ held: [...held].map((name) => ({ name })), pending: [] }),
	} as unknown as LockManager;
	const lived: [string, number][] = [];
	return {
		items,
		held,
		lived,
		storage,
		/** The play note of the page load `page`. */
		note: (page: number) =>
			new PlayNote(GAME, (preset, ms) => lived.push([preset, ms]), page, storage, locks),
		/** The end that a start in the page load `page` finds. */
		end: (page: number, withLocks = true) =>
			takePlayEnd(GAME, page, storage, withLocks ? locks : undefined),
		/** The play note of a page in a browser without Web Locks. */
		noteWithoutLocks: () => new PlayNote(GAME, () => {}, 1, storage, undefined),
		/** Ends the page load `page` with no word, as a phone that runs out of memory does. */
		dies: (page: number) => held.delete(`null3d.play:${page}`),
	};
}

describe('the play note', () => {
	afterEach(() => {
		jest.useRealTimers();
	});

	it('tells the next start of a game that died in front of the player, once', async () => {
		const { note, end, dies } = browser();
		note(1).begin('high');
		dies(1);
		const found = await end(2);
		expect(found).toMatchObject({ preset: 'high', page: 1 });
		expect(found?.at).toBeGreaterThan(Date.now() - MINUTE);
		expect(await end(3)).toBeUndefined();
	});

	it('counts no end for its own page, and none for another page that lives', async () => {
		const { items, note, end, dies } = browser();
		note(1).begin('high');
		expect([await end(1), await end(2)]).toEqual([undefined, undefined]);
		expect(items.has(KEY)).toBe(true);
		dies(1);
		// Without Web Locks nothing tells the page that lives from one that died.
		expect(await end(2, false)).toBeUndefined();
	});

	it('writes no note in a browser without Web Locks', () => {
		const { items, noteWithoutLocks } = browser();
		const play = noteWithoutLocks();
		play.begin('high');
		expect(items.size).toBe(0);
		play.end();
	});

	it('stays away once the page leaves, also when the page then hears that it shows', async () => {
		const { items, held, note } = browser();
		const events = new EventTarget();
		const { addEventListener, removeEventListener } = globalThis;
		Object.assign(globalThis, {
			addEventListener: events.addEventListener.bind(events),
			removeEventListener: events.removeEventListener.bind(events),
		});
		try {
			await withVisibility(async (show) => {
				const play = note(1);
				play.begin('high');
				expect(items.has(KEY)).toBe(true);
				events.dispatchEvent(new Event('pagehide'));
				show(false);
				show(true);
				await Promise.resolve();
				expect([items.size, held.size]).toEqual([0, 0]);
				// The browser's back cache brings the page back.
				events.dispatchEvent(new Event('pageshow'));
				expect(items.has(KEY)).toBe(true);
				play.end();
			});
		} finally {
			Object.assign(globalThis, { addEventListener, removeEventListener });
		}
	});

	it('is away once the game ended it, and begins again at another preset', async () => {
		const { items, held, note } = browser();
		const play = note(1);
		play.begin('high');
		play.end();
		await Promise.resolve();
		expect([items.size, held.size]).toEqual([0, 0]);
		play.begin('medium');
		expect(JSON.parse(items.get(KEY) ?? '{}')).toMatchObject({ preset: 'medium', page: 1 });
		play.end();
	});

	it('is away while the page is hidden, and never takes the note of another page away', async () => {
		const { items, held, note } = browser();
		await withVisibility(async (show) => {
			const play = note(1);
			play.begin('high');
			show(false);
			await Promise.resolve();
			expect([items.size, held.size]).toEqual([0, 0]);
			show(true);
			expect(items.has(KEY)).toBe(true);
			const other = note(2);
			other.begin('low');
			play.end();
			expect(JSON.parse(items.get(KEY) ?? '{}')).toMatchObject({ preset: 'low', page: 2 });
			other.end();
			show(false);
			show(true);
			expect(items.size).toBe(0);
		});
	});

	it('writes its time and its time in front once a minute', async () => {
		jest.useFakeTimers({ now: 1_000_000 });
		const start = performance.now();
		const { items, lived, note } = browser();
		const at = () => JSON.parse(items.get(KEY) ?? '{}').at - 1_000_000;
		const front = () => (lived.at(-1)?.[1] ?? 0) / MINUTE;
		await withVisibility((show) => {
			const play = note(1);
			play.begin('high');
			jest.advanceTimersByTime(5.5 * MINUTE);
			expect(at()).toBe(5 * MINUTE);
			// Time in the background does not count.
			show(false);
			jest.advanceTimersByTime(60 * MINUTE);
			show(true);
			jest.advanceTimersByTime(4 * MINUTE);
			expect(front()).toBeCloseTo(9.5);
			expect(JSON.parse(items.get(KEY) ?? '{}').frontMs / MINUTE).toBeCloseTo(9.5);
			expect(new Set(lived.map(([preset]) => preset))).toEqual(new Set(['high']));
			play.end();
		});
		expect(performance.now()).toBeGreaterThan(start);
	});

	it('takes text that is no note for none', async () => {
		const { items, end } = browser();
		for (const text of [
			'',
			'no note',
			'null',
			'{"preset":"epic","at":1,"page":1,"frontMs":0}',
			'{"preset":"low","at":1,"page":1}',
			'{"preset":"low"}',
		]) {
			items.set(KEY, text);
			expect(await end(2)).toBeUndefined();
		}
	});
});
