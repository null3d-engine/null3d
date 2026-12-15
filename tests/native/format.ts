// The file of one recording, which the recorder writes and the native player (play.cpp) reads.
// Numbers are little-endian. The file starts with the magic number, the provenance of the
// WebAssembly core, the calls' names, and the names of the recorded parts; the steps follow until
// the end step.

/** The first word of each recording. Change it with the format. */
export const MAGIC = 0x326c_6c70;

/** What a step does. */
export enum Step {
	/** The recording's last step. */
	End = 0,
	/** Calls the core, and compares its result and this thread's last error. */
	Call = 1,
	/** Writes bytes into a region, as TypeScript does between calls. */
	Write = 2,
	/** Gives the changes of a region's bytes, and compares the whole region. */
	Check = 3,
	/** Compares a region whose bytes stayed the same. */
	Same = 4,
	/** Compares a frame's draw list, and the bytes behind each address in it. */
	DrawList = 5,
	/** Names the part that the steps after it belong to. */
	Part = 6,
}

/** What an argument or a result holds. */
export enum Value {
	/** No value. */
	Nothing = 0,
	/** A 64-bit float, which holds each number that JavaScript passes or takes. */
	Number = 1,
	/** Text in UTF-8, after its length in bytes. */
	Text = 2,
	/** 32-bit floats, after their count. */
	Floats = 3,
	/** A place in a region: the region's id and the offset from its start in bytes. */
	Address = 4,
	/** A result that may differ between two builds or two runs. */
	Any = 5,
}

/** A file in memory that grows as a recording writes it. */
export class Output {
	private bytes = new Uint8Array(1 << 20);
	private view = new DataView(this.bytes.buffer);
	private at = 0;

	private room(more: number): void {
		if (this.at + more <= this.bytes.length) return;
		const grown = new Uint8Array(Math.max(this.bytes.length * 2, this.at + more));
		grown.set(this.bytes.subarray(0, this.at));
		this.bytes = grown;
		this.view = new DataView(grown.buffer);
	}

	u8(value: number): void {
		this.room(1);
		this.view.setUint8(this.at, value);
		this.at += 1;
	}

	u32(value: number): void {
		this.room(4);
		this.view.setUint32(this.at, value, true);
		this.at += 4;
	}

	f64(value: number): void {
		this.room(8);
		this.view.setFloat64(this.at, value, true);
		this.at += 8;
	}

	/** Bytes after their count. */
	block(bytes: Uint8Array): void {
		this.u32(bytes.length);
		this.room(bytes.length);
		this.bytes.set(bytes, this.at);
		this.at += bytes.length;
	}

	text(text: string): void {
		this.block(new TextEncoder().encode(text));
	}

	/** The bytes so far. */
	finish(): Uint8Array {
		return this.bytes.subarray(0, this.at);
	}
}
