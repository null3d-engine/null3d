// The pipelines that the lists building other presets ahead asked for: those that still build,
// outside a stall's hold, so the calibration can tell when one preset's builds ahead have ended, and
// those that a list of the scene may create again.

/** Each such pipeline, by id, with a bit for each preset whose list created or drew with it. */
export class AheadWaits {
	private readonly presets = new Map<number, number>();

	/** `builds` answers whether the pipeline of an id still builds. */
	constructor(private readonly builds: (id: number) => boolean) {}

	/** Notes each of `ids` for the preset of index `preset`. */
	note(ids: Iterable<number>, preset: number): void {
		const bit = 1 << preset;
		for (const id of ids) this.presets.set(id, (this.presets.get(id) ?? 0) | bit);
	}

	/**
	 * A bit for each preset, by index, with a pipeline that still builds. It forgets each pipeline
	 * that has built, failed or been destroyed. The frames ask each time, so with nothing noted it
	 * returns before it walks the map, and allocates nothing.
	 */
	waiting(): number {
		if (this.presets.size === 0) return 0;
		let presets = 0;
		for (const [id, bits] of this.presets) {
			if (!this.builds(id)) this.presets.delete(id);
			else presets |= bits;
		}
		return presets;
	}
}

/**
 * The pipelines that lists building ahead created, with the operands of each command. Where the
 * builds stall, the core cannot tell which of them the backend holds, so the first list of the scene
 * that wants one creates it again.
 */
export class AheadCreations {
	private readonly commands = new Map<number, Uint32Array>();

	/** Notes the create command with the operands at `a`, of a list that builds ahead. */
	note(words: Uint32Array, a: number): void {
		this.commands.set(words[a] as number, words.slice(a, a - 1 + ((words[a - 1] as number) >>> 8)));
	}

	/**
	 * True when the create command with the operands at `a`, of a list of the scene, names a pipeline
	 * that a list building ahead created with the same operands, and that no such command took yet.
	 */
	takes(words: Uint32Array, a: number): boolean {
		if (this.commands.size === 0) return false;
		const id = words[a] as number;
		const first = this.commands.get(id);
		if (!first) return false;
		this.commands.delete(id);
		return first.every((word, k) => words[a + k] === word);
	}

	/** Forgets a pipeline that a list destroyed. */
	forget(id: number): void {
		this.commands.delete(id);
	}
}
