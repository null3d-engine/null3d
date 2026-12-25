// The pipelines that the lists building other presets ahead asked for, outside a stall's hold,
// that still build, so the calibration can tell when one preset's builds ahead have ended.

/** Each such pipeline, by id, with a bit for each preset whose list created or drew with it. */
export class AheadWaits {
	private readonly presets = new Map<number, number>();

	/** Notes each of `ids` for the preset of index `preset`. */
	note(ids: Iterable<number>, preset: number): void {
		const bit = 1 << preset;
		for (const id of ids) this.presets.set(id, (this.presets.get(id) ?? 0) | bit);
	}

	/**
	 * A bit for each preset, by index, with a pipeline that `builds` finds still building. It forgets
	 * each pipeline that has built, failed or been destroyed.
	 */
	waiting(builds: (id: number) => boolean): number {
		let presets = 0;
		for (const [id, bits] of this.presets) {
			if (!builds(id)) this.presets.delete(id);
			else presets |= bits;
		}
		return presets;
	}
}
