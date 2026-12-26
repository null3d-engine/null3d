// The surface's light hooks: a normal for the sky's light alone (`s.ambientNormal`), the switch that
// joins the surface's occlusion with screen-space occlusion by the smaller of the two
// (`s.occlusionByMinimum`), and the color of the light that passes through (`s.transmissionColor`).
// It also draws the shade of small cracks in direct light, from the surface's own occlusion.
// `tests/image/light-hooks.spec.ts` draws each case and compares the pictures pixel by pixel.
//
// ?hook=sky draws one sphere under a sun, with ?sky=sun (no other light), ?sky=hemisphere (a blue
// sky over a brown ground) or ?sky=environment (the built-in room). ?normal= picks the sphere's
// material: `plain` names no hook, `same` names the sky's normal and leaves it at the mesh's
// normal, `up` turns the sky's normal straight up, and `diffuse-up` turns the diffuse normal up
// instead, which bends the sun as well. `diffuse-same` names the diffuse normal and leaves it at the
// mesh's normal.
//
// The rest set the surface's own occlusion, and how much of it shades direct light. `open` has an
// occlusion of 1 with the full share, `dipped` takes a fifth off it, and `cracked` halves it. `dark`
// halves it and names no share, `dark-off` names a share of zero, and `dark-half` one half. The
// names that start with `map` do the same with a standard material's occlusion map.
//
// ?sky=point, spot, area and fill light the sphere by one such lamp in place of the sun, and
// ?sky=around by the light from all around alone. `coated` is `dark` with a clear coat over a black
// base, and `coated-cracked` is `cracked` with the same coat. ?sky=ambient lights it by one even
// light alone, and ?sky=room by the built-in room alone. ?paint= picks the sphere's color: `cream`,
// `soot`, a cream that is almost black, `green` or `black`. ?gloss=off takes its specular light
// away, and ?normal=leaf is `dark` with half of its diffuse light let through in white. ?tone=none
// draws without tone mapping, so a pixel's linear color is the light itself.
//
// ?hook=wall draws a cream floor whose own occlusion is a half, in front of a black wall, under one
// even light. ?bounce turns the screen's bounce light on, and the wall sends none.
//
// ?hook=occlusion draws ambient occlusion's scene (bench/scenes/ao.ts), lit by ambient light
// alone, with every shape's own occlusion at a fixed share. ?occlusion= picks the join: `plain`
// names no hook, `product` names the switch and leaves it false, and `minimum` sets it. ?ao=off
// leaves screen-space ambient occlusion off.
//
// ?hook=pass draws a sphere of clear glass before bright bars, all its diffuse light passed through.
// ?color= picks its material: `plain` is red glass that names no hook, `same` names the color and
// gives it the glass's red, `apart` gives the surface green and the light that passes red, and `white`
// passes white light. ?glass=rough blurs the bars, and ?glass=thick gives the glass a tinted volume.
import { defineSketch } from '@null3d/engine';
import {
	AO_AMBIENT,
	AO_BACKGROUND,
	AO_CAMERA,
	AO_SETTINGS,
	AO_SHAPES,
} from '../../../bench/scenes/ao';

const params = new URL(import.meta.url).searchParams;
const HOOK = params.get('hook') ?? 'sky';
const SKY = params.get('sky') ?? 'hemisphere';
/** The sphere's color for each `?paint=`, which keeps one hue from pale to dark. */
const PAINT: Record<string, string> = {
	cream: '#e6c39a',
	soot: '#30281f',
	green: '#00ff00',
	black: '#000000',
};
const NORMAL = params.get('normal') ?? 'plain';
const OCCLUSION = params.get('occlusion') ?? 'plain';
const AO = params.get('ao') !== 'off';
const COAT = NORMAL.startsWith('coated');
const COLOR = params.get('color') ?? 'plain';
const GLASS = params.get('glass') ?? 'clear';

