// The progress of one residency group's texture loads: how many have started, how many have decoded
// or failed, and how many of those the GPU holds. A host draws a finer bar than the setup's own
// stage with these counts, such as "Decoding textures 37 of 69". The counts cover the loads of files, which
// `assets.loadTexture`, an environment, a color grading table, a baked light map or grid, a glTF
// model's images and a cube map's faces start. A texture that a sketch makes from data or an image
// it holds is not a load: it needs no bar of its own.
//
// Each report also gives the stage's speed, its estimate of the time left, the upload stage's texel
// bytes, and the texture that the stage waits for. A running load reports once a second while work
// remains, so a host sees the wait grow, and a load that makes no progress for the stall period
// marks its wait as stalled.

import { logError } from '../host/services/log';
import { clearTimeout, now as hostNow, setTimeout } from '../host/services/timers';
import {
	TEXTURE_HEARTBEAT_MS,
	TEXTURE_STALL_SECONDS,
	type TextureProgressFigures,
} from '../shared/texture-progress';

/**
 * What a progress figure counts: the textures that a setup's loads have decoded, or those whose
 * texels the GPU holds.
 *
 * @category api/textures
 */
export type TextureProgressPhase = 'decode' | 'upload';

/** The fewest milliseconds between two reports of one phase, unless the counts have settled. */
const REPORT_INTERVAL_MS = 100;

/** The oldest samples of a phase's counts that its rate reads: about six seconds of reports. */
const RATE_SAMPLES = 6;

/** The milliseconds over which a phase's samples are compared to give its rate. */
const MIN_RATE_SPAN_MS = 400;

/** The milliseconds between two rate samples that hold the same counts. */
const RATE_SAMPLE_MS = 500;

/** The phases that a report covers, in the order that one flush sends them. */
const PHASES = ['decode', 'upload'] as const;

/**
 * One phase's report, coalesced: a run of loads that finish together sends one message, not one for
 * each texture. The last figure of a finished phase sends at once, so a host never waits for a bar
 * that is full. The fourth argument carries the stage's speed, estimate, texel bytes and the
 * texture it waits for.
 */
export type TextureProgressReporter = (
	phase: TextureProgressPhase,
	done: number,
	total: number,
	figures?: TextureProgressFigures,
) => void;

/**
 * A texture as this module counts its upload: it says whether it lives, whether the GPU has it, the
 * texel bytes that it decoded, and the bytes that the GPU holds once it has them.
 */
export interface UploadTracked {
	readonly live: boolean;
	readonly uploaded: boolean;
	/** The full-level texel bytes of the texture, which the upload stage's total counts. */
	readonly decodedBytes?: number;
	/** The bytes that the GPU holds now, which drop levels below the decoded bytes. */
	readonly bytes?: number;
}

/** A load that started, which waits for its decode. */
interface InflightLoad {
	readonly address: string;
	readonly at: number;
}

/** A texture whose decode finished, which waits for the GPU. */
interface PendingUpload {
	readonly texture: UploadTracked;
	readonly address: string;
	/** The texel bytes that the texture decoded. */
	readonly bytes: number;
	/** When the texture started to wait for its upload. */
	readonly at: number;
}

/** One phase's counts at a moment, which its rate compares with the oldest sample. */
interface RateSample {
	readonly at: number;
	readonly done: number;
}

/** The counts that the next report sends, per phase. */
interface QueuedCounts {
	done: number;
	total: number;
	queued: boolean;
}

/** The counts that the report sent last, per phase. */
interface SentCounts {
	done: number;
	total: number;
}

/**
 * The texture loads of one residency group. The runner begins it with the group and polls it once
 * each frame while it waits for an upload; the loading calls report each load that starts, and each
 * decode or failure as it lands. A decode is counted when it lands, and an upload when the engine
 * makes the texture. Totals grow as loads start, because a sketch can start loads while others run;
 * a host shows the counts it has. Which loads it counts is its caller's choice: it counts each one
 * that reaches it until it is begun again or abandoned, so a load that lands after its setup ended
 * still finishes its count.
 */
