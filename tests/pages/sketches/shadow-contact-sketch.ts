// Car-sized boxes standing on a street under the S4 town's sun, to show where their shadows meet
// them. The ground receives shadows and casts none, as S4's street does. The small shadow map gives
// the last of the three cascades texels of about the size that S4's last cascade has.
//
// ?view= picks the camera. `top`, the default, looks down from 100 m through a narrow lens, so the
// boxes stand in the last cascade. `near` stands at eye height a few meters from a box, in the
// first cascade, and `far` looks at the same box from about 100 m away and 45 m up, in the last
// one. Both look at the side where the shadow falls, so the line where it meets the box shows.
// `turn` looks at that side from 27 m away, just past where the first cascade ends. ?yaw=<degrees>
// turns the camera left on the spot. From about 17 degrees, the box's distance along the view falls
// inside the first cascade, while its distance from the camera stays the same. `lit` stands at eye
// height on the sun's side, where the box's lit sides face it, one of them at 19 degrees to the
// sun's light. ?groundCasts makes the ground cast shadows too, as a slab 20 cm thick, whose top
// then compares with its own bottom. ?slabs stands the boxes on a pavement slab 20 cm thick that
// casts shadows, as S4's sidewalks do, on the ground that casts none.
//
// ?sun=<degrees> raises the sun that many degrees above the horizon, from the same side, instead
// of S4's 54 degrees. ?filter=5 blends shadows over 5 x 5 texels instead of 3 x 3.
//
// ?moving adds a blue box that drives to and fro along x, dynamic, behind the still red ones. It
// moves a fixed step in each frame, 10 m/s at 60 frames a second, so a slow GPU reads the box
// where a fast one does. ?far=<n> sets the frames between two draws of a far cascade, 1 by
// default, and turns off the governor, which would lengthen it. Far cascades follow moving casters
// on every preset, and ?follow=preset leaves that to the preset's own `followMovingCasters` instead.
// ?sway stands that box still and moves its vertices to and fro in its material's WGSL instead, at
// the same speed by the sketch's clock. The material tells the engine the speed that ?sway= gives,
// in meters a second, or none for `unknown`.
// ?bias= and ?normalBias= set the light's biases, and ?mapSize= the shadow map's texels on each
// side, 512 by default.
import { defineSketch } from '@null3d/engine';
import { CONTACT_AIM_HEIGHT, CONTACT_TURN } from '../lib/shadow-turn';

const params = new URL(import.meta.url).searchParams;
/** The frames between two draws of a far cascade, from the sketch module's ?far switch. */
const FAR = Number(params.get('far') ?? 1);
/** The light's shadow biases from the sketch module's ?bias and ?normalBias switches, if any. */
const BIASES = {
	...(params.has('bias') && { bias: Number(params.get('bias')) }),
	...(params.has('normalBias') && { normalBias: Number(params.get('normalBias')) }),
};
/** True when the sketch module's ?follow=preset switch keeps the preset's `followMovingCasters`. */
const PRESET_FOLLOWS = params.get('follow') === 'preset';
/** True when the sketch module's ?moving switch adds the driving box. */
const MOVING = params.has('moving');
/** The speed that the swaying box's material tells the engine, or null for a box that drives. */
const SWAY = params.get('sway');
/** Texels on each side of the shadow map, from the sketch module's ?mapSize switch. */
const MAP_SIZE = Number(params.get('mapSize') ?? 512);
/** True when the sketch module's ?groundCasts switch makes the ground cast shadows. */
const GROUND_CASTS = params.has('groundCasts');
/** True when the sketch module's ?slabs switch stands the boxes on a pavement slab. */
const SLABS = params.has('slabs');
/** The texels on each side of the shadow filter's square, from the sketch module's ?filter switch. */
const FILTER = params.get('filter') === '5' ? 5 : 3;
/** S4's sun: the direction of its light. */
const S4_SUN = [-0.6, -1, -0.4] as const;

/** The sun's direction, raised `?sun=` degrees above the horizon from S4's side, or S4's own. */
function sunDirection(): [number, number, number] {
	const degrees = params.get('sun');
	if (degrees === null) return [...S4_SUN];
	const elevation = (Number(degrees) * Math.PI) / 180;
	const level = Math.cos(elevation) / Math.hypot(S4_SUN[0], S4_SUN[2]);
	return [S4_SUN[0] * level, -Math.sin(elevation), S4_SUN[2] * level];
}

/** A car's size along x, y and z, in meters: S4's commonest vehicle. */
const CAR = [4.2, 1.5, 1.8] as const;
/** The pavement slab under the boxes: its center over the ground and its size, in meters. */
const SLAB = { center: [-3, 3] as const, size: [30, 0.2, 22] as const };
/** The box that the near and far views look at, where it stands on the ground. */
const WATCHED = [1, 0, 3] as const;
/** How far the driving box goes from the middle each way, and its step in each frame, in meters. */
const DRIVE = { reach: 8, step: 10 / 60 } as const;

