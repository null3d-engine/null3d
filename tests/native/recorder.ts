// Records everything that TypeScript and the WebAssembly core do to each other: each call with its
// arguments, result and error, each byte that TypeScript writes into engine memory between two
// calls, and each byte that the core leaves behind the addresses it gave. The native player
// (play.cpp) then does the same to the native core, and compares.
//
// Addresses differ between two builds, so a recording holds none. A region stands for the bytes
// behind one address, and takes its name from the call that gave the address. A region's bytes join
// the recording when TypeScript first views them, or at the call for the calls in `REGION_BYTES`.

import * as G from '../../packages/engine/src/generated/gpu';
import { holdsAttribute, PLANNED_ATTRIBUTES } from '../../packages/engine/src/scene/level-words';
import type { CoreGlue } from '../../packages/engine/src/shared/core';
import { MemoryViews, type ViewConstructor } from '../../packages/engine/src/shared/memory-views';
import { MAGIC, Output, Step, Value } from './format';
import {
	BRIEF,
	givesAddress,
	LOOSE_RESULTS,
	MOVING,
	PASS_READ_RING,
	REGION_BYTES,
	REGION_ENDS,
	TEXEL_BYTES,
	TEXTURE_FORMAT_ARGUMENT,
	UNCHECKED,
} from './regions';

type Argument = number | boolean | string | Float32Array;
type AnyCall = (...values: Argument[]) => unknown;

/** The bytes behind one address that the core gave. */
interface Region {
	id: number;
	name: string;
	address: number;
	/** The bytes as the recording last had them, or empty while nothing views the region. */
	known: Uint8Array<ArrayBuffer>;
}

/** Runs of equal bytes at most this long stay inside one changed range. */
const JOIN = 32;

/** The ranges where `now` differs from `before`, two arrays of one length, as starts and ends. */
function changes(before: Uint8Array, now: Uint8Array): [number, number][] {
	const ranges: [number, number][] = [];
	if (Buffer.compare(before, now) === 0) return ranges;
	for (let k = 0; k < now.length; k++) {
		if (before[k] === now[k]) continue;
		const last = ranges.at(-1);
		if (last && k - last[1] <= JOIN) last[1] = k + 1;
		else ranges.push([k, k + 1]);
	}
	return ranges;
}

/** Records one core. */
export class Recorder {
	/** The core's calls, which record themselves. */
	readonly glue: CoreGlue;
	/** The calls made so far, and the names of those that worked. */
	calls = 0;
	/**
	 * A call works only while the thread's last error is clear and leaves it clear. Success does not
	 * clear a stale error, so a call made while one remains cannot show that it worked.
	 */
	readonly succeeded = new Set<string>();
	/** Whether a call that fails ends the recording, for a script whose calls must all work. */
	strict = false;
	/** The lists of draws recorded, and the bytes that they upload. */
	drawLists = 0;
	uploadBytes = 0;

	private readonly out = new Output();
	private readonly places: Map<string, number>;
	private readonly regions = new Map<string, Region>();
	private names: string[] = [];
	private moved = 0;
	/** The layers of each texture, and the bytes of a texel, by the texture's handle. */
	private readonly textures = new Map<number, { depth: number; texel: number }>();
	private lists = [0, 0];
	private error = '';
	private readonly restoreView: () => void;

