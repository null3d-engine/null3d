// The small hatchback that the demos share with the Island: a built model with worn paint, windows
// that show the cabin, and four wheels that turn. It stands with its tires on the ground under the
// origin, and its nose looks along +z.
import type { Group, Material, Mesh, Object3D, SketchContext } from '@null3d/engine';
import { LIFE_MODEL } from '../showcase/island/models';
import { vehicleGlass, vehiclePaint, vehicleTrim } from '../showcase/island/surfaces';
import { type Part, partsOf } from './blender-models';

/** The radius of its wheels, and where they touch the ground: along x, then z, in meters. */
const RADIUS = 0.29;
export const TIRES = [
	['wheel-fl', 0.655, 1.13],
	['wheel-fr', -0.655, 1.13],
	['wheel-bl', 0.655, -1.05],
	['wheel-br', -0.655, -1.05],
] as const;

/** A car that a demo drives. */
export interface Hatchback {
	/** The group that carries the car. Move and turn it to drive. */
	readonly root: Group;
	/** The painted body, whose bounds hold the whole car, for a light's hero shadow. */
	readonly hull: Mesh;
	/** Turns the wheels by the way driven, in meters, and the front pair to `steer`, in radians. */
	roll(way: number, steer?: number): void;
}

/** Loads the car and stands it at the origin, painted in a linear color. */
export async function loadHatchback(
	ctx: SketchContext,
	color: readonly [number, number, number],
): Promise<Hatchback> {
	const { scene, assets } = ctx;
	const part = partsOf(await assets.loadGltf(LIFE_MODEL, { anisotropy: 8 }));
	const root = scene.createGroup({ position: [0, 0, 0] });
	const trim = vehicleTrim(ctx);
	const stand = ({ mesh, position, rotation, scale }: Part, material: Material, parent: Object3D) =>
		scene.createMesh({
			mesh,
			material,
			parent,
			position: [...position],
			rotation: [...rotation],
			scale: [...scale],
			castShadows: true,
			receiveShadows: true,
		});
	const paint = vehiclePaint(ctx);
	paint.set({ color: [...color] });
	const shell = part('hatchback-hull');
	const hull = stand(shell, paint, root);
	// Bounds count in the mesh's own units, which the file keeps as whole numbers.
	const [at, unit] = [shell.position, shell.scale[0]];
	hull.setBounds([-at[0] / unit, (0.7 - at[1]) / unit, -at[2] / unit], 2.1 / unit);
	stand(part('hatchback-glass'), vehicleGlass(ctx), root);
	stand(part('hatchback-trim'), trim, root);
	const wheels = TIRES.map(([name, x, z]) => {
		const axle = scene.createGroup({ parent: root, position: [x, RADIUS, z] });
		// The file places each wheel on the car, so it steps back to turn about its own axle.
		const wheel = part(`hatchback-${name}`);
		const [px, py, pz] = wheel.position;
		stand({ ...wheel, position: [px - x, py - RADIUS, pz - z] } as Part, trim, axle);
		return axle;
	});
	return {
		root,
		hull,
		roll(way, steer = 0) {
			for (let k = 0; k < wheels.length; k++)
				wheels[k]?.setRotationEuler(way / RADIUS, k < 2 ? steer : 0, 0);
		},
	};
}