/** The sphere's surface for each `?normal=`. */
const SPHERE_WGSL: Record<string, string> = {
	plain: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    return defaultSurface(input);
}
`,
	same: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.ambientNormal = input.normal;
    return s;
}
`,
	up: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.ambientNormal = vec3f(0.0, 1.0, 0.0);
    return s;
}
`,
	'diffuse-same': /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.diffuseNormal = input.normal;
    return s;
}
`,
	'diffuse-up': /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.diffuseNormal = vec3f(0.0, 1.0, 0.0);
    return s;
}
`,
	open: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 1.0;
    s.occlusionDirect = 1.0;
    return s;
}
`,
	dark: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.5;
    return s;
}
`,
	leaf: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.5;
    s.diffuseTransmission = 0.5;
    return s;
}
`,
	'dark-off': /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.5;
    s.occlusionDirect = 0.0;
    return s;
}
`,
	'dark-half': /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.5;
    s.occlusionDirect = 0.5;
    return s;
}
`,
	cracked: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.5;
    s.occlusionDirect = 1.0;
    return s;
}
`,
	dipped: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.8;
    s.occlusionDirect = 1.0;
    return s;
}
`,
	coated: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.5;
    s.clearcoat = 1.0;
    s.clearcoatRoughness = 0.3;
    return s;
}
`,
	'coated-cracked': /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.5;
    s.occlusionDirect = 1.0;
    s.clearcoat = 1.0;
    s.clearcoatRoughness = 0.3;
    return s;
}
`,
};

/** The occlusion map's red, and its share in direct light, for each standard material. */
const MAPS: Record<string, readonly [red: number, direct?: number]> = {
	'map-open': [255, 1],
	'map-dark': [0],
	'map-dark-off': [0, 0],
	'map-dark-half': [128, 0.5],
	'map-cracked': [128, 1],
};

/** The glass's surface for each `?color=`. All of its diffuse light passes through. */
const GLASS_WGSL: Record<string, string> = {
	plain: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.8, 0.1, 0.05);
    s.transmission = 1.0;
    return s;
}
`,
	same: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.8, 0.1, 0.05);
    s.transmissionColor = s.baseColor;
    s.transmission = 1.0;
    return s;
}
`,
	apart: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.1, 0.7, 0.1);
    s.transmissionColor = vec3f(0.8, 0.1, 0.05);
    s.transmission = 1.0;
    return s;
}
`,
	white: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.8, 0.1, 0.05);
    s.transmissionColor = vec3f(1.0);
    s.transmission = 1.0;
    return s;
}
`,
};

/** The shapes' surface for each `?occlusion=`: an own occlusion that holds over the whole shape. */
const SHAPE_WGSL: Record<string, string> = {
	plain: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.6;
    return s;
}
`,
	product: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.6;
    s.occlusionByMinimum = false;
    return s;
}
`,
	minimum: /* wgsl */ `
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.occlusion = 0.6;
    s.occlusionByMinimum = true;
    return s;
}
`,
};

