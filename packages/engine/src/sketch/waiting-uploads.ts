// The texel bytes that wait for the GPU while a scene loads. A browser keeps the bytes of an upload
// until the GPU has run the frame that holds it, so a GPU that answers late makes them pile up, and
// a phone's browser ends a page that takes too much memory. The frame loop notes what each frame
// uploads, and drops it once the GPU reports that frame, or a later one, as finished.

import { frameReached } from '../shared/control';
import { RingFrames, Role } from '../shared/metrics';

/** The frames noted apart. When all are taken, the newest one takes the next frame's bytes too. */
const FRAMES = 16;

export class WaitingUploads {
	private readonly finished: RingFrames;
	private readonly frames = new Uint32Array(FRAMES);
	private readonly sizes = new Uint32Array(FRAMES);
	private head = 0;
	private tail = 0;
	private total = 0;

	constructor(metrics: ArrayBufferLike) {
		this.finished = new RingFrames(metrics, Role.Completion);
	}

	/** Notes the texel bytes that `frame` uploads. */
	add(frame: number, bytes: number): void {
		if (bytes === 0) return;
		if (this.head - this.tail === FRAMES) this.head--;
		else this.sizes[this.head % FRAMES] = 0;
		const place = this.head++ % FRAMES;
		this.frames[place] = frame;
		this.sizes[place] = (this.sizes[place] as number) + bytes;
		this.total += bytes;
	}

	/** The bytes of the frames that the GPU has not reported as finished. */
	bytes(): number {
		const { finished } = this;
		let news = false;
		while (finished.step()) news = true;
		if (!news) return this.total;
		while (this.tail < this.head) {
			const place = this.tail % FRAMES;
			if (!frameReached(finished.frame, this.frames[place] as number)) break;
			this.total -= this.sizes[place] as number;
			this.tail++;
		}
		return this.total;
	}
}
