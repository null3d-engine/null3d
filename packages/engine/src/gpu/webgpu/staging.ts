// Uploads through a ring of staging buffers that the browser keeps mapped for writing: a frame
// copies its data into one of them, and the GPU copies it into place. This skips the transfer
// memory that queue.writeBuffer goes through, which makes mid-size uploads 3 to 6 times faster in
// Chrome. The upload route chooser decides which uploads take the ring.
//
// The copies of a frame wait in a list until the frame records its next command, and are recorded
// then, after the staging buffer is unmapped. Safari rejects a submit whose commands hold more than
// one copy from a buffer that was still mapped when the copies were recorded.

import { GpuMemory } from '../memory';
import { mappedRange } from './mapped';

/** Staging buffers at most. The GPU runs a frame or two behind, so a frame rarely finds none free. */
const MAX_SLOTS = 3;
/** The smallest staging buffer; the ring makes bigger ones when frames need more. */
export const MIN_CAPACITY = 1024 * 1024;
/**
 * The largest staging buffer. A frame that stages more, as when content loads, writes the rest
 * through the queue, so the ring never holds mapped memory of that size for the device's life.
 */
export const MAX_CAPACITY = 16 * 1024 * 1024;
/**
 * The frames of each window over which the ring keeps the most that one staging buffer had to
 * hold. Recent frames' needs are the largest of the last window and the current one.
 */
export const WINDOW_FRAMES = 120;
/** How many times more than recent frames need a free buffer may hold before a smaller one replaces it. */
export const SHRINK_RATIO = 4;
/** Waiting copies the list holds before it first grows. */
const INITIAL_COPIES = 64;
/** Numbers per waiting copy: the target offset, the staging offset and the size. */
const COPY_FIELDS = 3;

interface Slot {
	buffer: GPUBuffer;
	capacity: number;
	/** True while the buffer is mapped and no frame is using it. */
	free: boolean;
	onMapped: () => void;
	onFailed: () => void;
}

/** The staging buffers of one device, and the one the current frame writes into. */
export class StagingRing {
	private readonly slots: Slot[] = [];
	private slot: Slot | undefined;
	/** The current slot's mapped bytes. */
	private bytes: Uint8Array | undefined;
	/** The next free byte in the current slot. */
	private used = 0;
	/** The most that one use of a slot held or asked for, in the current window and in the last. */
	private windowPeak = 0;
	private lastWindowPeak = 0;
	/** The frames that the current window has counted. */
	private windowFrames = 0;
	/** The most that the current use of a slot asked for, including writes it had no room for. */
	private asked = 0;
	/** The targets of the copies that wait for the current slot to be unmapped. */
	private targets: (GPUBuffer | undefined)[] = new Array(INITIAL_COPIES).fill(undefined);
	/** The offsets and size of each waiting copy. */
	private fields = new Float64Array(INITIAL_COPIES * COPY_FIELDS);
	private waiting = 0;
	/** The slots the current frame copied from, which are mapped again once the frame is submitted. */
	private readonly flushed: (Slot | undefined)[] = new Array(MAX_SLOTS).fill(undefined);
	private flushedCount = 0;
	/** The frames for which the ring takes no slot, after the browser refused a slot's memory. */
	private restFrames = 0;
	/** True after the ring made a staging buffer, until `takeMadeBuffer` reads it. */
	private madeBuffer = false;

	/**
	 * `memory` counts the staging buffers' bytes with the rest of the backend's GPU memory. `building`
	 * says whether the browser builds pipelines now, during which the ring takes no uploads.
	 */
	constructor(
		private readonly device: GPUDevice,
		private readonly memory = new GpuMemory(),
		private readonly building = () => false,
	) {}

	/** True while copies wait for `flush`. */
	get pending(): boolean {
		return this.waiting > 0;
	}

	/**
	 * Copies `size` bytes of `source` from `sourceOffset` into this frame's staging buffer, and adds
	 * the copy into `target` at `targetOffset` to the waiting copies. Returns false when the ring has
	 * no room for it this frame; the caller then writes through the queue.
	 */
	write(
		target: GPUBuffer,
		targetOffset: number,
		source: ArrayBufferLike,
		sourceOffset: number,
		size: number,
	): boolean {
		if (!this.slot && !this.take(size)) return false;
		const slot = this.slot as Slot;
		const at = this.used;
		if (at + size > this.asked) this.asked = at + size;
		if (at + size > slot.capacity) return false;
		(this.bytes as Uint8Array).set(new Uint8Array(source, sourceOffset, size), at);
		if (this.waiting === this.targets.length) this.grow();
		const field = this.waiting * COPY_FIELDS;
		this.targets[this.waiting] = target;
		this.fields[field] = targetOffset;
		this.fields[field + 1] = at;
		this.fields[field + 2] = size;
		this.waiting++;
		// Copies between buffers start at multiples of 4 bytes.
		this.used = at + ((size + 3) & ~3);
		return true;
	}

	/**
	 * Unmaps the current staging buffer and records its waiting copies on `encoder`. Call it before
	 * any other command goes into the encoder, so the copies keep their place in the frame, and
	 * before the encoder is finished. Later uploads in the frame take another staging buffer.
	 */
	flush(encoder: GPUCommandEncoder): void {
		const slot = this.slot;
		if (!slot) return;
		slot.buffer.unmap();
		const { targets, fields } = this;
		for (let i = 0; i < this.waiting; i++) {
			const field = i * COPY_FIELDS;
			encoder.copyBufferToBuffer(
				slot.buffer,
				fields[field + 1] as number,
				targets[i] as GPUBuffer,
				fields[field] as number,
				fields[field + 2] as number,
			);
			targets[i] = undefined;
		}
		this.waiting = 0;
		this.slot = undefined;
		this.bytes = undefined;
		this.flushed[this.flushedCount++] = slot;
		if (this.asked > this.windowPeak) this.windowPeak = this.asked;
		this.asked = 0;
	}

