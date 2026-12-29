// The parts of the scene that a cost run leaves out, by the address's `?without=`.
import type { SketchContext } from '@null3d/engine';

/**
 * The parts that `?without=` takes, with commas between them:
 *
 * - `trees`: the trees, their far cards and the square's old oaks.
 * - `scrub`: the bushes, the hedges, the wild scrub, the undergrowth and the climbing plants.
 * - `grass`: the banks' dry grass, the lawns, the crops, the flowers, the litter and the field stones.
 * - `town`: the houses, the roads, the walls, the harbor, the landmarks, their props and lamps, the
 *   pools' water and the cloth. The people and the vehicles stay.
 * - `sea`: the sea with its mirror, the surf and the foam.
 *
 * The land and the sky always draw.
 */
export const PARTS = ['trees', 'scrub', 'grass', 'town', 'sea'] as const;
export type Part = (typeof PARTS)[number];

/** Reads the parts to leave out. A word that names none throws, so a cost run never times the whole scene by mistake. */
export function partsWithout(words: string | null): ReadonlySet<Part> {
	const out = new Set<Part>();
	for (const word of (words ?? '').split(',').filter(Boolean)) {
		const part = PARTS.find((name) => name === word);
		if (!part) throw new Error(`island: ?without= has no part "${word}". Use ${PARTS.join(', ')}.`);
		out.add(part);
	}
	return out;
}

/** The parts of a scene that draw. */
type Drawn = { setVisible(visible: boolean): void };

const hidden = <T extends Drawn>(drawn: T): T => {
	drawn.setVisible(false);
	return drawn;
};

/**
 * The context to build a part with. A part that the address leaves out builds as always, so nothing
 * that reads it changes, and each mesh and batch of it stays hidden. Every other part gets the
 * sketch's own context.
 */
export function contextOf(
	ctx: SketchContext,
	part: Part,
	without: ReadonlySet<Part>,
): SketchContext {
	if (!without.has(part)) return ctx;
	const scene = new Proxy(ctx.scene, {
		get(own, key) {
			const value = Reflect.get(own, key, own);
			if (typeof value !== 'function') return value;
			const call = value.bind(own);
			if (key === 'createMesh' || key === 'createInstances')
				return (...given: unknown[]) => hidden(call(...given));
			// The grass on WebGPU: copies whose places a compute pass writes.
			if (key === 'addComputeInstances')
				return async (...given: unknown[]) => hidden(await call(...given));
			return call;
		},
	});
	return new Proxy(ctx, {
		get: (own, key) => (key === 'scene' ? scene : Reflect.get(own, key, own)),
	});
}