export default defineSketch(
	async ({ scene, materials, geometry, textures, assets, post, quality }) => {
		// Every picture draws at the canvas's size with no bounce light, so two pictures differ only
		// where their materials do.
		quality.set({ minRenderScale: 1, maxRenderScale: 1, governor: false, bounceRays: 0 });
		if (params.get('tone') === 'none') post.set({ toneMapping: 'none' });
		if (HOOK === 'occlusion') {
			quality.set({ aoScale: 0.5 });
			if (AO) post.set({ ao: AO_SETTINGS.default });
			scene.setBackground(AO_BACKGROUND);
			scene.setActiveCamera(
				scene.createPerspectiveCamera({
					...AO_CAMERA,
					position: [...AO_CAMERA.position],
					target: [...AO_CAMERA.target],
				}),
			);
			scene.createAmbientLight({ color: AO_AMBIENT.color, intensity: AO_AMBIENT.intensity });
			const wgsl = SHAPE_WGSL[OCCLUSION] as string;
			for (const shape of AO_SHAPES) {
				const [x, y, z] = shape.size;
				const mesh =
					shape.kind === 'box'
						? geometry.box({ width: x, height: y, depth: z })
						: geometry.sphere({ radius: x });
				const material = materials.shader({ wgsl, color: shape.color, roughness: 1, metalness: 0 });
				scene.createMesh({ mesh, material, position: [...shape.position] });
			}
			return;
		}
		scene.setBackground('#202428');
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				fov: 40,
				near: 0.1,
				far: 20,
				position: [0, 0.4, 4.2],
				target: [0, 0, 0],
			}),
		);
		if (HOOK === 'pass') {
			scene.createAmbientLight({ color: '#ffffff', intensity: 1 });
			for (let bar = -3; bar <= 3; bar++)
				scene.createMesh({
					mesh: geometry.box({ width: 0.25, height: 3, depth: 0.1 }),
					material: materials.standard({ color: '#ffffff', roughness: 1 }),
					position: [bar * 0.5, 0, -1.6],
				});
			scene.createMesh({
				mesh: geometry.sphere({ radius: 1, widthSegments: 64, heightSegments: 32 }),
				material: materials.shader({
					wgsl: GLASS_WGSL[COLOR] as string,
					transmission: 1,
					metalness: 0,
					roughness: GLASS === 'rough' ? 0.5 : 0.05,
					...(GLASS === 'thick'
						? { thickness: 0.8, attenuationColor: '#9fd0ff', attenuationDistance: 1 }
						: {}),
				}),
			});
			return;
		}
		if (HOOK === 'wall') {
			if (params.has('bounce')) quality.set({ bounceRays: 8 });
			scene.createAmbientLight({ intensity: 2 });
			scene.createMesh({
				mesh: geometry.box({ width: 6, height: 0.2, depth: 4 }),
				material: materials.shader({
					wgsl: SPHERE_WGSL.dark as string,
					color: PAINT.cream,
					roughness: 1,
					specularIntensity: 0,
				}),
				position: [0, -1, 0],
			});
			scene.createMesh({
				mesh: geometry.box({ width: 6, height: 3, depth: 0.2 }),
				material: materials.standard({ color: '#000000', roughness: 1, specularIntensity: 0 }),
				position: [0, 0.5, -1],
			});
			return;
		}
		const near = { position: [1.6, 1.2, 1.8] as const, intensity: 12, range: 12 };
		const toward = { ...near, target: [0, 0, 0] as const };
		if (SKY === 'point') scene.createPointLight(near);
		else if (SKY === 'spot') scene.createSpotLight({ ...toward, angle: 0.8 });
		else if (SKY === 'area') scene.createRectAreaLight({ ...toward, width: 1, height: 1 });
		else if (SKY !== 'around' && SKY !== 'ambient' && SKY !== 'room')
			scene.createDirectionalLight({
				direction: [-0.6, -0.5, -0.6],
				color: '#fff2dc',
				intensity: 2.5,
			});
		if (SKY === 'fill')
			scene.createDirectionalLight({ direction: [0.7, 0.2, -0.6], intensity: 2.5 });
		if (SKY === 'around') scene.createAmbientLight({ intensity: 0.5 });
		if (SKY === 'ambient') scene.createAmbientLight({ intensity: 2 });
		if (SKY === 'hemisphere')
			scene.createHemisphereLight({ skyColor: '#7fb2ff', groundColor: '#5a3a1e', intensity: 1.5 });
		if (SKY === 'environment' || SKY === 'around' || SKY === 'room')
			scene.setEnvironment(await assets.builtinEnvironment('room'), {
				intensity: SKY === 'room' ? 0.5 : 1,
			});
		const look = COAT
			? { color: '#000000', roughness: 1, metalness: 0, specularIntensity: 0 }
			: { color: PAINT[params.get('paint') ?? ''] ?? '#d8d0c4', roughness: 0.9, metalness: 0 };
		const light = {
			...(params.get('gloss') === 'off' && { specularIntensity: 0 }),
			...(NORMAL === 'leaf' && {
				diffuseTransmission: 0.5,
				diffuseTransmissionColor: '#ffffff',
			}),
		};
		const map = MAPS[NORMAL];
		scene.createMesh({
			mesh: geometry.sphere({ radius: 1, widthSegments: 64, heightSegments: 32 }),
			material:
				map === undefined
					? materials.shader({ ...look, ...light, wgsl: SPHERE_WGSL[NORMAL] as string })
					: materials.standard({
							...look,
							aoMap: textures.fromData({
								width: 1,
								height: 1,
								colorSpace: 'linear',
								data: new Uint8Array([map[0], 255, 255, 255]),
							}),
							...(map[1] !== undefined && { aoMapDirectIntensity: map[1] }),
						}),
		});
	},
);