	/** `core` is the core's generated module, and `names` gives every function that it exports. */
	constructor(
		private readonly core: CoreGlue,
		private readonly memory: WebAssembly.Memory,
		names: readonly string[],
		provenance: {
			build: string;
			wasmPath: string;
			sha256: string;
			stamp: string;
			threaded: boolean;
		},
	) {
		this.places = new Map(names.map((name, place) => [name, place]));
		this.out.u32(MAGIC);
		this.out.text(provenance.build);
		this.out.text(provenance.wasmPath);
		this.out.text(provenance.sha256);
		this.out.text(provenance.stamp);
		this.out.u32(provenance.threaded ? 1 : 0);
		this.out.u32(names.length);
		for (const name of names) this.out.text(name);
		const recorded: Record<string, unknown> = {};
		for (const name of names)
			recorded[name] = (...values: Argument[]) => this.call(name as keyof CoreGlue, values);
		this.glue = { ...core, ...recorded } as CoreGlue;
		// Every typed view of a memory comes from this one method, so it tells which bytes behind an
		// address TypeScript reads and writes.
		const recorder = this;
		const made = MemoryViews.prototype.view;
		MemoryViews.prototype.view = function <T>(
			this: MemoryViews,
			type: ViewConstructor<T>,
			address: number,
			length: number,
		): T {
			if (this.memory === memory)
				recorder.watch(address, length * (type as unknown as typeof Uint8Array).BYTES_PER_ELEMENT);
			return made.call(this, type, address, length) as T;
		};
		this.error = [core.lastErrorCode(), core.lastErrorDetail(0), core.lastErrorDetail(1)].join();
		this.restoreView = () => {
			MemoryViews.prototype.view = made;
		};
	}

	/** Names the steps that follow, for the player's messages. */
	part(name: string): void {
		this.out.u8(Step.Part);
		this.out.text(name);
	}

	/** Ends the recording, and returns its file. */
	finish(): Uint8Array {
		this.takeWrites();
		this.compareAll();
		this.restoreView();
		this.out.u8(Step.End);
		return this.out.finish();
	}

	/** The bytes at `address`, which the recording has from now on. */
	bytes(address: number, length: number): Uint8Array<ArrayBuffer> {
		this.watch(address, length);
		return new Uint8Array(this.memory.buffer as ArrayBuffer, address, length);
	}

	/** Calls `name`, for a test that gives its arguments as a list. */
	call(name: keyof CoreGlue, values: readonly Argument[]): unknown {
		const place = this.places.get(name);
		if (place === undefined) throw new Error(`the core exports no ${name}`);
		this.takeWrites();
		if (name === 'destroyEngine') this.forget('');
		// The call that turns a texture's rows takes bytes at a place among them, and leaves them there.
		if (name !== 'turnRows') for (const brief of BRIEF) this.forget(brief);
		for (const ended of REGION_ENDS[name] ?? []) {
			this.forget(`${ended}(${values[0]})`);
			this.forget(`${ended}(${values[0]},`);
		}
		const { out } = this;
		out.u8(Step.Call);
		out.u32(place);
		out.u8(values.length);
		for (const [k, value] of values.entries()) this.argument(name, k, value);
		const result = (this.core[name] as AnyCall)(...values);
		this.calls++;
		const gaveAddress = givesAddress(name, values) && result !== 0;
		if (gaveAddress) this.address(name, values, result as number);
		else if (LOOSE_RESULTS.has(name)) out.u8(Value.Any);
		else if (result === undefined) out.u8(Value.Nothing);
		else if (typeof result === 'string') {
			out.u8(Value.Text);
			out.text(result);
		} else {
			out.u8(Value.Number);
			out.f64(Number(result));
		}
		const { core } = this;
		const before = this.error;
		const error = [core.lastErrorCode(), core.lastErrorDetail(0), core.lastErrorDetail(1)];
		for (const word of error) out.u32(word);
		const failed = error.join() !== before;
		const wasClear = before === '0,0,0';
		this.error = error.join();
		if (!failed && wasClear) this.succeeded.add(name);
		else if (failed && this.strict)
			throw new Error(`${name}(${values.join()}) failed: ${this.error}`);
		if (gaveAddress)
			this.watch(result as number, this.bytesBehind(name, values as number[], result as number));
		if (TEXTURE_FORMAT_ARGUMENT[name] !== undefined)
			this.textures.set(result as number, {
				depth: name === 'createCubeTexture' ? 6 : (values[2] as number),
				texel: TEXEL_BYTES[values[TEXTURE_FORMAT_ARGUMENT[name]] as number] ?? 0,
			});
		if (name === 'drawListAddress') this.lists[(values[0] as number) & 1] = result as number;
		if (name === 'drawListWords') this.drawList((values[0] as number) & 1, result as number);
		this.takeMoves();
		this.takeResults();
		if (name === 'recordFrame') this.compareAll();
		return result;
	}