/** Each view's lens and where it stands, relative to the watched box. */
const VIEWS = {
	top: { fov: 10, from: [-1, 100, 9] },
	near: { fov: 50, from: [-5, 1.7, -6] },
	far: { fov: 6, from: [-50, 45, -70] },
	turn: { fov: CONTACT_TURN.fovDegrees, from: CONTACT_TURN.from },
	lit: { fov: 50, from: [6, 1.7, 7] },
} as const;
/** How far the camera turns left on the spot, in degrees, from the sketch module's ?yaw switch. */
const YAW = (Number(params.get('yaw') ?? 0) * Math.PI) / 180;

export default defineSketch(({ scene, materials, geometry, quality, time }) => {
	// Moving casters keep far cascades drawing, so the driving box's shadow follows it wherever the
	// calibration places the test's browser, unless the page asks for the preset's own setting.
	quality.set({
		farCascadeInterval: FAR,
		...(!PRESET_FOLLOWS && { followMovingCasters: true }),
		governor: false,
		shadowFilter: FILTER,
	});
	scene.setBackground('#202830');
	const view = VIEWS[(params.get('view') ?? 'top') as keyof typeof VIEWS];
	const [x, y, z] = WATCHED;
	// The target turns around the camera's vertical axis.
	const [dx, dz] = [-view.from[0], -view.from[2]];
	const [cos, sin] = [Math.cos(YAW), Math.sin(YAW)];
	const position = [x + view.from[0], y + view.from[1], z + view.from[2]] as const;
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: view.fov,
			position,
			target: [
				position[0] + cos * dx + sin * dz,
				y + CONTACT_AIM_HEIGHT,
				position[2] - sin * dx + cos * dz,
			],
			near: 0.5,
			far: 400,
		}),
	);
	scene.createDirectionalLight({
		direction: sunDirection(),
		color: '#ffffff',
		intensity: 3,
		castShadows: true,
		shadow: { cascades: 3, mapSize: MAP_SIZE, distance: 200, ...BIASES },
	});
	scene.createAmbientLight({ color: '#ffffff', intensity: 0.4 });

	scene.createMesh({
		mesh: geometry.box({ width: 300, height: 0.2, depth: 300 }),
		material: materials.standard({ color: '#c8ccd0' }),
		position: [0, -0.1, 0],
		receiveShadows: true,
		castShadows: GROUND_CASTS,
	});
	const base = SLABS ? SLAB.size[1] : 0;
	if (SLABS)
		scene.createMesh({
			mesh: geometry.box({ width: SLAB.size[0], height: SLAB.size[1], depth: SLAB.size[2] }),
			material: materials.standard({ color: '#b9b6ae' }),
			position: [SLAB.center[0], base / 2, SLAB.center[1]],
			receiveShadows: true,
			castShadows: true,
		});
	const car = geometry.box({ width: CAR[0], height: CAR[1], depth: CAR[2] });
	const red = materials.standard({ color: '#e8554e' });
	for (const [bx, bz] of [
		[-7, 2],
		[x, z],
	] as const)
		scene.createMesh({
			mesh: car,
			material: red,
			position: [bx, base + CAR[1] / 2, bz],
			castShadows: true,
			receiveShadows: true,
		});
	if (!MOVING) return;

	if (SWAY !== null) {
		const swaying = materials.shader({
			color: '#3a6cff',
			uniforms: { reach: DRIVE.reach, speed: DRIVE.step * 60 },
			wgsl: /* wgsl */ `
struct Uniforms { reach: f32, speed: f32 }
fn vertexOffset(input: VertexInput) -> vec3f {
    // A triangle wave: the box moves at one speed, and turns at each end.
    let phase = fract(frame.time * material.speed / (4.0 * material.reach));
    return vec3f(material.reach * (abs(4.0 * phase - 2.0) - 1.0), 0.0, 0.0);
}
`,
		});
		if (SWAY !== 'unknown') swaying.setSwaySpeed(Number(SWAY));
		scene
			.createMesh({
				mesh: car,
				material: swaying,
				position: [0, CAR[1] / 2, -3],
				castShadows: true,
				receiveShadows: true,
			})
			.setBounds([0, 0, 0], DRIVE.reach + CAR[0]);
		return;
	}

	const driving = scene.createMesh({
		mesh: car,
		material: materials.standard({ color: '#3a6cff' }),
		position: [0, CAR[1] / 2, -3],
		dynamic: true,
		castShadows: true,
		receiveShadows: true,
	});
	return {
		onUpdate() {
			// A triangle wave: the box drives at one speed, and turns at each end.
			const period = (4 * DRIVE.reach) / DRIVE.step;
			const phase = (time.frame % period) / period;
			const at = DRIVE.reach * (phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase);
			driving.setPosition(at, CAR[1] / 2, -3);
		},
	};
});
