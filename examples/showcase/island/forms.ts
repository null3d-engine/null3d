// The code-built town: every form that the town's plan places, and where its copies stand. The model
// files replace most of these forms, and the scanned surfaces dress the rest. The page's loading card
// hides the island until those files have ended their loads. So a form here holds its rows alone, and
// becomes a batch only at the end, with its last material, if no model took its place. A form that a
// model replaced costs no mesh, no texture and no shader build.
import {
	type InstanceBatch,
	type InstanceOptions,
	type Material,
	type MeshArrays,
	quat,
	type SketchContext,
} from '@null3d/engine';

/** Builds a mesh's arrays when the mesh is needed. */
export type BuildArrays = () => MeshArrays;

/** How the copies of a form draw. A material that a function gives is made when the form stands. */
export interface FormOptions extends Omit<InstanceOptions, 'material' | 'colors'> {
	readonly material: Material | (() => Material);
	/** The plainer mesh that far copies draw, and the error in meters that it adds. */
	readonly far?: { readonly mesh: BuildArrays; readonly error: number };
}

/** One form of the code-built town and the rows of its copies. */
export class Form {
	readonly positions: Float32Array;
	readonly rotations: Float32Array;
	readonly scales: Float32Array;
	/** Each copy's tint, white at first. */
	readonly colors: Float32Array;
	private material: FormOptions['material'];
	private options: Omit<FormOptions, 'material'>;
	/** Whether a model took the form's place, or the form stands already. */
	private done = false;

	constructor(
		private readonly mesh: BuildArrays,
		readonly count: number,
		{ material, ...options }: FormOptions,
	) {
		this.positions = new Float32Array(count * 3);
		this.rotations = new Float32Array(count * 4);
		this.scales = new Float32Array(count * 3).fill(1);
		this.colors = new Float32Array(count * 4).fill(1);
		for (let k = 3; k < count * 4; k += 4) this.rotations[k] = 1;
		this.material = material;
		this.options = options;
	}

	/** Dresses the form, in place of the material that it was planned with. */
	setMaterial(material: Material): void {
		this.material = material;
	}

	/** Puts the form's copies on the layers of a mask. */
	setLayers(layers: number): void {
		this.options = { ...this.options, layers };
	}

	/** Takes the form out of the town, because a model stands over its rows. */
	destroy(): void {
		this.done = true;
	}

	/** Stands the form's copies once, unless a model replaced them. */
	stand({ scene, geometry }: SketchContext): InstanceBatch | undefined {
		if (this.done || this.count === 0) return undefined;
		this.done = true;
		const { material } = this;
		const { far, ...options } = this.options;
		const mesh = geometry.fromArrays(this.mesh());
		if (far) mesh.setLevels([{ mesh: geometry.fromArrays(far.mesh()), error: far.error }]);
		// Every form has a color per copy, so the forms and the models share the shaders' builds.
		const batch = scene.createInstances(mesh, this.count, {
			...options,
			material: typeof material === 'function' ? material() : material,
			colors: true,
		});
		batch.positions.set(this.positions);
		batch.rotations.set(this.rotations);
		batch.scales.set(this.scales);
		batch.colors?.set(this.colors);
		batch.markDirty();
		return batch;
	}
}

/** Makes a value at the first call, and gives the same one to every later call. */
export function shared<T>(make: () => T): () => T {
	let made: { value: T } | undefined;
	return () => {
		made ??= { value: make() };
		return made.value;
	};
}

/** The rows of a form or of a batch. */
export type Rows = Pick<InstanceBatch, 'positions' | 'rotations' | 'scales' | 'colors'>;

/** Writes one copy's place, its turn about the vertical, its tint and its size. */
export function row(
	rows: Rows,
	k: number,
	x: number,
	y: number,
	z: number,
	yaw: number,
	color?: readonly number[],
	scale = 1,
): void {
	const turn = quat.create();
	quat.fromEuler(turn, 0, yaw, 0);
	rows.positions.set([x, y, z], k * 3);
	rows.rotations.set(turn, k * 4);
	rows.scales.set([scale, scale, scale], k * 3);
	if (color) rows.colors?.set(color, k * 4);
}