	private argument(name: string, k: number, value: Argument): void {
		const { out } = this;
		if (typeof value === 'string') {
			out.u8(Value.Text);
			out.text(value);
		} else if (value instanceof Float32Array) {
			out.u8(Value.Floats);
			out.u32(value.length);
			for (const v of value) out.f64(v);
		} else if (name === 'turnRows' && k === 0) {
			const region = this.regionAt(value as number);
			out.u8(Value.Address);
			out.u32(region.id);
			out.u32((value as number) - region.address);
		} else {
			out.u8(Value.Number);
			out.f64(Number(value));
		}
	}

	/** Records an address that a call gave, as a region's start. */
	private address(name: string, values: readonly Argument[], address: number): void {
		const key = `${name}(${values.join()})`;
		let region = this.regions.get(key);
		if (region === undefined) {
			region = { id: this.names.length, name: key, address, known: new Uint8Array(0) };
			this.names.push(key);
			this.regions.set(key, region);
		}
		region.address = address;
		// The bytes may lie elsewhere now, so the player takes all of them again.
		region.known = new Uint8Array(0);
		this.out.u8(Value.Address);
		this.out.u32(region.id);
		this.out.text(key);
	}

	/** The bytes behind the address that a call gave, where the call tells them. */
	private bytesBehind(name: string, values: readonly number[], address: number): number {
		if (name === 'meshPlanningPart') return this.planningPartBytes(address);
		if (name === 'passReadAddress') return PASS_READ_RING * this.core.passReadStride();
		const texture = this.textures.get(values[0] as number);
		const [, a = 0, b = 0, width = 0, height = 0] = values;
		if (name === 'setTextureData' && texture) return a * b * texture.depth * texture.texel;
		if (name === 'setTextureRegion' && texture) return width * height * texture.texel;
		return REGION_BYTES[name]?.(values) ?? 0;
	}

	/** The bytes of a mesh's planning part, from the six words that its header starts with. */
	private planningPartBytes(address: number): number {
		const head = new Uint32Array(this.memory.buffer as ArrayBuffer, address, 6);
		const format = head[3] as number;
		const vertices = head[4] as number;
		const indices = head[5] as number;
		let floats = 0;
		for (const [location, size] of PLANNED_ATTRIBUTES)
			if (holdsAttribute(format, location)) floats += size;
		return (6 + vertices * (1 + floats) + indices) * 4;
	}

	/** The region that an address lies in: the one that starts last at or before it. */
	private regionAt(address: number): Region {
		let found: Region | undefined;
		for (const region of this.regions.values())
			if (region.address <= address && (found === undefined || region.address >= found.address))
				found = region;
		if (found === undefined) throw new Error(`no call gave an address at or before ${address}`);
		return found;
	}

	/** Takes the bytes at an address into the recording. */
	private watch(address: number, length: number): void {
		if (length === 0) return;
		const region = this.regionAt(address);
		if (UNCHECKED.some((name) => region.name.startsWith(name))) return;
		const reach = address - region.address + length;
		if (reach > region.known.length) this.check(region, reach);
	}

	/** Has the player compare a region over `length` bytes. */
	private check(region: Region, length: number): void {
		const now = new Uint8Array(this.memory.buffer as ArrayBuffer, region.address, length).slice();
		const before = new Uint8Array(length);
		before.set(region.known);
		const { out } = this;
		out.u8(Step.Check);
		out.u32(region.id);
		out.u32(length);
		const ranges = changes(before, now);
		out.u32(ranges.length);
		for (const [start, end] of ranges) {
			out.u32(start);
			out.block(now.subarray(start, end));
		}
		region.known = now;
	}

