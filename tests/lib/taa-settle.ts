// The still view of the temporal resolve: its jitter repeats every cycle of frames, so its settled
// view averages one captured frame for each jitter offset. A capture on a slow GPU can span more
// than one frame, so it may return a frame ahead of the one asked for. That lead can change between
// captures; these functions choose the frame to ask for next and record each frame that comes back.

/** The frames in one cycle of the resolve's jitter. */
export const JITTER_CYCLE = 8;

/** The still view's captures so far: the jitter offsets seen, the last frame and each capture's lead. */
export interface SettleView {
	/** The jitter offsets that a captured frame has shown, each once. */
	offsets: Set<number>;
	/** The frame number of the last capture. */
	last: number;
	/** How far the frame returned by each capture ran ahead of the frame asked for. */
	leads: number[];
}

/** Starts a still view whose first captured frame is `frame`. */
export function startSettle(frame: number): SettleView {
	return { offsets: new Set([frame % JITTER_CYCLE]), last: frame, leads: [] };
}

/** True once every jitter offset has a captured frame. */
export function settleComplete(view: SettleView): boolean {
	return view.offsets.size === JITTER_CYCLE;
}

/**
 * The frame to ask for next: the first frame after the last capture and after every frame that the
 * sketch has drawn whose predicted jitter offset is still missing. The sketch must reach that frame
 * before the capture, so the capture returns the frame asked for or a later one.
 */
export function nextSettleAsk(view: SettleView, heard: number | undefined): number {
	let asked = Math.max(view.last, heard ?? view.last) + 1;
	const lead = predictedLead(view.leads);
	while (view.offsets.has((asked + lead) % JITTER_CYCLE)) asked++;
	return asked;
}

/** Records a capture, and says whether the frame's jitter offset had not been seen before. */
export function recordSettle(view: SettleView, asked: number, frame: number): boolean {
	const offset = frame % JITTER_CYCLE;
	const fresh = !view.offsets.has(offset);
	view.offsets.add(offset);
	view.last = frame;
	view.leads.push(frame - asked);
	return fresh;
}

/** A one-line account of the view so far, for the page's trail and its failure message. */
export function settleNote(view: SettleView, asked?: number): string {
	const offsets = [...view.offsets].sort((a, b) => a - b).join(',');
	const leads = view.leads.length > 0 ? view.leads.join(',') : 'none';
	const pending = asked === undefined ? '' : `asked ${asked}, `;
	return `${pending}last capture ${view.last}, offsets ${offsets} (${view.offsets.size} of ${JITTER_CYCLE}), leads ${leads}`;
}

/**
 * The lead that the next capture is expected to have. The shortest pattern that the last two
 * copies of the observed leads repeat predicts the next lead: a steady lead predicts itself, an
 * alternating one predicts the other value, and a lead that began with other values still predicts
 * from its repeating end. Without a repeated copy, the newest lead predicts the next capture.
 */
function predictedLead(leads: readonly number[]): number {
	const count = leads.length;
	if (count === 0) return 0;
	for (let period = 1; 2 * period <= count; period++) {
		let repeats = true;
		for (let i = count - period; i < count; i++) {
			if (leads[i] !== leads[i - period]) {
				repeats = false;
				break;
			}
		}
		if (repeats) return leads[count - period] as number;
	}
	return leads[count - 1] as number;
}
