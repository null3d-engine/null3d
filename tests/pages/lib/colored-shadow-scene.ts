// The scene of the colored-shadow test: a gray floor under a gray sky light, and a pane that stands
// in the sun's path and casts its shadow on the floor. The pane's material is the test's switch. The
// constants let the spec find the shadow in the picture.
export type Vec3 = readonly [number, number, number];

/** The camera that looks down at the floor and the pane's shadow. */
export const CAMERA = {
	fov: 45,
	position: [0, 7.5, 8.5] as Vec3,
	target: [0, 0.2, -0.4] as Vec3,
};

/** The floor's linear color, the same in every channel, so an opaque gray shadow stays gray. */
export const FLOOR_COLOR: Vec3 = [0.6, 0.6, 0.6];

/** The ambient light's white intensity, which fills the shadow so its tint can be measured. */
export const AMBIENT = 0.5;

/** The sun's direction of travel and white intensity. */
export const SUN_DIRECTION: Vec3 = [0.5, -1, -0.8];
export const SUN_INTENSITY = 2.2;

/** The pane's center and size in world units. It hangs above the floor, clear of the camera. */
export const PANE_CENTER: Vec3 = [-3, 2, 0];
export const PANE_SIZE: Vec3 = [3, 3, 0.08];

/** The color that the red glass lets through, as linear RGB. */
export const RED: Vec3 = [0.8, 0.15, 0.1];

/** The volume that absorbs part of the light a white pane passes: color, distance and thickness. */
export const ATTENUATION_COLOR: Vec3 = [0.25, 0.5, 0.75];
export const ATTENUATION_DISTANCE = 1;
export const THICKNESS = 2;

/** The unit vector along the sun's light. */
export function sunUnit(): Vec3 {
	const length = Math.hypot(...SUN_DIRECTION);
	return [SUN_DIRECTION[0] / length, SUN_DIRECTION[1] / length, SUN_DIRECTION[2] / length];
}

/** Where the sun's shadow of the pane's center lies on the floor. */
export function sunShadowCenter(): Vec3 {
	const [dx, dy, dz] = sunUnit();
	const distance = -PANE_CENTER[1] / dy;
	return [PANE_CENTER[0] + dx * distance, 0, PANE_CENTER[2] + dz * distance];
}