	/** Records what TypeScript wrote since the last call. */
	private takeWrites(): void {
		const memory = new Uint8Array(this.memory.buffer as ArrayBuffer);
		for (const region of this.regions.values()) {
			const { address, known } = region;
			if (known.length === 0) continue;
			const now = memory.subarray(address, address + known.length);
			for (const [start, end] of changes(known, now)) {
				this.out.u8(Step.Write);
				this.out.u32(region.id);
				this.out.u32(start);
				this.out.block(now.subarray(start, end));
				known.set(now.subarray(start, end), start);
			}
		}
	}

	/** Records the regions that the call changed. */
	private takeResults(): void {
		const memory = new Uint8Array(this.memory.buffer as ArrayBuffer);
		for (const region of this.regions.values()) {
			const { address, known } = region;
			if (
				known.length > 0 &&
				Buffer.compare(known, memory.subarray(address, address + known.length))
			)
				this.check(region, known.length);
		}
	}

	/** Has the player compare every region, so a byte that only the native core changed shows too. */
	private compareAll(): void {
		for (const region of this.regions.values()) {
			if (region.known.length === 0) continue;
			this.out.u8(Step.Same);
			this.out.u32(region.id);
		}
	}

	/** Forgets every view once the core moved viewed arrays, as TypeScript makes its views again. */
	private takeMoves(): void {
		const at = this.core.arraysMovedAddress();
		const moved = new Uint32Array(this.memory.buffer, at, 1)[0] as number;
		if (moved === this.moved) return;
		this.moved = moved;
		for (const name of MOVING) this.forget(name);
	}

	/**
	 * Takes the regions whose name starts with `start` out of the recording until a call gives their
	 * address again. Something else may take their place in memory until then.
	 */
	private forget(start: string): void {
		for (const region of this.regions.values())
			if (region.name.startsWith(start)) {
				region.known = new Uint8Array(0);
				region.address = Number.POSITIVE_INFINITY;
			}
	}

	/**
	 * Records a frame's draw list: its words, with 0 for each address, and the bytes behind each
	 * address that the thread that draws reads.
	 */
	private drawList(parity: number, length: number): void {
		const address = this.lists[parity] as number;
		const words = new Uint32Array(this.memory.buffer, address, length).slice();
		const sources: { at: number; from: number; bytes: number }[] = [];
		for (let i = 0; i < length; ) {
			const header = words[i] as number;
			const op = header & 0xff;
			const a = i + 1;
			const word = (k: number) => words[a + k] as number;
			if (op === G.OP_WRITE_BUFFER) sources.push({ at: a + 2, from: word(2), bytes: word(3) });
			else if (op === G.OP_WRITE_TEXTURE)
				sources.push({ at: a + 8, from: word(8), bytes: word(9) });
			else if (op === G.OP_MULTI_DRAW_INDEXED)
				for (const k of [1, 2, 3]) sources.push({ at: a + k, from: word(k), bytes: 4 * word(0) });
			else if (op === G.OP_READ_BUFFER) sources.push({ at: a + 3, from: word(3), bytes: word(2) });
			if (header >>> 8 === 0) throw new Error(`the draw list has an empty command at word ${i}`);
			i += header >>> 8;
		}
		for (const source of sources) words[source.at] = 0;
		const { out } = this;
		out.u8(Step.DrawList);
		out.u32(parity);
		out.block(new Uint8Array(words.buffer));
		out.u32(sources.length);
		for (const { at, from, bytes } of sources) {
			out.u32(at);
			out.block(new Uint8Array(this.memory.buffer as ArrayBuffer, from, bytes));
			this.uploadBytes += bytes;
		}
		this.drawLists++;
	}
}
