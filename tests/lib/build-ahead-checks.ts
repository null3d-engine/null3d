// The build-ahead page's result, which its test and the page share, and the test's judge of it.
import {
	CHECK_HOLD_SHARE,
	CLIMB_COST_RATIO,
	type RoomReading,
} from '../../packages/engine/src/quality/check.ts';

/** The sketch's message that names a preset whose settings the add-on feature was given ahead. */
export const FOLLOWED_MESSAGE = 'followed';

/** What the build-ahead page reports once the calibration ended. */
export type BuildAheadResult = {
	/** The GPU path that the engine took. */
	tier: string;
	/** The preset that runs, and the one that the calibration began from. */
	preset: string;
	from: string | null;
	/**
	 * False where the engine builds nothing ahead: a WebGL2 context without background compiles,
	 * as on a software GPU.
	 */
	buildsAhead: boolean;
	/** Each preset whose settings the add-on feature was given for a frame built ahead, sorted. */
	followed: string[];
	/** The reading of the room for the next preset up, which decides whether builds ran ahead. */
	room: RoomReading | null;
};

/**
 * The room line of `room`'s reading in ms of frame cost: the cost at which the next preset up,
 * at the step's least cost ratio, would just hold the target.
 */
export function roomLineMs({ round, targetFps }: RoomReading): number {
	return 1000 / ((CLIMB_COST_RATIO[round.preset] ?? 1) * targetFps * CHECK_HOLD_SHARE);
}

/** The frame cost of `room`'s round in ms: the larger of the GPU's work and the CPU's. */
export function roomCostMs({ round }: RoomReading): number {
	const gpu = round.gpuMs ?? round.gpuDelayMs;
	if (gpu === undefined) {
		const rate = Math.min(round.presentedFps, round.completedFps);
		return rate > 0 ? 1000 / rate : Number.POSITIVE_INFINITY;
	}
	return Math.max(gpu, round.cpuMs ?? 0);
}

/**
 * The problems of a build-ahead result where the engine builds ahead. The room's verdict must
 * match its cost against the line, so a reading that always finds no room fails on an idle GPU.
 * With room, the add-on feature took the settings of at least one preset built ahead. Without
 * room, nothing built ahead, so the feature took none.
 */
export function buildAheadProblems(result: BuildAheadResult): string[] {
	const { room, followed } = result;
	if (!room) return ['the calibration reported no reading of the room'];
	const cost = roomCostMs(room);
	const line = roomLineMs(room);
	const problems: string[] = [];
	if (room.found !== cost <= line)
		problems.push(
			`the room reading said ${room.found ? 'room' : 'no room'} at a cost of ${cost.toFixed(2)} ms against a line of ${line.toFixed(2)} ms`,
		);
	if (room.found && followed.length === 0)
		problems.push('the room reading found room, but the feature took no preset built ahead');
	if (!room.found && followed.length > 0)
		problems.push(
			`without room, the feature still took presets built ahead: ${followed.join(', ')}`,
		);
	return problems;
}