export class TextureLoadProgress {
	private started = 0;
	private decoded = 0;
	private failed = 0;
	private uploadTotal = 0;
	private uploaded = 0;
	/** The texel bytes of every texture that decoded, and of those the GPU holds. */
	private decodedBytes = 0;
	private uploadedBytes = 0;
	/** The loads that wait for their decode, oldest first. */
	private readonly inflight: InflightLoad[] = [];
	/** The textures that wait for the GPU, in decode order. */
	private readonly pending: PendingUpload[] = [];
	/** The counts that the next report sends, per phase. */
	private readonly latest: Record<TextureProgressPhase, QueuedCounts> = {
		decode: { done: 0, total: 0, queued: false },
		upload: { done: 0, total: 0, queued: false },
	};
	/** The counts that the report sent last, per phase. */
	private readonly sent: Record<TextureProgressPhase, SentCounts> = {
		decode: { done: -1, total: -1 },
		upload: { done: -1, total: -1 },
	};
	/** Each phase's recent counts, which its rate and estimate read. */
	private readonly samples: Record<TextureProgressPhase, RateSample[]> = {
		decode: [],
		upload: [],
	};
	/** When each stage's finished count last moved, after which its stall period runs. */
	private lastDecodeProgressAt = 0;
	/** When the last load that started decoded or failed, or -1 before one did. */
	private lastFinishedAt = -1;
	private lastUploadProgressAt: number | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private heartbeat: ReturnType<typeof setTimeout> | undefined;
	/** True when the next report sends its figures even though the counts hold still. */
	private force = false;
	private readonly report: TextureProgressReporter;
	/** Hears that a texture began to wait for its upload, so the frames poll this progress. */
	private readonly waits: () => void;

	constructor(report: TextureProgressReporter, waits: () => void = () => {}) {
		this.report = report;
		this.waits = waits;
	}

	/** Starts a setup's counts again. */
	begin(): void {
		this.cancel();
		this.stopHeartbeat();
		this.started = 0;
		this.decoded = 0;
		this.failed = 0;
		this.uploadTotal = 0;
		this.uploaded = 0;
		this.decodedBytes = 0;
		this.uploadedBytes = 0;
		this.inflight.length = 0;
		this.pending.length = 0;
		this.latest.decode.queued = false;
		this.latest.upload.queued = false;
		this.sent.decode = { done: -1, total: -1 };
		this.sent.upload = { done: -1, total: -1 };
		this.samples.decode.length = 0;
		this.samples.upload.length = 0;
		this.force = false;
		this.lastDecodeProgressAt = this.now();
		this.lastFinishedAt = -1;
		this.lastUploadProgressAt = undefined;
	}

	/**
	 * Ends the setup's part, after one last report of each phase that moved. Every load that it
	 * counted keeps counting until it lands, and a texture that is still uploading keeps its place
	 * in the upload count until the GPU has it.
	 */
	end(): void {
		this.poll();
		this.queue('decode');
		this.queue('upload');
		this.flush();
		this.ensureHeartbeat();
	}

	/**
	 * Stops counting at once, with no last report: a scene that a swap frees reports nothing more,
	 * so its counts never mix with the next scene's.
	 */
	abandon(): void {
		this.cancel();
		this.stopHeartbeat();
		this.latest.decode.queued = false;
		this.latest.upload.queued = false;
		this.pending.length = 0;
		this.inflight.length = 0;
	}

	/** True while the upload phase waits for a texture. */
	get uploading(): boolean {
		return this.pending.length > 0;
	}

	/**
	 * True once every load that started has decoded or failed and the GPU holds every texture that
	 * decoded, which ends the heartbeat. A batch that fails leaves some decoded loads without a
	 * texture, and the progress is settled too. Residency reads the loads and the core's waiting
	 * textures instead (residency.ts), since a load counts from its call, before its textures.
	 */
	get settled(): boolean {
		return this.decodesSettled && this.pending.length === 0;
	}

	/** True once every load that started has decoded or failed. A start with no load is settled. */
	get decodesSettled(): boolean {
		return this.started === this.decoded + this.failed;
	}

	/**
	 * When the last load that started decoded or failed, on the `hostNow()` clock, or -1
	 * where no load finished. Once the decodes are settled, it is the moment that they settled.
	 */
	get decodesSettledAt(): number {
		return this.lastFinishedAt;
	}

