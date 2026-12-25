// What the page keeps of a game's preset in its localStorage, apart from the calibration's own
// record (calibration-store.ts): the preset that the player picked in the game's controls, which a
// later start runs without a calibration, and the helpers that read a calibration's result.
// Storage that cannot be read or written counts as empty.

import type { PresetCheck, PresetCheckRound } from '../quality/check';
import { isPreset, type QualityPreset } from '../quality/presets';
import { pageStorage } from './start-marker';

const CHOICE_PREFIX = 'null3d.preset:';

/**
 * The preset that a calibration leaves the engine at: the one that it recorded when it ended, or
 * else the preset of its last round.
 */
export function checkedPreset(
	check: Pick<PresetCheck, 'from' | 'rounds'> & Pick<Partial<PresetCheck>, 'endedAt'>,
): QualityPreset {
	return check.endedAt ?? check.rounds.at(-1)?.preset ?? check.from;
}

/** True when a stored round names a preset and holds its two rates. */
const isRound = (round: Partial<PresetCheckRound> | null): boolean =>
	round !== null &&
	isPreset(round.preset) &&
	typeof round.presentedFps === 'number' &&
	typeof round.completedFps === 'number';

/** True for a stored calibration result with rounds. */
export function isCheck(value: unknown): value is PresetCheck {
	const check = value as Partial<PresetCheck> | null | undefined;
	return (
		!!check &&
		isPreset(check.from) &&
		(check.endedAt === undefined || isPreset(check.endedAt)) &&
		typeof check.targetFps === 'number' &&
		Array.isArray(check.rounds) &&
		check.rounds.length > 0 &&
		check.rounds.every(isRound)
	);
}

/**
 * The preset that the player picked in the page's controls for the game at `gameKey`, which a
 * start runs instead of the engine's own choice, or undefined when the player made none. The
 * choice belongs to one game and one browser. The start caps it at the GPU path's highest preset,
 * and a crashed start can still lower it.
 */
export function readPresetChoice(
	gameKey: string,
	storage: Storage | undefined = pageStorage(),
): QualityPreset | undefined {
	try {
		const text = storage?.getItem(CHOICE_PREFIX + gameKey);
		return isPreset(text) ? text : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Keeps the preset that the player picked for the game at `gameKey`, for its next start, or
 * forgets the pick with `'auto'`, which leaves the choice to the engine again. Storage that the
 * browser refuses keeps nothing, and that start chooses the preset itself.
 */
export function savePresetChoice(
	gameKey: string,
	preset: QualityPreset | 'auto',
	storage: Storage | undefined = pageStorage(),
): void {
	try {
		if (preset === 'auto') storage?.removeItem(CHOICE_PREFIX + gameKey);
		else storage?.setItem(CHOICE_PREFIX + gameKey, preset);
	} catch {
		// The next start chooses the preset itself.
	}
}
