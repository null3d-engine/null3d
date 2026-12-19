// The downloads behind the sketch's loading calls (assets.ts): each file fetched with one retry, its
// bytes counted for the progress handlers, and its failure given its code. Files that `preload` or a
// sketch's download list fetched wait in memory until a load takes them, and loads of one address at
// the same time share one download; the HTTP cache keeps everything else. A live sketch's list
// starts as soon as its module loads, before the engine's core has arrived, so this part of the
// loader needs no core. The list keeps few of its files downloading at once, so the engine's own
// start files find a free connection on a server that gives a page few. A load of a later residency
// group (residency.ts) fetches at low priority. Until the first frame it also waits while any other
// download runs, and a few download at a time, so the first view's files keep the connections; from
// the first frame on, each starts at once. A development build
// also watches the sketch's own loads during the setup, and says when one waited for another
// (serial-loads.ts).

import { DEV } from '../errors/checks';
import { EngineError } from '../errors/engine-error';
import { reasonOf } from '../errors/message';
import { logError } from '../host/services/log';
import { fetch as hostFetch } from '../host/services/network';
import { createOwnedBlob } from '../host/services/owned-blob';
import { setTimeout } from '../host/services/timers';
import { url as hostUrl } from '../host/services/url';
import type { HostResponseLike } from '../host/types';
import type { ProgressHandler } from './assets';
import { SerialLoads } from './serial-loads';

/** How long a download waits before its one retry, in ms. */
const RETRY_DELAY_MS = 250;

/** The call that a failed download of a listed file names, which the load that takes it rethrows. */
const LIST_CALL = 'the downloads of defineSketch';

/** Fetches a file. */
export type FetchFile = (address: URL) => Promise<HostResponseLike>;

/** Fetches a file as the page's other requests are fetched. */
const fetchFile: FetchFile = (address) => hostFetch(address);

/**
 * Fetches a file of a later residency group at low priority, so the first view's files go first
 * where the browser orders requests, as it does on HTTP/2.
 */
const fetchLater: FetchFile = (address) => hostFetch(address, { priority: 'low' });

/** How many files of later residency groups download at once until the first frame. */
const LATER_AT_ONCE = 2;

/** A download that waits for its turn, and the start that its turn calls. */
interface Waiting {
	download: Promise<Blob>;
	start(): void;
}

/** A later group's download that waits for its turn: its start, as its group's or the first view's. */
interface WaitingLater {
	download: Promise<Blob>;
	start(first: boolean): void;
}

/**
 * Waits before a download's retry. A tunnel or a proxy can refuse a session's first request while
 * the same file serves a moment later, and a short wait lets it answer again.
 */
function waitBeforeRetry(): Promise<void> {
	return new Promise((resolve) => setTimeout(() => resolve(undefined), RETRY_DELAY_MS));
}

/** @internal The downloads of one engine's loading calls, and the bytes they counted. */
export class Downloads {
	/** Downloads that `preload` or the list started, by address, which the first load of each takes. */
	private readonly preloaded = new Map<string, Promise<Blob>>();
	/** Downloads under way, by address, which loads at the same time share. */
	private readonly pending = new Map<string, Promise<Blob>>();
	/** The listed files that have not started, in the list's order, by address. */
	private readonly queued = new Map<string, URL>();
	/**
	 * The listed files that a load asked for while the most at once downloaded, in the order of
	 * their loads, by address: each one's download, and the start that the queue calls.
	 */
	private readonly asked = new Map<string, Waiting>();
	/**
	 * The files of later residency groups that wait for their turn, in the order of their loads, by
	 * address.
	 */
	private readonly later = new Map<string, WaitingLater>();
	/** The downloads under way that are not a later group's, which the later groups wait for. */
	private firstActive = 0;
	/** The later groups' downloads under way. */
	private laterActive = 0;
	/**
	 * True from the first frame on, when the later groups' files no longer wait for other downloads
	 * or for each other.
	 */
	private opened = false;
	/**
	 * The files that a first view's load waits for through a later group's load that has not asked
	 * for them yet, which then download as the first view's.
	 */
	private readonly urgent = new Set<string>();
	/** True while a check of the later groups' files waits for the next task. */
	private laterCheck = false;
	/** The listed files that download now, whether the list or a load started them. */
	private listedActive = 0;
	/** The most listed files that download at once, while no load waits for one. */
	private listedAtOnce = 0;
	/** The most listed files that download at once, those that loads asked for included. */
	private listedMost = 0;
	/** Fetches a listed file that no load has asked for yet. */
	private fetchListed = fetchFile;
	private readonly handlers = new Set<ProgressHandler>();
	/** The handlers in registration order, for the report to walk by index. */
	private handlerList: ProgressHandler[] = [];
	/** Bytes that have arrived, and the bytes of the responses whose length is known so far. */
	private loadedBytes = 0;
	private totalBytes = 0;
	/** In a development build, the watch for the sketch's loads that wait for one another. */
	private readonly serial = DEV ? new SerialLoads() : undefined;

