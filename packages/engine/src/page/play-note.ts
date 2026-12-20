// The play note: a note in the tab's own storage that the game runs the calibration's result in front
// of the player. The page takes it away when it leaves, when it is hidden, and when its engine stops.
// A tab that the player closes takes its storage along, whichever way it closes, and a page that dies
// leaves its tab behind, where the browser or the player loads the page again. So a note that a later
// start finds in its tab most often means that the game ended in front of the player, as on a phone
// that ran out of memory. The crash note in the page's localStorage covers the first seconds alone.
// The note is no proof. Safari can lose what a page changes while it leaves for another site, so a
// player who comes back finds the note too. A start therefore takes it as a reason to run one lighter
// start, and for nothing more. Storage that cannot be read or written counts as no note.

import {
	addPageListener,
	observeDocumentVisibility,
	removePageListener,
} from '../host/services/dom';
import { navigationEntries } from '../host/services/performance';
import { sessionStorage as hostSessionStorage } from '../host/services/storage';
import { isPreset, type QualityPreset } from '../quality/presets';
import { pageHidden, thisPage } from './start-marker';

const KEY_PREFIX = 'null3d.play:';

/** What the note holds while the game runs. */
interface Note {
	/** The page load that runs the game, by its `thisPage()`. */
	page: number;
	/** The calibrated preset that it runs. */
	preset: QualityPreset;
}

/** How the browser loaded this page, or undefined where it does not tell. */
function loadKind(): string | undefined {
	const [load] = navigationEntries();
	return load?.type;
}

/** The tab's own storage, or undefined where the browser refuses it. */
function tabStorage(): Storage | undefined {
	return hostSessionStorage() as Storage | undefined;
}

/**
 * Takes the note of an earlier page load out of the tab's storage, so that no later start finds it
 * again. Returns the calibrated preset at which that page seems to have died, or undefined when this
 * load does not follow a death. A dead page comes back by a reload, or in Safari by a load that the
 * browser names like a step in the tab's history. On a computer such a step is most often a browser
 * that restores its tabs with their notes, so it counts only where `handheld` says phone or tablet.
 * `game` is the game's name in the storage. The other arguments stand in for the page's own in tests.
 */
export function takePlayEnd(
	game: string,
	handheld: boolean,
	load = loadKind(),
	page = thisPage(),
	storage = tabStorage(),
): QualityPreset | undefined {
	const key = KEY_PREFIX + game;
	try {
		const note = JSON.parse(storage?.getItem(key) ?? 'null') as Partial<Note> | null;
		// Another engine of this page runs the game.
		if (note?.page === page) return undefined;
		storage?.removeItem(key);
		const follows = load === 'reload' || (handheld && load === 'back_forward');
		return follows && isPreset(note?.preset) ? note.preset : undefined;
	} catch {
		return undefined;
	}
}

/** The play note of one game, for one start of it. */
export class PlayNote {
	private readonly key: string;
	/** The calibrated preset that the game runs, or undefined while no note may stand. */
	private preset: QualityPreset | undefined;
	/** True from `pagehide` until the page comes back, as from the browser's back cache. */
	private left = false;
	/** Stops hearing that the document's visibility changed. */
	private stopVisibility: (() => void) | undefined;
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

	constructor(
		game: string,
		private readonly page = thisPage(),
		private readonly storage = tabStorage(),
	) {
		this.key = KEY_PREFIX + game;
	}

	/**
	 * Covers the game from now on, while the page shows, at the calibrated `preset`. Without one, as at
	 * a preset that the player picked, no note stands.
	 */
	begin(preset?: QualityPreset): void {
		this.end();
		if (!preset) return;
		this.preset = preset;
		this.onVisibility();
		addPageListener('pagehide', this.onPageHide);
		addPageListener('pageshow', this.onPageShow);
		this.stopVisibility?.();
		this.stopVisibility = observeDocumentVisibility(this.onVisibility);
	}

	/** Ends the note, as when the engine stops. */
	end(): void {
		if (!this.preset) return;
		this.preset = undefined;
		this.takeAway();
		removePageListener('pagehide', this.onPageHide);
		removePageListener('pageshow', this.onPageShow);
		this.stopVisibility?.();
		this.stopVisibility = undefined;
	}

	private stand(): void {
		try {
			const note = { page: this.page, preset: this.preset };
			this.storage?.setItem(this.key, JSON.stringify(note));
		} catch {
			// A game without its note still runs; only an end during it goes unnoticed.
		}
	}

	private takeAway(): void {
		try {
			this.storage?.removeItem(this.key);
		} catch {
			// A note that stays costs one lighter start, at worst.
		}
	}
}
