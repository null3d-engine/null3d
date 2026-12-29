// The places and values of the subsurface lookup sketch's scene, which the lookup spec measures.
export const CAMERA = { fov: 35, position: [0, 0.15, 4.4], target: [0, 0, 0] } as const;
/** The main sun's travel direction: from the left and the front, a little down. */
export const SUN = [0.75, -0.35, -0.55] as const;
/** The fill light's travel direction: from behind the panels toward the camera. */
export const BACK = [-0.1, -0.1, 1] as const;
/** The point light's place, near the sun's direction from the spheres, for the cluster check. */
export const POINT = [-6.3, 3.0, 4.4] as const;
export const SPHERE_RADIUS = 0.5;
/** The plain sphere and the scattering sphere, left to right. */
export const SPHERE_X = [-1.35, -0.25] as const;
export const SPHERE_Y = 0.15;
/** The opaque panel and the back-lit panel, left to right. */
export const PANEL_X = [0.85, 1.6] as const;
export const PANEL_Y = 0.1;
export const PANEL_SIZE = [0.55, 0.85] as const;
/** The scattering sphere's radius and each channel's share of it. */
export const SURFACE_RADIUS = 0.24;
export const SURFACE_COLOR = [1, 0.4, 0.25] as const;
