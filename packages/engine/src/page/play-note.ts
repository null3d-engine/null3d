// The play note: a note in the page's localStorage that a game runs its calibrated preset in front
// of the player. The crash note covers the start until its first seconds of play are over, and this
// one covers the rest. The page takes it away when it leaves, when it is hidden, when its engine
// stops, and while a preset runs that the player picked. A note that a later start finds therefore
// means that the game ended in front of the player, most often because a phone ran out of memory.
// Two pages can show the same game side by side, so each page holds a Web Lock as long as its note
// stands, and a note whose lock is held belongs to a page that lives. Without Web Locks nothing
// tells the two apart, so then no note is written and none counts. The note holds the time when it
// was last written and the time in front so far, and the page writes it once a minute, not with the
// frames. Storage that cannot be read or written counts as no note.

import { isPreset, type QualityPreset } from '../quality/presets';
import { type PlayEnd, playNoteKey } from './calibration-store';
import { pageHidden, pageStorage } from './start-marker';

/** How often the page writes the note again, so its time is right to this much. */
const WRITE_MS = 60_000;

/** The note in `text`, which is the end that a later start reads, or undefined for other text. */
function parseNote(text: string | null | undefined): PlayEnd | undefined {
	try {
		const note = JSON.parse(text ?? 'null') as Partial<PlayEnd> | null;
		return note &&
			isPreset(note.preset) &&
			[note.at, note.page, note.frontMs].every(Number.isFinite)
			? (note as PlayEnd)
			: undefined;
	} catch {
		return undefined;
	}
}

const lockName = (page: number): string => `null3d.play:${page}`;

const pageLocks = (): LockManager | undefined => globalThis.navigator?.locks;

const thisPage = (): number => globalThis.performance?.timeOrigin ?? 0;

/**
 * Takes the note of a game that ended in front of the player out of the storage, and returns that
 * end. A note of this page load, or of another page that still lives, stays where it is. `game` is
 * the game's name in the storage, and the other arguments stand in for the page's own in tests.
 */
export async function takePlayEnd(
	game: string,
	page = thisPage(),
	storage = pageStorage(),
	locks = pageLocks(),
): Promise<PlayEnd | undefined> {
	if (!locks) return undefined;
	const key = playNoteKey(game);
	try {
		const text = storage?.getItem(key);
		const note = parseNote(text);
		if (!note || note.page === page) return undefined;
		const { held = [], pending = [] } = await locks.query();
		if ([...held, ...pending].some(({ name }) => name === lockName(note.page))) return undefined;
		// The note of a page that began to play while this one asked for the locks stays.
		if (storage?.getItem(key) !== text) return undefined;
		storage?.removeItem(key);
		return note;
	} catch {
		return undefined;
	}
}

/** The play note of one game, for one start of it. */
export class PlayNote {
	private readonly key: string;
	/** The preset that the game runs, or undefined while no note may stand. */
	private preset: QualityPreset | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;
	/** The time that the page has shown the game at its preset, in ms, and when the page showed it. */
	private frontMs = 0;
	private since = 0;
	/** Gives the page's Web Lock back, while the note stands. */
	private release: (() => void) | undefined;
	/** True from `pagehide` until the page comes back, as from the browser's back cache. */
	private left = false;
	private readonly onVisibility = () => {
		// A page that leaves can still hear that it shows, and nothing would take that note away.
		if (this.left || pageHidden()) this.takeAway();
		else this.stand();
	};
	private readonly onPageHide = () => {
		this.left = true;
		this.takeAway();
	};
	private readonly onPageShow = () => {
		this.left = false;
		this.onVisibility();
	};

	/** `lived` hears once a minute how long the page has shown the game at its preset, in ms. */
	constructor(
		game: string,
		private readonly lived: (preset: QualityPreset, frontMs: number) => void,
		private readonly page = thisPage(),
		private readonly storage = pageStorage(),
		private readonly locks = pageLocks(),
	) {
		this.key = playNoteKey(game);
	}

	/** Covers play at `preset` from now on, while the page shows. */
	begin(preset: QualityPreset): void {
		this.end();
		this.preset = preset;
		this.frontMs = 0;
		this.onVisibility();
		globalThis.addEventListener?.('pagehide', this.onPageHide);
		globalThis.addEventListener?.('pageshow', this.onPageShow);
		globalThis.document?.addEventListener('visibilitychange', this.onVisibility);
	}

	/** Ends the note, as when the player picks a preset or the engine stops. */
	end(): void {
		if (this.preset === undefined) return;
		this.takeAway();
		this.preset = undefined;
		this.left = false;
		globalThis.removeEventListener?.('pagehide', this.onPageHide);
		globalThis.removeEventListener?.('pageshow', this.onPageShow);
		globalThis.document?.removeEventListener('visibilitychange', this.onVisibility);
	}

	private stand(): void {
		if (this.timer !== undefined || !this.locks) return;
		this.since = performance.now();
		this.timer = setInterval(() => this.write(), WRITE_MS);
		// The lock goes with the note, so it never keeps the page out of the browser's back cache.
		this.locks
			.request(
				lockName(this.page),
				() =>
					new Promise<void>((resolve) => {
						if (this.timer === undefined) resolve();
						else this.release = resolve;
					}),
			)
			.catch(() => {});
		this.write();
	}

	private takeAway(): void {
		if (this.timer === undefined) return;
		clearInterval(this.timer);
		this.timer = undefined;
		// First of all: a browser can lose a change that the page makes late while it leaves.
		try {
			if (parseNote(this.storage?.getItem(this.key))?.page === this.page)
				this.storage?.removeItem(this.key);
		} catch {
			// A note that stays counts one end too many, at worst.
		}
		this.countFront();
		this.release?.();
		this.release = undefined;
	}

	private write(): void {
		const { page, preset } = this;
		if (preset === undefined) return;
		this.countFront();
		try {
			const note: PlayEnd = { preset, page, at: Date.now(), frontMs: Math.round(this.frontMs) };
			this.storage?.setItem(this.key, JSON.stringify(note));
		} catch {
			// A game without its note still runs; only an end during it goes unnoticed.
		}
	}

	private countFront(): void {
		const now = performance.now();
		this.frontMs += now - this.since;
		this.since = now;
		if (this.preset !== undefined) this.lived(this.preset, this.frontMs);
	}
}
