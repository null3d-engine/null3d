// A page's stored calibration result, for runs that start from one as a later visit does: it
// stores a result at a preset, reads what a page found before the engine started, and times when
// play marked lasting headroom in it.

/** The localStorage key of the engine's calibration for the game `gameKey`. */
const calibrationKey = (gameKey: string): string => `null3d.calibration:${gameKey}`;

/** How often a run from a stored result looks for the headroom mark, in ms. */
const MARK_POLL_MS = 250;

/**
 * Stores a calibration result that ended at `preset` for the game `gameKey`: kept now, run by no
 * start yet, with one round that held its target.
 */
export function storeResult(gameKey: string, preset: string): void {
	const round = { preset, presentedFps: 60, completedFps: 60 };
	const check = { from: preset, endedAt: preset, targetFps: 60, rounds: [round] };
	const stored = { check, ended: true, loads: 0, since: Date.now(), starts: 0 };
	localStorage.setItem(calibrationKey(gameKey), JSON.stringify(stored));
}

/**
 * The stored calibration of the game `gameKey`: the preset that it ended at, and whether play marked
 * lasting headroom in it, or null when none is stored.
 */
export function storedResult(gameKey: string): { preset: string | null; headroom: boolean } | null {
	try {
		const stored = JSON.parse(localStorage.getItem(calibrationKey(gameKey)) ?? 'null');
		if (stored === null || typeof stored !== 'object') return null;
		return { preset: stored.check?.endedAt ?? null, headroom: stored.room === true };
	} catch {
		return null;
	}
}

/** True once play marked lasting headroom in the stored calibration of the game `gameKey`. */
export function headroomMarked(gameKey: string): boolean {
	return storedResult(gameKey)?.headroom === true;
}

/**
 * Times the headroom mark of the game `gameKey` from now: `at` gives the seconds from this call to
 * the mark, or undefined before it, and `stop` ends the watch.
 */
export function watchMark(gameKey: string): { at: () => number | undefined; stop: () => void } {
	const from = performance.now();
	let atS: number | undefined;
	const timer = setInterval(() => {
		if (!headroomMarked(gameKey)) return;
		atS = Math.round(performance.now() - from) / 1000;
		clearInterval(timer);
	}, MARK_POLL_MS);
	return { at: () => atS, stop: () => clearInterval(timer) };
}
