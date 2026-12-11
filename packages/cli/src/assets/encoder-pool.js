// Worker threads that encode textures, one texture on each thread at a time, and that give the
// picture keys of PNG files. The encoder is single-threaded, so a texture's bytes do not depend on
// how many threads run. The same pool runs other image work on worker threads of its own, such as
// the gutter fill of the pad command.
import { createHash } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

/** @import { EncodedTexture, TextureJob } from './encoder.js' */

/** The worker threads to start when a command does not say: one for each logical core. */
export const defaultJobs = () => availableParallelism();

/**
 * @template J, R
 * @typedef {object} Task
 * @property {J} job
 * @property {(texture: R) => void} resolve
 * @property {(error: Error) => void} reject
 */

/**
 * A PNG file whose picture key the encoder's thread gives, as `pixelsKey` does.
 *
 * @typedef {{ key: 'pixels', bytes: Uint8Array }} KeyJob
 */

/**
 * A pool of encoder threads. Threads start as textures wait for one, up to `size`, and all stop
 * with `close`. A thread that fails fails its texture, and a new thread takes its place. The same
 * threads give the picture keys of PNG files.
 *
 * @param {number} size The most threads.
 * @returns {{
 *   encode(job: TextureJob): Promise<EncodedTexture>,
 *   pixelsKey(png: Uint8Array): Promise<string>,
 *   close(): Promise<void>,
 * }}
 */
export function encoderPool(size) {
	/** @type {{ encode(job: TextureJob | KeyJob): Promise<EncodedTexture | string>, close(): Promise<void> }} */
	const pool = workerPool(size, new URL('./encode-worker.js', import.meta.url));
	return {
		encode: (job) => /** @type {Promise<EncodedTexture>} */ (pool.encode(job)),
		pixelsKey: (png) => /** @type {Promise<string>} */ (pool.encode({ key: 'pixels', bytes: png })),
		close: () => pool.close(),
	};
}

/**
 * A pool of worker threads that run one module's jobs. A job carries the bytes of its file, and a
 * copy of them moves to the thread, so the caller's bytes stay whole: a model still holds the
 * image that it hands to a job, and other jobs can carry it too. The thread answers with its
 * result. Threads start as jobs wait for one, up to `size`, and all stop with `close`. A thread
 * that fails fails its job, and a new thread takes its place.
 *
 * @template {{ bytes: Uint8Array }} J
 * @template R
 * @param {number} size The most threads.
 * @param {URL} file The worker's module, which answers each `{ id, job }` with `{ id, texture }`
 *   or `{ id, error }`.
 */
export function workerPool(size, file) {
	/** @type {Worker[]} */
	const idle = [];
	/** @type {Set<Worker>} */
	const all = new Set();
	/** @type {Task<J, R>[]} */
	const queue = [];
	let next = 0;

	function start() {
		const worker = new Worker(file);
		all.add(worker);
		serve(worker);
	}

	/** @param {Worker} worker */
	function serve(worker) {
		const task = queue.shift();
		if (!task) {
			idle.push(worker);
			return;
		}
		const id = next++;
		/** @param {{ id: number, texture?: R, error?: string }} message */
		const done = (message) => {
			if (message.id !== id) return;
			worker.off('message', done);
			worker.off('error', failed);
			if (message.texture) task.resolve(message.texture);
			else task.reject(new Error(message.error));
			serve(worker);
		};
		/** @param {Error} error */
		const failed = (error) => {
			worker.off('message', done);
			all.delete(worker);
			task.reject(error);
			if (queue.length > 0) start();
		};
		worker.on('message', done);
		worker.once('error', failed);
		// A Node buffer's slice is a view of the same memory, so the copy is made by the typed array
		// constructor, and only the copy moves to the thread.
		const bytes = new Uint8Array(task.job.bytes);
		worker.postMessage({ id, job: { ...task.job, bytes } }, [bytes.buffer]);
	}

	return {
		/**
		 * Runs a job on the first free thread.
		 *
		 * @param {J} job
		 * @returns {Promise<R>}
		 */
		encode(job) {
			return new Promise((resolve, reject) => {
				queue.push({ job, resolve, reject });
				const worker = idle.pop();
				if (worker) serve(worker);
				else if (all.size < size) start();
			});
		},
		/** Stops every thread. */
		async close() {
			const workers = [...all];
			all.clear();
			idle.length = 0;
			await Promise.all(workers.map((worker) => worker.terminate()));
		},
	};
}

/** @param {Uint8Array} bytes */
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * A hash of the triangles that mark a texture's UV islands, with their wrap modes.
 *
 * @param {readonly import('./padding.js').CoverageGroup[]} groups
 */
function coverageHash(groups) {
	const digest = createHash('sha256');
	for (const group of groups) digest.update(`${groupHash(group)}\n`);
	return digest.digest('hex');
}

/**
 * A hash of one group of triangles that read a texture: its wrap modes and its triangles, at their
 * source values too when it has them.
 *
 * @param {import('./padding.js').CoverageGroup} group
 */
export const groupHash = ({ wrapS, wrapT, uvs, unrounded }) =>
	`${wrapS} ${wrapT} ${trianglesHash(uvs)}${unrounded ? ` ${trianglesHash(unrounded)}` : ''}`;

/** The hash of each triangle array, which the maps of one material share. */
const triangleHashes = new WeakMap();

/**
 * A hash of a triangle array, made once for each array.
 *
 * @param {Float32Array} uvs
 * @returns {string}
 */
function trianglesHash(uvs) {
	let hashed = triangleHashes.get(uvs);
	if (!hashed) {
		hashed = createHash('sha256')
			.update(new Uint8Array(uvs.buffer, uvs.byteOffset, uvs.byteLength))
			.digest('hex');
		triangleHashes.set(uvs, hashed);
	}
	return hashed;
}

/**
 * An encode that runs once for each image and setting: a second texture with the same image,
 * kind, format, largest side, bake, padding of the same UV islands and kept cover, in this model
 * or another, takes the first one's result. A job's image key, where it has one, names its image in place of
 * the file's bytes, so two files of one picture encode once.
 *
 * @param {(job: TextureJob) => Promise<EncodedTexture>} encode
 * @returns {(job: TextureJob) => Promise<EncodedTexture>}
 */
export function encodeOnce(encode) {
	/** @type {Map<string, Promise<EncodedTexture>>} */
	const started = new Map();
	return (job) => {
		const { bake } = job;
		const baked = bake ? ` ${bake.imageKey ?? hash(bake.bytes)} ${bake.scale} ${bake.factor}` : '';
		const padded =
			job.padding && job.coverage ? ` ${job.padding} ${coverageHash(job.coverage)}` : '';
		const cover = job.keepCover
			? ` ${job.keepCover.cutoff} ${job.keepCover.wrapS} ${job.keepCover.wrapT}`
			: '';
		const key = `${job.imageKey ?? hash(job.bytes)} ${job.kind} ${job.codec} ${job.maxSide}${baked}${padded}${cover}`;
		let pending = started.get(key);
		if (!pending) {
			pending = encode(job);
			started.set(key, pending);
		}
		return pending;
	};
}