	/** Counts one texture load that started, which `address` names. */
	expect(address = ''): void {
		// The first load after an idle stage starts the decode stage's clock. A further start while
		// loads wait is no progress, so it leaves the clock alone.
		if (this.inflight.length === 0) this.lastDecodeProgressAt = this.now();
		this.started++;
		this.inflight.push({ address, at: this.now() });
		this.queue('decode');
		this.ensureHeartbeat();
	}

	/** Counts one texture load that decoded, as soon as it lands. */
	decodeFinished(address = ''): void {
		this.removeInflight(address);
		this.decoded++;
		this.lastDecodeProgressAt = this.now();
		this.lastFinishedAt = this.lastDecodeProgressAt;
		this.queue('decode');
	}

	/**
	 * Counts the upload that a made texture waits for, so the upload phase shows every texture that
	 * decoded and measures it in texel bytes.
	 */
	trackUpload(texture: UploadTracked, address = ''): void {
		const bytes = texture.decodedBytes ?? 0;
		// The first texture after an idle upload stage starts its clock. A texture that decodes
		// while another waits is no upload progress, so it leaves the clock alone.
		if (this.pending.length === 0) this.lastUploadProgressAt = this.now();
		this.uploadTotal++;
		this.decodedBytes += bytes;
		this.pending.push({ texture, address, bytes, at: this.now() });
		this.waits();
		this.queue('upload');
		this.ensureHeartbeat();
	}

	/**
	 * Counts one texture load that decoded and the upload its made texture waits for. A caller that
	 * makes the texture as the decode ends reports both together.
	 */
	decodedTexture(texture: UploadTracked, address = ''): void {
		this.decodeFinished(address);
		this.trackUpload(texture, address);
	}

	/** Counts one texture load that failed, so a host's bar fills rather than stalls. */
	failedTexture(address = ''): void {
		this.removeInflight(address);
		this.failed++;
		this.lastDecodeProgressAt = this.now();
		this.lastFinishedAt = this.lastDecodeProgressAt;
		this.queue('decode');
	}

	/**
	 * Counts the uploads that finished since the last poll, and reports them. The walk compacts the
	 * pending array in place, so a frame allocates nothing here.
	 */
	poll(): void {
		if (this.pending.length === 0) return;
		const now = this.now();
		let wrote = 0;
		let moved = false;
		for (let read = 0; read < this.pending.length; read++) {
			const entry = this.pending[read]!;
			// A texture that was destroyed before its texels arrived never uploads; count it done so
			// the bar fills, but the GPU holds none of its bytes.
			if (!entry.texture.live) {
				this.uploaded++;
				moved = true;
			} else if (entry.texture.uploaded) {
				this.uploaded++;
				// The GPU holds the levels that the memory budget kept, which a drop can make fewer
				// than the full levels that the texture decoded.
				this.uploadedBytes += entry.texture.bytes ?? entry.bytes;
				moved = true;
			} else {
				this.pending[wrote++] = entry;
			}
		}
		this.pending.length = wrote;
		if (moved) this.lastUploadProgressAt = now;
		this.queue('upload');
		if (this.pending.length === 0) this.flush();
		this.ensureHeartbeat();
	}

