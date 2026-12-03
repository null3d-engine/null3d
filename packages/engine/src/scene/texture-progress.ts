// The progress of a setup's texture loads: how many have started, how many have decoded or failed,
// and how many of those the GPU holds. A host draws a finer bar than the setup's own stage with
// these counts, such as "Decoding textures 37 of 69". The counts cover the loads of files, which
// `assets.loadTexture`, an environment, a color grading table, a baked light map or grid, a glTF
// model's images and a cube map's faces start. A texture that a sketch makes from data or an image
// it holds is not a load: it needs no bar of its own.

/**
 * What a progress figure counts: the textures that a setup's loads have decoded, or those whose
 * texels the GPU holds.
 *
 * @category api/textures
 */
export type TextureProgressPhase = 'decode' | 'upload';

/** The fewest milliseconds between two reports of one phase, unless the counts have settled. */
const REPORT_INTERVAL_MS = 100;

/**
 * One phase's report, coalesced: a run of loads that finish together sends one message, not one for
 * each texture. The last figure of a finished phase sends at once, so a host never waits for a bar
 * that is full.
 */
export type TextureProgressReporter = (
	phase: TextureProgressPhase,
	done: number,
	total: number,
) => void;

/** A texture as this module counts its upload: it says whether it lives and whether the GPU has it. */
export interface UploadTracked {
	readonly live: boolean;
	readonly uploaded: boolean;
}

/**
 * The texture loads of one setup. The runner begins it as a setup starts and polls it once each
 * frame; the loading calls report each load that starts, and each decode or failure as it lands.
 * A decode is counted when it lands, and an upload when the engine makes the texture. Totals grow
 * as loads start, because a sketch can start loads while others run; a host shows the counts it has.
 */
export class TextureLoadProgress {
	private started = 0;
	private decoded = 0;
	private failed = 0;
	private uploadTotal = 0;
	private uploaded = 0;
	/** The textures whose upload this run still waits for. */
	private readonly pending = new Set<UploadTracked>();
	/** The counts that the next report sends, per phase. */
	private readonly latest: Record<
		TextureProgressPhase,
		{ done: number; total: number } | undefined
	> = {
		decode: undefined,
		upload: undefined,
	};
	/** The counts that the report sent last, per phase. */
	private readonly sent: Record<TextureProgressPhase, { done: number; total: number }> = {
		decode: { done: -1, total: -1 },
		upload: { done: -1, total: -1 },
	};
	private timer: ReturnType<typeof setTimeout> | undefined;
	private active = false;
	private readonly report: TextureProgressReporter;

	constructor(report: TextureProgressReporter) {
		this.report = report;
	}

	/** Starts a setup's counts again. */
	begin(): void {
		this.cancel();
		this.started = 0;
		this.decoded = 0;
		this.failed = 0;
		this.uploadTotal = 0;
		this.uploaded = 0;
		this.pending.clear();
		this.latest.decode = undefined;
		this.latest.upload = undefined;
		this.sent.decode = { done: -1, total: -1 };
		this.sent.upload = { done: -1, total: -1 };
		this.active = true;
	}

	/**
	 * Stops counting the setup, after one last report of each phase that moved. A texture that is
	 * still uploading keeps its place in the upload count until the GPU has it.
	 */
	end(): void {
		this.active = false;
		this.poll();
		this.queue('decode');
		this.queue('upload');
		this.flush();
	}

	/**
	 * Stops counting at once, with no last report: a scene that a swap frees reports nothing more,
	 * so its counts never mix with the next scene's.
	 */
	abandon(): void {
		this.cancel();
		this.active = false;
		this.latest.decode = undefined;
		this.latest.upload = undefined;
		this.pending.clear();
	}

	/** True while this setup's loads count. */
	get counting(): boolean {
		return this.active;
	}

	/** True while the upload phase waits for a texture. */
	get uploading(): boolean {
		return this.pending.size > 0;
	}

	/**
	 * True once every load that started has decoded or failed and the GPU holds every texture that
	 * decoded. A start with no texture load is settled from the first frame. An upload place is not
	 * required: the creation loop records one in the same microtask turn as the last decode, and
	 * the resident gate reads this only after the setup returns, so it never sees the gap. A batch
	 * that fails leaves some decoded loads without a texture, and the setup is settled too.
	 */
	get settled(): boolean {
		return this.started === this.decoded + this.failed && this.pending.size === 0;
	}

	/** Counts one texture load that started. */
	expect(): void {
		if (!this.active) return;
		this.started++;
		this.queue('decode');
	}

	/** Counts one texture load that decoded, as soon as it lands. */
	decodeFinished(): void {
		if (!this.active) return;
		this.decoded++;
		this.queue('decode');
	}

	/**
	 * Counts the upload that a made texture waits for, so the upload phase shows every texture that
	 * decoded.
	 */
	trackUpload(texture: UploadTracked): void {
		if (!this.active) return;
		this.uploadTotal++;
		this.pending.add(texture);
		this.queue('upload');
	}

	/**
	 * Counts one texture load that decoded and the upload its made texture waits for. A caller that
	 * makes the texture as the decode ends reports both together.
	 */
	decodedTexture(texture: UploadTracked): void {
		this.decodeFinished();
		this.trackUpload(texture);
	}

	/** Counts one texture load that failed, so a host's bar fills rather than stalls. */
	failedTexture(): void {
		if (!this.active) return;
		this.failed++;
		this.queue('decode');
	}

	/** Counts the uploads that finished since the last poll, and reports them. */
	poll(): void {
		if (this.pending.size === 0) return;
		for (const texture of [...this.pending]) {
			// A texture that was destroyed before its texels arrived never uploads; count it done so
			// the bar fills.
			if (!texture.live || texture.uploaded) {
				this.pending.delete(texture);
				this.uploaded++;
			}
		}
		if (this.pending.size === 0) this.flush();
		this.queue('upload');
	}

	/** Queues a phase's current counts for the next report. */
	private queue(phase: TextureProgressPhase): void {
		// An upload phase with no texture to wait for would show a bar of zero work.
		if (phase === 'upload' && this.uploadTotal === 0) return;
		this.latest[phase] = {
			done: phase === 'decode' ? this.decoded + this.failed : this.uploaded,
			total: phase === 'decode' ? this.started : this.uploadTotal,
		};
		if (this.timer !== undefined) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.flush();
		}, REPORT_INTERVAL_MS);
	}

	/** Sends each phase whose counts moved since the last report. */
	private flush(): void {
		if (this.timer !== undefined) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		for (const phase of ['decode', 'upload'] as const) {
			const latest = this.latest[phase];
			if (latest === undefined) continue;
			const last = this.sent[phase];
			if (latest.done === last.done && latest.total === last.total) continue;
			this.sent[phase] = latest;
			this.latest[phase] = undefined;
			try {
				this.report(phase, latest.done, latest.total);
			} catch (error) {
				console.error(error);
			}
		}
	}

	/** Ends a pending report without sending it. */
	private cancel(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
	}
}