	/** @param base The page's address, which tells another origin's files from the page's own. */
	constructor(private readonly base: string) {}

	/**
	 * In a development build, gives the test of whether the sketch's loads are watched now: during
	 * the setup of a live start whose sketch did not turn the warning off.
	 */
	watch(watching: () => boolean): void {
		if (DEV && this.serial) this.serial.watching = watching;
	}

	/**
	 * Takes the downloads of a sketch's list. `started` holds the responses of its first addresses,
	 * which the thread fetched with `fetchListed` as the sketch's module loaded. The rest start in
	 * the list's order as those finish, `atOnce` at a time. A load that asks for one that has not
	 * started moves it ahead of the others, and up to `most` download while loads wait for them.
	 */
	list(
		addresses: readonly URL[],
		started: readonly Promise<HostResponseLike>[],
		atOnce: number,
		most: number,
		fetchListed: FetchFile,
	): void {
		this.listedAtOnce = atOnce;
		this.listedMost = most;
		this.fetchListed = fetchListed;
		addresses.forEach((address, at) => {
			const response = started[at];
			if (response) this.startListed(address, response);
			else this.queued.set(address.href, address);
		});
	}

	/**
	 * A file for one of the sketch's own loading calls, which `later` marks as a later residency
	 * group's. A development build first checks whether a first view's download starts only after
	 * another load's file arrived.
	 */
	load(address: URL, call: string, later = false): Promise<Blob> {
		if (DEV && !later) this.serial?.starts(address, call, this.starts(address));
		const download = this.file(address, call, later);
		if (DEV && !later) this.serial?.follow(download, address);
		return download;
	}

	/**
	 * Starts every waiting file of a later residency group, and each later one as its load asks,
	 * without waiting for other downloads. The runner calls it at the first frame.
	 */
	openLater(): void {
		this.opened = true;
		this.startLater();
	}

	/**
	 * Downloads a later group's file as the first view's: at once, if it waits for its turn, or when
	 * its load asks for it. A first view's load that waits for a texture that a later group's load
	 * makes from the file calls it.
	 */
	hurry(address: URL): void {
		const key = address.href;
		const deferred = this.later.get(key);
		if (deferred) {
			this.later.delete(key);
			deferred.start(true);
		} else if (!this.pending.has(key)) this.urgent.add(key);
	}

	/** In a development build, notes the text of a JSON file that a load read. */
	noteText(address: URL, text: string): void {
		if (DEV) this.serial?.read(address, text);
	}

	/**
	 * In a development build, notes a call of the sketch's that made its data with no file, such as
	 * a built-in environment, as it ends: a download that starts only after it could have run beside
	 * it.
	 */
	noteMade(call: string): void {
		if (DEV) this.serial?.made(call);
	}