	/** Counts a frame, so that the ring learns what recent frames needed. Call it once per frame. */
	endFrame(): void {
		if (this.restFrames > 0) this.restFrames--;
		if (++this.windowFrames < WINDOW_FRAMES) return;
		this.lastWindowPeak = this.windowPeak;
		this.windowPeak = 0;
		this.windowFrames = 0;
	}

	/** The capacities of the staging buffers, for tests. */
	capacities(): number[] {
		return this.slots.map((slot) => slot.capacity);
	}

	/** Asks for the staging buffers of the frame just submitted back, mapped, once the GPU is done. */
	afterSubmit(): void {
		for (let i = 0; i < this.flushedCount; i++) {
			const slot = this.flushed[i] as Slot;
			this.flushed[i] = undefined;
			slot.buffer.mapAsync(GPUMapMode.WRITE).then(slot.onMapped, slot.onFailed);
		}
		this.flushedCount = 0;
	}

	/** True once after the ring made a staging buffer, a one-time cost that route timing skips. */
	takeMadeBuffer(): boolean {
		const made = this.madeBuffer;
		this.madeBuffer = false;
		return made;
	}

	destroy(): void {
		for (const slot of this.slots) this.drop(slot);
		this.slots.length = 0;
		this.slot = undefined;
		this.bytes = undefined;
		this.targets.fill(undefined);
		this.waiting = 0;
		this.flushed.fill(undefined);
		this.flushedCount = 0;
	}

	/** Doubles the room for waiting copies, for frames with more staged uploads than any before. */
	private grow(): void {
		const count = this.targets.length * 2;
		const fields = new Float64Array(count * COPY_FIELDS);
		fields.set(this.fields);
		this.fields = fields;
		this.targets = this.targets.concat(new Array(count - this.targets.length).fill(undefined));
	}

	/**
	 * Takes a free slot for this frame. A free slot too small for recent frames is replaced by a
	 * bigger one, a free slot far larger than they need by a smaller one, and a new slot is made
	 * while the ring has room. No slot grows past the largest capacity.
	 *
	 * While pipelines build, the ring takes no slot, and it lets its free ones go, as the uploads then
	 * hold memory of the browser's instead. Safari asks its GPU process for the memory of a mapped
	 * buffer, and the call waits until that process has done the builds before it.
	 *
	 * A slot whose memory the browser refuses is destroyed with the other free ones, and the uploads go
	 * through the queue. The ring then rests for a while, since the refused call can have held the thread for many seconds.
	 */
	private take(size: number): boolean {
		if (size > MAX_CAPACITY) return false;
		if (this.building()) {
			this.dropFree();
			return false;
		}
		if (this.restFrames > 0) return false;
		const recent = Math.max(this.windowPeak, this.lastWindowPeak);
		const needed = Math.min(MAX_CAPACITY, Math.max(MIN_CAPACITY, recent, size));
		const fitting = 2 ** Math.ceil(Math.log2(needed));
		let slot: Slot | undefined;
		let small = -1;
		for (let i = this.slots.length - 1; i >= 0; i--) {
			const candidate = this.slots[i] as Slot;
			if (!candidate.free) continue;
			if (candidate.capacity > fitting * SHRINK_RATIO) {
				this.drop(candidate);
				this.slots.splice(i, 1);
				if (small > i) small--;
			} else if (candidate.capacity >= needed) slot ??= candidate;
			else small = i;
		}
		if (!slot) {
			if (small >= 0) {
				this.drop(this.slots[small] as Slot);
				this.slots.splice(small, 1);
			}
			if (this.slots.length >= MAX_SLOTS) return false;
			slot = this.create(fitting);
		}
		slot.free = false;
		try {
			this.bytes = new Uint8Array(mappedRange(slot.buffer, slot.capacity));
		} catch {
			// A device that is gone takes its mapped memory with it, before the engine hears of the
			// loss, and the recovery that follows makes a new ring. A device that lives on can refuse the
			// memory too, while Safari's GPU process is busy for long.
			this.restFrames = WINDOW_FRAMES;
			this.slots.splice(this.slots.indexOf(slot), 1);
			this.drop(slot);
			this.dropFree();
			return false;
		}
		this.slot = slot;
		this.used = 0;
		return true;
	}

	/** Destroys the buffers that no frame uses. */
	private dropFree(): void {
		for (let i = this.slots.length - 1; i >= 0; i--) {
			const slot = this.slots[i] as Slot;
			if (!slot.free) continue;
			this.drop(slot);
			this.slots.splice(i, 1);
		}
	}

	private create(capacity: number): Slot {
		const buffer = this.device.createBuffer({
			size: capacity,
			usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC,
			mappedAtCreation: true,
		});
		this.madeBuffer = true;
		this.memory.addBuffers(capacity);
		const slot: Slot = {
			buffer,
			capacity,
			free: true,
			onMapped: () => {
				slot.free = true;
			},
			// A lost device, a destroyed ring or a browser out of memory rejects the mapping. The slot is
			// gone for good, and its buffer gives its memory back.
			onFailed: () => {
				const index = this.slots.indexOf(slot);
				if (index < 0) return;
				this.slots.splice(index, 1);
				this.drop(slot);
			},
		};
		this.slots.push(slot);
		return slot;
	}

	/** Destroys a slot's buffer, and takes its bytes off the memory total. */
	private drop(slot: Slot): void {
		slot.buffer.destroy();
		this.memory.addBuffers(-slot.capacity);
	}
}
