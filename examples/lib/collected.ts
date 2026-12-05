// Collects what a demo builder creates, so a group that joins the scene after the first frame can
// stay hidden until its pipelines and textures are ready, and then show in one frame. Objects hide
// with `setVisible`. A batch is not an object, so it hides by its active row count: the count it
// was made with is restored on show.
import type {
	Group,
	InstanceBatch,
	Mesh,
	PrefabInstance,
	Scene,
	SketchContext,
} from '@null3d/engine';

/** An object that the demo can hide and show. */
type Hidable = Pick<Mesh | Group | PrefabInstance, 'setVisible'>;
/** A batch that the demo can hide by its row count. */
type Batched = Pick<InstanceBatch, 'count' | 'setActiveCount'>;

/** The scene calls whose results the collector follows. */
const CREATES = new Set<PropertyKey>(['createMesh', 'createGroup', 'instantiate']);

/** The objects and batches a builder made, and the calls that hide and show them together. */
export interface Collected {
	/** The scene to give the builder, in place of the sketch's own. */
	scene: Scene;
	/** How many creations the builder made. */
	readonly count: number;
	/** Hides every creation: objects with `setVisible`, batches with an active count of 0. */
	hide(): void;
	/** Shows every creation, and gives each batch the row count it was made with. */
	show(): void;
}

/**
 * Wraps `scene` so that a demo's builder records the objects and batches it makes. A group whose
 * content joins the scene later hides them, waits for `scene.warmUp()` and `engine.resident(group)`
 * together, and shows them once, so the content appears whole.
 */
export function collectCreations(scene: Scene): Collected {
	const objects: Hidable[] = [];
	const batches: Batched[] = [];
	const bound = new Map<PropertyKey, unknown>();
	let hidden = false;
	const record = (property: PropertyKey, args: unknown[]): unknown => {
		const creates = scene as unknown as Record<PropertyKey, (...a: unknown[]) => unknown>;
		const made = (creates[property] as (...a: unknown[]) => unknown).apply(scene, args);
		if (property === 'createInstances') batches.push(made as Batched);
		else objects.push(made as Hidable);
		return made;
	};
	const proxy = new Proxy(scene, {
		get(target, property) {
			if (CREATES.has(property) || property === 'createInstances')
				return (...args: unknown[]) => record(property, args);
			if (!bound.has(property)) {
				const value = Reflect.get(target, property, target);
				bound.set(property, typeof value === 'function' ? value.bind(target) : value);
			}
			return bound.get(property);
		},
	}) as Scene;
	return {
		scene: proxy,
		get count() {
			return objects.length + batches.length;
		},
		hide() {
			if (hidden) return;
			hidden = true;
			for (const object of objects) object.setVisible(false);
			for (const batch of batches) batch.setActiveCount(0);
		},
		show() {
			if (!hidden) return;
			hidden = false;
			for (const object of objects) object.setVisible(true);
			for (const batch of batches) batch.setActiveCount(batch.count);
		},
	};
}

/**
 * The sketch context that gives a builder `scene` instead of the sketch's own, so the same builder
 * records what it creates. Every other field reads from the sketch's context.
 */
export function withScene(ctx: SketchContext, scene: Scene): SketchContext {
	const context = Object.create(ctx) as SketchContext;
	Object.defineProperty(context, 'scene', { value: scene, enumerable: true });
	return context;
}
