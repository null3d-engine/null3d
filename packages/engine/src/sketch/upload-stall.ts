// Notices a stall of the texture uploads: textures wait to upload while every frame fails for engine
// memory. The scene's runner holds one, feeds it once a frame, and reports what it finds.

/**
 * Seconds of the scene's own time that a texture may wait to upload while every frame fails for
 * engine memory before the runner reports the stall. A stalled scene would otherwise keep drawing
 * with no textures and say nothing.
 */
export const UPLOAD_STALL_SECONDS = 10;

export class UploadStall {
	/** The scene time in seconds at which the current stall began, or -1 outside one. */
	private since = -1;
	/** How many textures waited to upload at the last check. */
	private waiting = 0;
	/** True once the current stall was found, so it reports once. */
	private found = false;

	/** Forgets the old scene's stall, as a new scene's time starts again. */
	beginScene(): void {
		this.end(0);
	}

	/**
	 * Counts one frame, with `waiting` textures still to upload, and `failed` when it failed for
	 * engine memory. Returns true once for each stall, when it has lasted `UPLOAD_STALL_SECONDS` of
	 * the scene's `time`. A frame that does not fail so, a change in the count of waiting textures,
	 * or no waiting texture ends the stall. It takes the time's object, because a fraction that a
	 * call passes can allocate.
	 */
	check(time: { readonly now: number }, waiting: number, failed: boolean): boolean {
		if (!failed || waiting === 0) {
			this.end(waiting);
			return false;
		}
		// Upload progress, or new loads that join the queue, starts the stall's clock again.
		if (waiting !== this.waiting) {
			this.end(waiting);
			this.since = time.now;
			return false;
		}
		if (this.since < 0) {
			this.since = time.now;
			return false;
		}
		if (this.found || time.now - this.since < UPLOAD_STALL_SECONDS) return false;
		this.found = true;
		return true;
	}

	private end(waiting: number): void {
		this.since = -1;
		this.waiting = waiting;
		this.found = false;
	}
}
