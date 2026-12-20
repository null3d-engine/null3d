import { describe, expect, it } from 'bun:test';
import { withVisibility } from './fake-visibility';
import { PlayNote, takePlayEnd } from './play-note';

const GAME = 'my-game';
const KEY = 'null3d.play:my-game';

/** A tab of a browser, with its own storage. */
function tab() {
	const items = new Map<string, string>();
	const storage = {
		getItem: (key: string) => items.get(key) ?? null,
		setItem: (key: string, value: string) => void items.set(key, value),
		removeItem: (key: string) => void items.delete(key),
	} as unknown as Storage;
	return {
		items,
		/** The play note of the page load `page`. */
		note: (page: number) => new PlayNote(GAME, page, storage),
		/** What a start in the page load `page` finds, which the browser loaded as `load` says. */
		end: (page: number, load: NavigationTimingType = 'reload', handheld = true) =>
			takePlayEnd(GAME, handheld, load, page, storage),
	};
}

describe('the play note', () => {
	it('tells the next start of a game that died in front of the player, once', () => {
		const { items, note, end } = tab();
		note(1).begin('high');
		expect([end(2), items.size, end(3)]).toEqual(['high', 0, undefined]);
	});

	it('counts only a load that can follow a death, and takes the note out after any load', () => {
		const { items, note, end } = tab();
		const finds = (load: NavigationTimingType, handheld: boolean) => {
			note(1).begin('high');
			const found = end(2, load, handheld);
			expect([items.size, end(3)]).toEqual([0, undefined]);
			return found;
		};
		expect([finds('reload', true), finds('reload', false)]).toEqual(['high', 'high']);
		// Safari on a phone names the load after a death so, and a computer a tab that it restores.
		expect([finds('back_forward', true), finds('back_forward', false)]).toEqual([
			'high',
			undefined,
		]);
		// The player came by a link or an address, or in a window that the game opened.
		expect([finds('navigate', true), finds('navigate', false)]).toEqual([undefined, undefined]);
	});

	it('leaves the note of its own page alone', () => {
		const { items, note, end } = tab();
		note(1).begin('high');
		expect([end(1), items.has(KEY)]).toEqual([undefined, true]);
	});

	it('stands only while the game runs a calibrated preset', () => {
		const { items, note } = tab();
		const play = note(1);
		play.begin();
		expect(items.size).toBe(0);
		play.begin('high');
		expect(JSON.parse(items.get(KEY) ?? '')).toEqual({ page: 1, preset: 'high' });
		play.begin('medium');
		expect(JSON.parse(items.get(KEY) ?? '')).toEqual({ page: 1, preset: 'medium' });
		// The player picks a preset.
		play.begin();
		expect(items.size).toBe(0);
		play.begin('high');
		play.end();
		expect(items.size).toBe(0);
	});

	it('stays away once the page leaves, also when the page then hears that it shows', async () => {
		const { items, note } = tab();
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
				expect(items.size).toBe(0);
				// The browser's back cache brings the page back.
				events.dispatchEvent(new Event('pageshow'));
				expect(items.has(KEY)).toBe(true);
				play.end();
			});
		} finally {
			Object.assign(globalThis, { addEventListener, removeEventListener });
		}
	});

	it('is away while the page is hidden, and for good once the game ended it', async () => {
		const { items, note } = tab();
		await withVisibility((show) => {
			const play = note(1);
			play.begin('high');
			show(false);
			expect(items.size).toBe(0);
			show(true);
			expect(items.has(KEY)).toBe(true);
			play.end();
			show(false);
			show(true);
			expect(items.size).toBe(0);
		});
	});

	it('takes text that is no note for none', () => {
		const { items, end } = tab();
		for (const text of ['', 'no note', 'null', '7', '{"preset":"epic","page":1}', '{"page":1}']) {
			items.set(KEY, text);
			expect(end(2)).toBeUndefined();
		}
	});
});