	/**
	 * A file that `preload` or the list downloaded, a download of it under way, or a download of it
	 * now. A listed file that has not started becomes the load's own download, which starts at once
	 * unless the most listed files download, and then goes ahead of the list's other files. A file
	 * of a later residency group, which `later` marks, waits for its turn; a first view's load of a
	 * file that waits so starts it at once.
	 */
	file(address: URL, call: string, later = false): Promise<Blob> {
		const key = address.href;
		const urgent = this.urgent.delete(key);
		const preloaded = this.preloaded.get(key);
		if (preloaded) {
			this.preloaded.delete(key);
			return preloaded;
		}
		const waiting = this.asked.get(key);
		if (waiting) return waiting.download;
		const deferred = this.later.get(key);
		if (deferred) {
			if (!later) {
				this.later.delete(key);
				deferred.start(true);
			}
			return deferred.download;
		}
		if (this.queued.delete(key)) return this.ask(address, call);
		if (later && !urgent && !this.pending.has(key)) return this.defer(address, call);
		return this.share(address, call, fetchFile);
	}

	/**
	 * Downloads files ahead of their loads, all at once, and resolves when every one has arrived.
	 * The next load of each address takes its file from memory. A failed file is not kept: a later
	 * load downloads it again.
	 */
	async preload(addresses: readonly URL[], call: string): Promise<void> {
		const downloads = addresses.map((address) => {
			const key = address.href;
			let download = this.preloaded.get(key) ?? this.asked.get(key)?.download;
			const deferred = this.later.get(key);
			if (!download && deferred) {
				// A preload goes ahead of the later groups, so a file that waits starts now.
				this.later.delete(key);
				deferred.start(true);
				download = deferred.download;
			}
			if (!download) {
				if (DEV) this.serial?.starts(address, call, this.starts(address));
				this.queued.delete(key);
				download = this.share(address, call, fetchFile);
				this.preloaded.set(key, download);
				download.then(undefined, () => this.preloaded.delete(key));
			}
			return download;
		});
		await Promise.all(downloads);
	}

	/**
	 * Calls `handler` as a download's bytes arrive and when one finishes or fails. Returns a
	 * function that removes the handler.
	 */
	onProgress(handler: ProgressHandler): () => void {
		if (!this.handlers.has(handler)) {
			this.handlers.add(handler);
			this.handlerList.push(handler);
		}
		return () => {
			if (!this.handlers.delete(handler)) return;
			// A new list, so a report that is walking the old one keeps its place and skips this
			// handler by the set's membership.
			this.handlerList = this.handlerList.filter((each) => each !== handler);
		};
	}

	/** True when a load of `address` would start a download, rather than take one. */
	private starts(address: URL): boolean {
		const key = address.href;
		return (
			!this.preloaded.has(key) &&
			!this.pending.has(key) &&
			!this.asked.has(key) &&
			!this.later.has(key)
		);
	}

	/**
	 * The download of a listed file that a load asked for before the list started it: now, while
	 * fewer than the most listed files download, and otherwise once the queue reaches it.
	 */
	private ask(address: URL, call: string): Promise<Blob> {
		if (this.listedActive < this.listedMost)
			return this.listed(this.share(address, call, fetchFile));
		let start = () => {};
		const download = new Promise<Blob>((resolve, reject) => {
			start = () => this.listed(this.share(address, call, fetchFile)).then(resolve, reject);
		});
		this.asked.set(address.href, { download, start });
		return download;
	}

	/**
	 * The download of a later residency group's file, which starts in its turn, in the order of the
	 * loads: before the first frame, once no other download runs and while fewer than the most later
	 * files download. The check waits for the next task, so the first view's loads that the same
	 * code starts after it begin first.
	 */
	private defer(address: URL, call: string): Promise<Blob> {
		let start: (first: boolean) => void = () => {};
		const download = new Promise<Blob>((resolve, reject) => {
			start = (first) => {
				const fetched = first
					? this.share(address, call, fetchFile)
					: this.laterDownload(this.share(address, call, fetchLater, undefined, true));
				fetched.then(resolve, reject);
			};
		});
		this.later.set(address.href, { download, start });
		this.scheduleLater();
		return download;
	}

