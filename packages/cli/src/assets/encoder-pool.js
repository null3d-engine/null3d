// Worker threads that encode textures, one texture on each thread at a time, and that give the
// picture keys of PNG files. The encoder is single-threaded, so a texture's bytes do not depend on
// how many threads run.
import { createHash } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';

/** @import { EncodedTexture, TextureJob } from './encoder.js' */

/** The worker threads to start when a command does not say: one for each logical core. */
export const defaultJobs = () => availableParallelism();

/**
 * A texture to encode, or a PNG file whose picture key to give.
 *
 * @typedef {{ job: TextureJob, resolve: (texture: EncodedTexture) => void, reject: (error: Error) => void }
 *   | { png: Uint8Array, resolve: (key: string) => void, reject: (error: Error) => void }} Task
 */

/**
 * A pool of encoder threads. Threads start as textures wait for one, up to `size`, and all stop
 * with `close`. A thread that fails fails its texture, and a new thread takes its place.
 *
 * @param {number} size The most threads.
 */
export function encoderPool(size) {
	/** @type {Worker[]} */
	const idle = [];
	/** @type {Set<Worker>} */
	const all = new Set();
	/** @type {Task[]} */
	const queue = [];
	let next = 0;

	function start() {
		const worker = new Worker(new URL('./encode-worker.js', import.meta.url));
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
		/** @param {{ id: number, texture?: EncodedTexture, key?: string, error?: string }} message */
		const done = (message) => {
			if (message.id !== id) return;
			worker.off('message', done);
			worker.off('error', failed);
			if (message.error !== undefined) task.reject(new Error(message.error));
			else if ('png' in task) task.resolve(/** @type {string} */ (message.key));
			else task.resolve(/** @type {EncodedTexture} */ (message.texture));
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
		if ('png' in task) {
			const png = task.png.slice();
			worker.postMessage({ id, png }, [png.buffer]);
			return;
		}
		const bytes = task.job.bytes.slice();
		worker.postMessage({ id, job: { ...task.job, bytes } }, [bytes.buffer]);
	}

	/** @param {Task} task */
	function add(task) {
		queue.push(task);
		const worker = idle.pop();
		if (worker) serve(worker);
		else if (all.size < size) start();
	}

	return {
		/**
		 * Encodes a texture on the first free thread.
		 *
		 * @param {TextureJob} job
		 * @returns {Promise<EncodedTexture>}
		 */
		encode(job) {
			return new Promise((resolve, reject) => add({ job, resolve, reject }));
		},
		/**
		 * The picture key of a PNG file, as `pixelsKey` gives it, on the first free thread.
		 *
		 * @param {Uint8Array} png
		 * @returns {Promise<string>}
		 */
		pixelsKey(png) {
			return new Promise((resolve, reject) => add({ png, resolve, reject }));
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
 * A hash of one group of triangles that read a texture: its wrap modes and its triangles.
 *
 * @param {import('./padding.js').CoverageGroup} group
 */
export const groupHash = ({ wrapS, wrapT, uvs }) => `${wrapS} ${wrapT} ${trianglesHash(uvs)}`;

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
 * kind, format, largest side, bake and padding of the same UV islands, in this model or another,
 * takes the first one's result. A job's image key, where it has one, names its image in place of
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
		const key = `${job.imageKey ?? hash(job.bytes)} ${job.kind} ${job.codec} ${job.maxSide}${baked}${padded}`;
		let pending = started.get(key);
		if (!pending) {
			pending = encode(job);
			started.set(key, pending);
		}
		return pending;
	};
}
