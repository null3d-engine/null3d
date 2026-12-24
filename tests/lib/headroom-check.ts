// Judges the runs that start a bench page from a stored calibration result: whether play marked
// lasting headroom, whether the mark agrees with the rate of the next preset up, and whether the
// start after a mark calibrates again.
import { CHECK_HOLD_SHARE } from '../../packages/engine/src/quality/check.ts';
import { HEADROOM_DELAY_PERCENT } from '../../packages/engine/src/quality/headroom.ts';

/**
 * What a run from a stored result must show:
 * - `marks`: play at Low, on a page with clear headroom, marks lasting headroom.
 * - `agrees`: the run at Medium agrees with the mark of the run at Low that `with` names. A mark
 *   needs Medium to hold the target, and a Medium that holds it needs a mark, whatever the GPU
 *   figures at Low: a figure that held more than the GPU's work would keep a device at Low.
 * - `recalibrates`: the start after a mark calibrates again from Low.
 */
export type HeadroomCheck =
	| { kind: 'marks' }
	| { kind: 'agrees'; with: string }
	| { kind: 'recalibrates' };

/** The target of the stored result that the runs start from, in frames a second. */
export const STORED_TARGET_FPS = 60;

/** A time's percentiles, in ms, as the bench page reports them. */
interface Spread {
	median?: number;
	p95?: number;
}

/** The parts of a bench page's result that these checks read. */
export interface HeadroomResult {
	ok?: boolean;
	/** True once play marked lasting headroom in the page's stored result. */
	headroom?: boolean;
	/** The seconds from the first frame to the mark, when play set it. */
	headroomAtS?: number;
	/** The stored result that the page found before the engine started, or null for none. */
	storedBefore?: { preset?: string | null; headroom?: boolean } | null;
	stats?: {
		presentedFps?: number;
		completedFps?: number;
		gpuLatencyMs?: Spread;
		gpuMs?: Spread | null;
		reportDelayMs?: number | null;
	};
	mode?: {
		calibrates?: boolean;
		presetCheck?: { from?: string; reused?: boolean } | null;
	};
}

/** The time from a frame's start to the GPU's finish of it, under which the watch counts headroom. */
const lineMs = () => ((1000 / STORED_TARGET_FPS) * HEADROOM_DELAY_PERCENT) / 100;

/** The rate that a run held: the lower of its presented and its completed rates. */
const heldFps = (result: HeadroomResult) =>
	Math.min(result.stats?.presentedFps ?? 0, result.stats?.completedFps ?? 0);

const ms = (value: number | undefined) => (value === undefined ? 'no' : value.toFixed(1));

/**
 * The figures that say why a run at Low marked headroom or did not, in words: the GPU delay, and
 * where the run has them, the GPU time and the report delay that the watch leaves out of the delay.
 */
export function headroomFigures(result: HeadroomResult): string {
	const delay = result.stats?.gpuLatencyMs;
	const at =
		result.headroomAtS === undefined ? '' : ` at ${result.headroomAtS.toFixed(1)} s of play`;
	const gpu = result.stats?.gpuMs?.median;
	const timed = gpu === undefined ? '' : `, a GPU time of ${ms(gpu)} ms in the middle`;
	const report = result.stats?.reportDelayMs;
	const news = report == null ? '' : `, a report delay of ${ms(report)} ms`;
	return `${result.headroom === true ? `marked${at}` : 'no mark'}, the GPU done ${ms(delay?.median)} ms after a frame's start in the middle and ${ms(delay?.p95)} ms at the 95th percentile${timed}${news}, against a line of ${lineMs().toFixed(1)} ms`;
}

/**
 * The problems of a run from a stored result. `resultOf` gives another run's result by its id, for
 * a run at Medium that compares with a run at Low.
 */
export function headroomProblems(
	check: HeadroomCheck,
	result: HeadroomResult,
	resultOf: (id: string) => HeadroomResult | undefined,
): string[] {
	if (check.kind === 'marks')
		return result.headroom === true
			? []
			: [`play at Low with clear headroom set no headroom mark: ${headroomFigures(result)}`];
	if (check.kind === 'recalibrates') {
		// A start with no stored result calibrates from the device's preset too, so the check needs
		// the result at Low with the mark that the run before it kept.
		const stored = result.storedBefore;
		if (stored?.preset !== 'low' || stored.headroom !== true)
			return [
				`the start found ${stored ? `a stored result at ${stored.preset ?? 'no preset'} ${stored.headroom === true ? 'with' : 'without'} the headroom mark` : 'no stored result'}, where it needs one at Low with the mark`,
			];
		const { calibrates, presetCheck } = result.mode ?? {};
		return calibrates === true && presetCheck?.from === 'low' && presetCheck.reused === false
			? []
			: [
					`the start after a headroom mark did not calibrate again from Low: it ${calibrates === true ? 'calibrated' : 'ran the stored result'}, from ${presetCheck?.from ?? 'no preset'}`,
				];
	}
	const low = resultOf(check.with);
	if (!low?.ok) return [`the run at Low, ${check.with}, gave no result to compare with`];
	const fps = heldFps(result);
	const holds = fps >= STORED_TARGET_FPS * CHECK_HOLD_SHARE;
	const figures = `Medium held ${fps.toFixed(1)} fps; at Low, ${headroomFigures(low)}`;
	if (low.headroom === true && !holds)
		return [`play at Low marked headroom, but Medium misses the target: ${figures}`];
	if (low.headroom !== true && holds)
		return [`play at Low set no headroom mark, though Medium holds the target: ${figures}`];
	return [];
}