	/** Counts a later group's download while it runs, and starts the next one when it ends. */
	private laterDownload(download: Promise<Blob>): Promise<Blob> {
		this.laterActive++;
		const next = () => {
			this.laterActive--;
			this.startLater();
		};
		download.then(next, next);
		return download;
	}

	/** Checks the later groups' waiting files in the next task, once however many ask. */
	private scheduleLater(): void {
		if (this.laterCheck || this.later.size === 0) return;
		this.laterCheck = true;
		setTimeout(() => {
			this.laterCheck = false;
			this.startLater();
		}, 0);
	}

	/**
	 * Starts the later groups' waiting files in the order of their loads: all of them from the first
	 * frame on, and before it while no other download runs and fewer than the most later files
	 * download.
	 */
	private startLater(): void {
		for (const [key, waiting] of this.later) {
			if (!this.opened && (this.firstActive > 0 || this.laterActive >= LATER_AT_ONCE)) return;
			this.later.delete(key);
			waiting.start(false);
		}
	}

	/**
	 * Starts a listed file that no load has asked for, from `response` when the thread fetched it
	 * already. A load takes it, or the error it failed with.
	 */
	private startListed(address: URL, response?: Promise<HostResponseLike>): void {
		const download = this.listed(this.share(address, LIST_CALL, this.fetchListed, response));
		// Its failure reaches the load that takes it, and no unhandled rejection reports it before.
		download.catch(() => {});
		this.preloaded.set(address.href, download);
	}

	/** Counts a listed file's download while it runs, and starts the next one when it ends. */
	private listed(download: Promise<Blob>): Promise<Blob> {
		this.listedActive++;
		const next = () => {
			this.listedActive--;
			this.startQueued();
		};
		download.then(next, next);
		return download;
	}

	/**
	 * Starts the listed files that loads asked for, in the order of their loads, while fewer than
	 * the most download, then the others in the list's order while fewer than the most at once do.
	 */
	private startQueued(): void {
		for (const [key, waiting] of this.asked) {
			if (this.listedActive >= this.listedMost) return;
			this.asked.delete(key);
			waiting.start();
		}
		for (const [key, address] of this.queued) {
			if (this.listedActive >= this.listedAtOnce) return;
			this.queued.delete(key);
			this.startListed(address);
		}
	}

	/**
	 * The download of an address under way, or a new one with `fetch`. A new download that is not a
	 * later group's, which `later` marks, holds the later groups' files back while it runs.
	 */
	private share(
		address: URL,
		call: string,
		fetch: FetchFile,
		response?: Promise<HostResponseLike>,
		later = false,
	): Promise<Blob> {
		const key = address.href;
		let download = this.pending.get(key);
		if (!download) {
			download = this.download(address, call, fetch, response);
			this.pending.set(key, download);
			if (DEV) this.serial?.begin(download);
			if (!later) this.firstActive++;
			const forget = () => {
				this.pending.delete(key);
				if (later || --this.firstActive > 0) return;
				this.scheduleLater();
			};
			download.then(forget, forget);
		}
		return download;
	}

