// The progress of one residency group's texture loads: how many have started, how many have decoded
// or failed, and how many of those the GPU holds. A host draws a finer bar than the setup's own
// stage with these counts, such as "Decoding textures 37 of 69". The counts cover the loads of files, which
// `assets.loadTexture`, an environment, a color grading table, a baked light map or grid, a glTF
// model's images and a cube map's faces start, and an environment from pixels, which a worker and
// the GPU make as they make a file's. Another texture that a sketch makes from data or an image
// it holds is not a load: it needs no bar of its own.
//
// Both stages measure against the textures that the group's loads started, so a total grows only
// when a load starts or a model names its images, never as decodes land. The upload stage also
// follows each reduced first map until its full chain is on the GPU, and a group's share of done
// work, weighted by texel bytes, never falls. Each report gives the stage's speed, its estimate of
// the time left, the upload stage's texel bytes, and the item that the stage waits for with the
// reason it waits. A group reports once a second until no load of it runs and every texture of it
// holds its full chain, so a host sees each wait grow, and a stage that makes no progress for the
// stall period marks its wait as stalled.

import { logError } from '../host/services/log';
import { clearTimeout, now as hostNow, setTimeout } from '../host/services/timers';
import {
	TEXTURE_HEARTBEAT_MS,
	TEXTURE_STALL_SECONDS,
	type TextureProgressCurrent,
	type TextureProgressFigures,
	type TextureWaitReason,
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

/**
 * The least time between two walks of the full chains that wait, each of which asks the core for
 * every texture's held levels. A report goes out no more often, so a shorter period shows nothing.
 */
const FULL_CHAIN_POLL_MS = REPORT_INTERVAL_MS;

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
 * that is full. The fourth argument carries the stage's speed, estimate, texel bytes, the group's
 * share of done work and the item that the stage waits for.
 */
export type TextureProgressReporter = (
	phase: TextureProgressPhase,
	done: number,
	total: number,
	figures?: TextureProgressFigures,
) => void;

/**
 * A texture as this module counts its upload: it says whether it lives, whether the GPU has its
 * first map and its full chain, and its texel bytes.
 */
export interface UploadTracked {
	readonly live: boolean;
	/** True once the texture's first map is on the GPU. */
	readonly uploaded: boolean;
	/** The full-level texel bytes of the texture, which the upload stage's total counts. */
	readonly decodedBytes?: number;
	/** The bytes that the GPU holds now: a reduced first map's chain, while its full chain waits. */
	readonly bytes?: number;
	/** The largest levels that a reduced first map leaves out: 0 once its full chain is up. */
	readonly heldBackLevels?: number;
}

/**
 * @internal One load of a group, from its call to its end, as the group's progress follows it. A
 * group reports while a load runs, and names a load that waits with no texture to name.
 */
export interface RunningLoad {
	/** The address of the load's file. */
	readonly address: string;
	/** When the load started, or when its turn came. */
	at: number;
	/** True while the load waits for the groups before its own. */
	turn: boolean;
}

/** A load that started, which waits for its decode. */
interface InflightTexture {
	readonly address: string;
	readonly at: number;
	/** The load that counted the texture, whose turn the texture waits for too. */
	readonly load: RunningLoad | undefined;
}

/** A texture whose decode finished, which waits for the GPU. */
interface PendingUpload {
	readonly texture: UploadTracked;
	readonly address: string;
	/** The full-level texel bytes that the texture decoded. */
	readonly bytes: number;
	/** The bytes of the texture that the done bytes count so far. */
	counted: number;
	/** When the texture started to wait for its first map, then for its full chain. */
	at: number;
}

/** One phase's counts at a moment, which its rate compares with the oldest sample. */
interface RateSample {
	readonly at: number;
	readonly done: number;
}

/** The figures that the report sent last, per phase. */
interface SentFigures {
	done: number;
	total: number;
	bytes: number;
	fraction: number;
}

/** True for a reason that is a wait by design, which never counts as a stall. */
function waitsByDesign(reason: TextureWaitReason): boolean {
	return reason === 'turn' || reason === 'first-frame';
}

/**
 * The texture loads of one residency group. The runner begins it with the group and polls it once
 * each frame while a texture waits for the GPU; the loading calls report each load that starts and
 * ends, each texture that a load starts, and each decode or failure as it lands. A decode is counted
 * when it lands, and an upload when the engine makes the texture. Totals grow as loads start and
 * models name their images, because a sketch can start loads while others run; a host shows the
 * counts it has. Which loads it counts is its caller's choice: it counts each one that reaches it
 * until it is begun again or abandoned, so a load that lands after its setup ended still finishes
 * its count.
 */
export class TextureLoadProgress {
	private started = 0;
	private decoded = 0;
	private failed = 0;
	/** Textures that decoded but that their load ended without making. */
	private dropped = 0;
	/** Textures that joined the upload stage. */
	private tracked = 0;
	/** Textures whose first map is on the GPU, or that were destroyed before it. */
	private uploaded = 0;
	/** Textures whose full chain is on the GPU, or that were destroyed before it. */
	private complete = 0;
	/** The full-level texel bytes of the textures that joined the upload stage. */
	private decodedBytes = 0;
	/** The texel bytes of the upload stage's work that is done. */
	private doneBytes = 0;
	/** The loads of the group that run. */
	private readonly loads: RunningLoad[] = [];
	/** The textures that wait for their decode, oldest first. */
	private readonly inflight: InflightTexture[] = [];
	/** The textures that wait for their first map, in decode order. */
	private readonly pending: PendingUpload[] = [];
	/** The textures whose first map is up and whose full chain waits, in order. */
	private readonly full: PendingUpload[] = [];
	/** True when the phase has figures that the next report sends. */
	private readonly queued: Record<TextureProgressPhase, boolean> = { decode: false, upload: false };
	/** The figures that the report sent last, per phase. */
	private readonly sent: Record<TextureProgressPhase, SentFigures> = {
		decode: { done: -1, total: -1, bytes: -1, fraction: -1 },
		upload: { done: -1, total: -1, bytes: -1, fraction: -1 },
	};
	/** Each phase's recent counts, which its rate and estimate read. */
	private readonly samples: Record<TextureProgressPhase, RateSample[]> = {
		decode: [],
		upload: [],
	};
	/** The share of done work that the group reported last, which a report never lowers. */
	private reportedFraction = 0;
	/**
	 * The upload stage's figures when the group last settled. A wave of loads after it measures its
	 * share of done work from these, so it starts from 0 rather than near 1.
	 */
	private waveTracked = 0;
	private waveComplete = 0;
	private waveDecodedBytes = 0;
	private waveDoneBytes = 0;
	/** When each stage last made progress, after which its stall period runs. */
	private lastDecodeProgressAt = 0;
	/** When the last load that started decoded or failed, or -1 before one did. */
	private lastFinishedAt = -1;
	private lastUploadProgressAt: number | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private heartbeat: ReturnType<typeof setTimeout> | undefined;
	/** True when the next report sends its figures even though they hold still. */
	private force = false;
	private readonly report: TextureProgressReporter;
	/** Hears that a texture began to wait for the GPU, so the frames poll this progress. */
	private readonly waits: () => void;
	/** True while the full chains wait for the first frame. */
	private readonly fullChainsHeld: () => boolean;
	/** True while the last poll found the full chains held back for the first frame. */
	private wasHeld = false;
	/** The earliest time at which a poll walks the full chains again. */
	private nextFullWalk = 0;

	constructor(
		report: TextureProgressReporter,
		waits: () => void = () => {},
		fullChainsHeld: () => boolean = () => false,
	) {
		this.report = report;
		this.waits = waits;
		this.fullChainsHeld = fullChainsHeld;
	}

	/** Starts a setup's counts again. */
	begin(): void {
		this.cancel();
		this.stopHeartbeat();
		this.started = 0;
		this.decoded = 0;
		this.failed = 0;
		this.dropped = 0;
		this.tracked = 0;
		this.uploaded = 0;
		this.complete = 0;
		this.decodedBytes = 0;
		this.doneBytes = 0;
		this.loads.length = 0;
		this.inflight.length = 0;
		this.pending.length = 0;
		this.full.length = 0;
		this.queued.decode = false;
		this.queued.upload = false;
		this.sent.decode = { done: -1, total: -1, bytes: -1, fraction: -1 };
		this.sent.upload = { done: -1, total: -1, bytes: -1, fraction: -1 };
		this.samples.decode.length = 0;
		this.samples.upload.length = 0;
		this.reportedFraction = 0;
		this.waveTracked = 0;
		this.waveComplete = 0;
		this.waveDecodedBytes = 0;
		this.waveDoneBytes = 0;
		this.wasHeld = false;
		this.nextFullWalk = 0;
		this.force = false;
		this.lastDecodeProgressAt = this.now();
		this.lastFinishedAt = -1;
		this.lastUploadProgressAt = undefined;
	}

	/**
	 * Sends one last report of each phase that moved, as a setup ends. Every load that it counted
	 * keeps counting until it lands, and a texture that is still uploading keeps its place in the
	 * upload count until the GPU has it.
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
		this.queued.decode = false;
		this.queued.upload = false;
		this.loads.length = 0;
		this.pending.length = 0;
		this.full.length = 0;
		this.inflight.length = 0;
	}

	/** True while a texture waits for its first map or its full chain. */
	get uploading(): boolean {
		return this.pending.length > 0 || this.full.length > 0;
	}

	/**
	 * True once no load of the group runs, every load that started has decoded or failed, and the
	 * GPU holds the full chain of every texture that decoded, which ends the heartbeat.
	 */
	get settled(): boolean {
		return this.decodesSettled && this.loads.length === 0 && !this.uploading;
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

	/** Counts a load of the group from its call, which `address` names, and returns it. */
	loadStarted(address = ''): RunningLoad {
		const load: RunningLoad = { address, at: this.now(), turn: false };
		this.loads.push(load);
		this.ensureHeartbeat();
		return load;
	}

	/** Marks whether a load waits for its turn, which starts its wait's clock again. */
	loadTurn(load: RunningLoad, waiting: boolean): void {
		load.turn = waiting;
		load.at = this.now();
		// A load whose turn comes starts the decode stage's clock: its wait was by design.
		if (!waiting) this.lastDecodeProgressAt = load.at;
	}

	/** Ends a load of the group, which can settle the group. */
	loadEnded(load: RunningLoad): void {
		const at = this.loads.indexOf(load);
		if (at < 0) return;
		this.loads.splice(at, 1);
		this.finishIfSettled();
	}

	/** Counts one texture load that started, which `address` names, of `load` when it has one. */
	expect(address = '', load?: RunningLoad): void {
		// The first load after an idle stage starts the decode stage's clock. A further start while
		// loads wait is no progress, so it leaves the clock alone.
		if (this.inflight.length === 0) this.lastDecodeProgressAt = this.now();
		this.started++;
		this.inflight.push({ address, at: this.now(), load });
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
	 * Counts the upload that a made texture waits for, so the upload phase follows every texture
	 * that decoded and measures it in texel bytes.
	 */
	trackUpload(texture: UploadTracked, address = ''): void {
		const bytes = texture.decodedBytes ?? 0;
		// The first texture after an idle upload stage starts its clock. A texture that decodes
		// while another waits is no upload progress, so it leaves the clock alone.
		if (!this.uploading) this.lastUploadProgressAt = this.now();
		this.tracked++;
		this.decodedBytes += bytes;
		this.pending.push({ texture, address, bytes, counted: 0, at: this.now() });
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
		this.queue('upload');
		this.finishIfSettled();
	}

	/**
	 * Counts textures that decoded but that their load ended without making, as a model whose other
	 * image failed does. The upload stage counts them done, so its bar fills.
	 */
	droppedTextures(count: number): void {
		if (count <= 0) return;
		this.dropped += count;
		this.queue('upload');
		this.finishIfSettled();
	}

	/**
	 * Counts the first maps and full chains that reached the GPU since the last poll, and reports
	 * them. The walks compact the arrays in place, and a texture moves to the full chain's list once
	 * in its life, so a frame that waits allocates nothing here. The full chains are walked at most
	 * once a report interval, and not while the first frame holds them back.
	 */
	poll(): void {
		if (!this.uploading) return;
		const now = this.now();
		const held = this.noteHold(now);
		let moved = false;
		let wrote = 0;
		for (let read = 0; read < this.pending.length; read++) {
			const entry = this.pending[read]!;
			const { texture } = entry;
			// A texture that was destroyed before its texels arrived never uploads; its work is over,
			// so the bar fills.
			if (!texture.live) {
				this.uploaded++;
				this.finishEntry(entry);
				moved = true;
			} else if (texture.uploaded) {
				this.uploaded++;
				moved = true;
				if ((texture.heldBackLevels ?? 0) > 0) {
					// The reduced chain is on the GPU; the full chain's bytes count once it follows.
					entry.counted = Math.min(texture.bytes ?? 0, entry.bytes);
					this.doneBytes += entry.counted;
					entry.at = this.now();
					this.full.push(entry);
				} else this.finishEntry(entry);
			} else {
				this.pending[wrote++] = entry;
			}
		}
		this.pending.length = wrote;
		if (!held && this.full.length > 0 && now >= this.nextFullWalk) {
			this.nextFullWalk = now + FULL_CHAIN_POLL_MS;
			wrote = 0;
			for (let read = 0; read < this.full.length; read++) {
				const entry = this.full[read]!;
				const { texture } = entry;
				if (!texture.live || (texture.heldBackLevels ?? 0) === 0) {
					this.finishEntry(entry);
					moved = true;
				} else {
					this.full[wrote++] = entry;
				}
			}
			this.full.length = wrote;
		}
		if (moved) {
			this.lastUploadProgressAt = now;
			this.queue('upload');
		}
		if (!this.uploading) this.finishIfSettled();
		this.ensureHeartbeat();
	}

	/**
	 * Reads whether the first frame holds the full chains back. The end of the hold starts the full
	 * chains' wait, so the time before it counts toward no stall.
	 */
	private noteHold(now: number): boolean {
		const held = this.fullChainsHeld();
		if (this.wasHeld && !held) this.lastUploadProgressAt = now;
		this.wasHeld = held;
		return held;
	}

	/** Counts a texture whose upload work is over: its full chain is up, or it was destroyed. */
	private finishEntry(entry: PendingUpload): void {
		this.complete++;
		this.doneBytes += entry.bytes - entry.counted;
		entry.counted = entry.bytes;
	}

	/**
	 * Sends both stages' last figures at once when the group has settled, and starts the next wave's
	 * share of done work from the settled figures.
	 */
	private finishIfSettled(): void {
		if (!this.settled) return;
		this.queue('decode');
		this.queue('upload');
		this.flush();
		this.reportedFraction = 0;
		this.waveTracked = this.tracked;
		this.waveComplete = this.complete;
		this.waveDecodedBytes = this.decodedBytes;
		this.waveDoneBytes = this.doneBytes;
	}

	/** The upload stage's count of textures done: first maps up, failures and dropped textures. */
	private get uploadDone(): number {
		return this.uploaded + this.failed + this.dropped;
	}

	/**
	 * The share of the work of the group's current wave that is done, from 0 to 1: the work since
	 * the group last settled. Each texture weighs its texel bytes; a texture that has not decoded,
	 * and each load that runs, weigh the mean of the textures that decoded, so a total grows only
	 * when a load starts or names more textures. Before any texture decoded, or where no texture
	 * knows its bytes, each texture weighs one. A report never lowers it, and only a settled group
	 * gives 1.
	 */
	private fraction(): number {
		if (this.settled) return 1;
		const unknown =
			Math.max(0, this.started - this.decoded - this.failed) +
			Math.max(0, this.decoded - this.tracked - this.dropped) +
			this.loads.length;
		const tracked = this.tracked - this.waveTracked;
		const decodedBytes = this.decodedBytes - this.waveDecodedBytes;
		const unit = tracked > 0 ? decodedBytes / tracked : 0;
		const share =
			unit > 0
				? (this.doneBytes - this.waveDoneBytes) / (decodedBytes + unknown * unit)
				: tracked + unknown > 0
					? (this.complete - this.waveComplete) / (tracked + unknown)
					: 0;
		// A group that has not settled still has work, so its share stays below 1.
		return Math.min(Math.max(this.reportedFraction, share), 1 - Number.EPSILON);
	}

	/** Queues a phase's figures for the next report. */
	private queue(phase: TextureProgressPhase): void {
		// An upload phase with no texture to wait for would show a bar of zero work.
		if (phase === 'upload' && this.tracked === 0) return;
		this.queued[phase] = true;
		if (this.timer !== undefined) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.flush();
		}, REPORT_INTERVAL_MS);
	}

	/** Sends each phase whose figures moved since the last report, and every queued phase when forced. */
	private flush(): void {
		if (this.timer !== undefined) {
			clearTimeout(this.timer);
			this.timer = undefined;
		}
		const now = this.now();
		const force = this.force;
		this.force = false;
		const fraction = this.fraction();
		for (const phase of PHASES) {
			if (!this.queued[phase]) continue;
			this.queued[phase] = false;
			const done = phase === 'decode' ? this.decoded + this.failed : this.uploadDone;
			const total =
				phase === 'decode' ? this.started : Math.max(this.started, this.uploadDone, this.tracked);
			const bytes = phase === 'upload' ? this.doneBytes : 0;
			const last = this.sent[phase];
			if (
				!force &&
				done === last.done &&
				total === last.total &&
				bytes === last.bytes &&
				fraction === last.fraction
			)
				continue;
			last.done = done;
			last.total = total;
			last.bytes = bytes;
			last.fraction = fraction;
			this.reportedFraction = fraction;
			try {
				this.report(phase, done, total, this.figures(phase, done, total, fraction, now));
			} catch (error) {
				logError(error);
			}
		}
	}

	/**
	 * Makes the figures of a phase's report: its rate and estimate from the samples of its counts,
	 * the upload stage's texel bytes, the group's share of done work, and the item that the stage
	 * waits for now.
	 */
	private figures(
		phase: TextureProgressPhase,
		done: number,
		total: number,
		fraction: number,
		now: number,
	): TextureProgressFigures {
		const figures: TextureProgressFigures = {};
		const rate = this.rate(phase, done, now);
		if (rate !== undefined) {
			figures.perSecond = rate;
			if (rate > 0 && total > done) figures.etaSeconds = (total - done) / rate;
		}
		if (phase === 'upload') {
			figures.texelBytesDone = this.doneBytes;
			figures.texelBytesTotal = this.decodedBytes;
		}
		figures.fraction = fraction;
		const current = phase === 'decode' ? this.decodeWait(now) : this.uploadWait(now);
		if (current !== undefined) figures.current = current;
		return figures;
	}

	/**
	 * The decode stage's wait: the oldest texture that waits for its decode, or for its load's turn,
	 * and else the oldest load that runs, which waits for its turn or reads its file.
	 */
	private decodeWait(now: number): TextureProgressCurrent | undefined {
		const texture = this.inflight[0];
		if (texture !== undefined)
			return this.current(
				texture.address,
				texture.load?.turn ? 'turn' : 'decode',
				texture.load?.turn ? texture.load.at : texture.at,
				this.lastDecodeProgressAt,
				now,
			);
		const load = this.loads[0];
		if (load === undefined) return undefined;
		return this.current(
			load.address,
			load.turn ? 'turn' : 'load',
			load.at,
			this.lastDecodeProgressAt,
			now,
		);
	}

	/**
	 * The upload stage's wait: the oldest first map that waits for the GPU, and else the oldest full
	 * chain, which waits for the first frame or for its upload.
	 */
	private uploadWait(now: number): TextureProgressCurrent | undefined {
		const first = this.pending[0];
		const entry = first ?? this.full[0];
		if (entry === undefined) return undefined;
		const reason: TextureWaitReason =
			first !== undefined ? 'upload' : this.noteHold(now) ? 'first-frame' : 'full-chain';
		return this.current(entry.address, reason, entry.at, this.lastUploadProgressAt, now);
	}

	/** The item that a stage waits for, which a stage that has not moved for the stall period marks. */
	private current(
		address: string,
		reason: TextureWaitReason,
		since: number,
		lastProgress: number | undefined,
		now: number,
	): TextureProgressCurrent {
		const stalled =
			!waitsByDesign(reason) &&
			lastProgress !== undefined &&
			now - lastProgress >= TEXTURE_STALL_SECONDS * 1000;
		return { address, reason, seconds: Math.max(0, (now - since) / 1000), stalled };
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

	/** Removes the texture that `address` names from the in-flight list. */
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

	/** Schedules the next report while the group has work. */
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

	/** Sends a report of each stage that still has work, whether or not its figures moved. */
	private beat(): void {
		this.force = true;
		if (this.started > this.decoded + this.failed || this.loads.length > 0) this.queue('decode');
		if (this.uploading) this.queue('upload');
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