	/** Queues a phase's current counts for the next report. */
	private queue(phase: TextureProgressPhase): void {
		// An upload phase with no texture to wait for would show a bar of zero work.
		if (phase === 'upload' && this.uploadTotal === 0) return;
		const latest = this.latest[phase];
		latest.done = phase === 'decode' ? this.decoded + this.failed : this.uploaded;
		latest.total = phase === 'decode' ? this.started : this.uploadTotal;
		latest.queued = true;
		if (this.timer !== undefined) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.flush();
		}, REPORT_INTERVAL_MS);
	}

	/** Sends each phase whose counts moved since the last report, and every queued phase when forced. */
	private flush(): void {
		if (this.timer !== undefined) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		const now = this.now();
		const force = this.force;
		this.force = false;
		for (const phase of PHASES) {
			const latest = this.latest[phase];
			if (!latest.queued) continue;
			const last = this.sent[phase];
			latest.queued = false;
			if (!force && latest.done === last.done && latest.total === last.total) continue;
			last.done = latest.done;
			last.total = latest.total;
			try {
				this.report(phase, latest.done, latest.total, this.figures(phase, now));
			} catch (error) {
				logError(error);
			}
		}
	}

	/**
	 * Makes the figures of a phase's report: its rate and estimate from the samples of its counts,
	 * the upload stage's texel bytes, and the texture that it waits for now.
	 */
	private figures(phase: TextureProgressPhase, now: number): TextureProgressFigures {
		const done = phase === 'decode' ? this.decoded + this.failed : this.uploaded;
		const total = phase === 'decode' ? this.started : this.uploadTotal;
		const figures: TextureProgressFigures = {};
		const rate = this.rate(phase, done, now);
		if (rate !== undefined) {
			figures.perSecond = rate;
			if (rate > 0 && total > done) figures.etaSeconds = (total - done) / rate;
		}
		if (phase === 'upload') {
			figures.texelBytesDone = this.uploadedBytes;
			figures.texelBytesTotal = this.decodedBytes;
		}
		const current: { address: string; at: number } | undefined =
			phase === 'decode' ? this.inflight[0] : this.pending[0];
		if (current !== undefined) {
			figures.current = {
				address: current.address,
				seconds: Math.max(0, (now - current.at) / 1000),
				stalled: this.stalled(phase, now),
			};
		}
		return figures;
	}

	/** True when a stage's finished count has not moved for the stall period. */
	private stalled(phase: TextureProgressPhase, now: number): boolean {
		const last = phase === 'decode' ? this.lastDecodeProgressAt : this.lastUploadProgressAt;
		if (last === undefined) return false;
		return now - last >= TEXTURE_STALL_SECONDS * 1000;
	}

	/**
	 * The textures that the phase finished each second, from its oldest recent sample. It is absent
	 * before two samples span the least period, so a host shows no rate for a start that just began.
	 */
	private rate(phase: TextureProgressPhase, done: number, now: number): number | undefined {
		const samples = this.samples[phase];
		const last = samples[samples.length - 1];
		if (last === undefined || last.done !== done || now - last.at >= RATE_SAMPLE_MS) {
			samples.push({ at: now, done });
			if (samples.length > RATE_SAMPLES) samples.shift();
		}
		const oldest = samples[0];
		if (oldest === undefined || samples.length < 2) return undefined;
		const span = now - oldest.at;
		if (span <= 0 || span < MIN_RATE_SPAN_MS) return undefined;
		return Math.max(0, (done - oldest.done) / (span / 1000));
	}

	/** Removes the load that `address` names from the in-flight list. */
	private removeInflight(address: string): void {
		const loads = this.inflight;
		for (let k = 0; k < loads.length; k++) {
			if (loads[k]!.address === address) {
				loads.splice(k, 1);
				return;
			}
		}
		// A load whose call gave no address takes the oldest place, so the list drains.
		if (address === '' && loads.length > 0) loads.shift();
	}

	/** Schedules the next report of a running load while its work remains. */
	private ensureHeartbeat(): void {
		if (this.heartbeat !== undefined) return;
		if (this.settled) return;
		const timer = setTimeout(() => {
			this.heartbeat = undefined;
			if (this.settled) return;
			this.beat();
			this.ensureHeartbeat();
		}, TEXTURE_HEARTBEAT_MS);
		// A report that waits on no frame must not hold a test process open.
		(timer as ReturnType<typeof setTimeout> & { unref?: () => void }).unref?.();
		this.heartbeat = timer;
	}

	/** Sends a report of each stage that still has work, whether or not its counts moved. */
	private beat(): void {
		this.force = true;
		if (this.started > this.decoded + this.failed) this.queue('decode');
		if (this.pending.length > 0) this.queue('upload');
		this.flush();
	}

	/** Stops the heartbeat. */
	private stopHeartbeat(): void {
		if (this.heartbeat !== undefined) clearTimeout(this.heartbeat);
		this.heartbeat = undefined;
	}

	/** Ends a pending report without sending it. */
	private cancel(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
	}

	/** The clock that measures a wait, in milliseconds. */
	private now(): number {
		return hostNow();
	}
}