	/**
	 * Downloads a file with `fetch`, counts its bytes for the progress handlers, and gives failures
	 * their codes. `started` is the response of a fetch that began before, which takes the first
	 * attempt's place. A fetch that fails at the network level, or a server fault, gets one retry
	 * after a short wait; a refused answer and a body that will not read are reported as they come.
	 */
	private async download(
		address: URL,
		call: string,
		fetch: FetchFile,
		started?: Promise<HostResponseLike>,
	): Promise<Blob> {
		// The bytes this download's response announced, and whether it delivered them.
		let announced = 0;
		let delivered = false;
		try {
			let response: HostResponseLike | undefined;
			let failure: unknown;
			for (let attempt = 0; attempt < 2; attempt++) {
				response = undefined;
				failure = undefined;
				try {
					response = attempt === 0 && started ? await started : await fetch(address);
				} catch (error) {
					failure = error;
					if (attempt === 0) {
						await waitBeforeRetry();
						continue;
					}
					break;
				}
				if (response.status >= 500 && attempt === 0) {
					await waitBeforeRetry();
					continue;
				}
				break;
			}
			if (!response) {
				// Fetch gives no reason for a blocked response, so another origin's refusal and a
				// network failure look alike. Another origin's file usually fails for its headers.
				if (address.origin !== hostUrl(this.base).origin)
					throw new EngineError(
						'E1413',
						`${call}() could not read ${address}: its server did not allow this page to read it, or could not be reached (${reasonOf(failure)}).`,
					);
				throw new EngineError(
					'E1411',
					`${call}() could not download ${address}: ${reasonOf(failure)}.`,
				);
			}
			if (!response.ok)
				throw new EngineError(
					'E1411',
					`${call}() could not download ${address}: HTTP ${response.status}.`,
				);
			const length = Number(response.headers.get('content-length'));
			if (Number.isFinite(length) && length > 0) {
				this.totalBytes += length;
				announced = length;
			}
			try {
				// A page that watches progress reads the body in chunks, which is the only way to see
				// the bytes before the whole file arrives. A listed file reads in chunks too, since a
				// handler that the setup adds later still sees its bytes arrive. Otherwise the browser
				// makes the blob in one step.
				if ((this.handlers.size > 0 || call === LIST_CALL) && response.body) {
					const streamed = await this.read(response, address);
					delivered = true;
					return streamed as Blob;
				}
				const blob = await response.blob();
				this.loadedBytes += blob.size;
				this.report(address.href);
				delivered = true;
				return blob as unknown as Blob;
			} catch (error) {
				throw new EngineError(
					'E1411',
					`${call}() could not download ${address}: ${reasonOf(error)}.`,
				);
			}
		} finally {
			// A file that failed counts as done, so a loading bar reaches its end: the bytes its
			// response announced still count, and a failure that announced none counts one byte. A
			// file that arrived reported as its last bytes came, so it reports nothing here.
			if (!delivered) {
				if (announced > 0) this.loadedBytes += announced;
				else {
					this.loadedBytes += 1;
					this.totalBytes += 1;
				}
				this.report(address.href);
			}
		}
	}

	/** Reads a response's body in chunks, counting each as it arrives. */
	private async read(response: HostResponseLike, address: URL): Promise<Blob> {
		const body = response.body as {
			getReader?(): { read(): Promise<{ done: boolean; value?: Uint8Array }> };
		} | null;
		const reader = body?.getReader?.();
		if (!reader) {
			const blob = await response.blob();
			this.loadedBytes += blob.size;
			return blob as unknown as Blob;
		}
		const chunks: Uint8Array[] = [];
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			const chunk = value as Uint8Array;
			chunks.push(chunk);
			this.loadedBytes += chunk.byteLength;
			this.report(address.href);
		}
		return createOwnedBlob(chunks) as unknown as Blob;
	}

	/** The bytes, total and address that the handlers last saw, so a repeat reports nothing. */
	private reportedLoaded = 0;
	private reportedTotal = 0;
	private reportedUrl: string | null = null;

	private report(url: string): void {
		// A chunk's report and the download's end can hold the same numbers; the handlers see one.
		if (
			url === this.reportedUrl &&
			this.loadedBytes === this.reportedLoaded &&
			this.totalBytes === this.reportedTotal
		)
			return;
		this.reportedLoaded = this.loadedBytes;
		this.reportedTotal = this.totalBytes;
		this.reportedUrl = url;
		// The handlers as this report began: one removed during it is skipped. An addition is
		// appended to the same list, so the walk reaches it unless an earlier removal replaced the
		// list. Walking by index makes no iterator per report.
		const handlers = this.handlerList;
		for (let i = 0; i < handlers.length; i++) {
			const handler = handlers[i];
			if (handler === undefined || !this.handlers.has(handler)) continue;
			try {
				handler(this.loadedBytes, this.totalBytes, url);
			} catch (error) {
				logError(error);
			}
		}
	}
}
