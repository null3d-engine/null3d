// One bounce of indirect light in a room open at the front and the top: a red wall at the left, a
// green wall at the right, and a white back wall and floor, lit by the built-in room environment
// alone. The neutral floor takes red light at the left and green at the right, which plain
// environment light cannot show, because it lights every surface alike. ?bounce draws the bounce
// light from the camera's view, ?grid bakes a light probe grid and draws its light instead, and
// neither draws the room's environment light alone. The corner between the wall and the floor is
// what the bounce spec measures; `bounce-grid` compares the two against each other.
//
// ?gloss makes the floor a polished metal and puts a white diffuse box on it, in a room of white
// walls with a red glowing panel on the back wall. The metal floor reflects the panel, so its
// screen color where the reflection lies is red: a diffuse gather that read that color would bounce
// red onto the white box. The panel's albedo is black, so the bake, whose metal floor albedo is
// black too, bounces none of the panel's red. `bounce-gloss` measures the box against the bake.
//
// ?saturated=<intensity> darkens the room: no environment light, a black background, white walls
// and floor, and a pure blue glowing panel of that emissive intensity on the back wall. The floor's
// bounce light is then pure blue, whose luminance is a fourteenth of its blue, so a measure that
// judged luminance would call it negligible where its blue moves the picture. The bounce verdict
// spec checks that compatibility mode keeps HDR color for it.
import { bakeProbes, defineSketch, type QueryTarget } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;

type Colour = readonly [number, number, number];

/** The glow of the gloss room's red panel. */
const PANEL_GLOW = 20;

export default defineSketch(
	async ({ scene, assets, materials, geometry, textures, quality, post }) => {
		const gloss = params.has('gloss');
		const saturated = params.get('saturated');
		const environment = await assets.builtinEnvironment('room');
		scene.setEnvironment(saturated === null ? environment : null);
		scene.setBackground(saturated === null ? '#20242c' : '#000000');
		// The reference variants draw no bounce light, whatever preset the page runs: the image test
		// sets the light itself, so a preset's own value cannot hide a fault.
		quality.set({ bounceRays: 0 });
		if (gloss) {
			// The metal floor reflects the red panel on the back wall through the screen, so the gather
			// can see its color across the floor. Without a reflection, the floor shows only the neutral
			// environment, which would hide the fault.
			quality.set({ ssrScale: 0.5, ssrSteps: 64 });
			post.set({ ssr: { maxDistance: 30, thickness: 0.6 } });
		}
		scene.setActiveCamera(
			scene.createPerspectiveCamera({ fov: 55, position: [0, 2.1, 6.2], target: [0, 0.9, -0.4] }),
		);

		// Each surface's colour, which the bake's bounce takes from the object that a ray hits.
		const colours = new Map<QueryTarget, Colour>();
		const surface = (
			colour: Colour,
			size: [number, number, number],
			position: [number, number, number],
		) => {
			const object = scene.createMesh({
				mesh: geometry.box({ width: size[0], height: size[1], depth: size[2] }),
				material: materials.standard({ color: colour, roughness: 0.9 }),
				position,
			});
			colours.set(object, colour);
		};
		const white: Colour = [0.8, 0.8, 0.8];
		const black: Colour = [0, 0, 0];
		const red: Colour = [0.85, 0.06, 0.05];
		const green: Colour = [0.05, 0.72, 0.1];
		// The floor is white and matte, or a polished metal. A metal reflects all its color as
		// specular light, so the bake holds no albedo for it and bounces none of what it reflects.
		const floor = scene.createMesh({
			mesh: geometry.box({ width: 6, height: 0.2, depth: 6 }),
			material: gloss
				? materials.standard({ color: '#c8ccd0', roughness: 0.04, metalness: 1 })
				: materials.standard({ color: white, roughness: 0.9 }),
			position: [0, -0.1, 0],
		});
		colours.set(floor, gloss ? black : white);
		// The gloss room's walls are white: the bake's box stays neutral, so the only color the room
		// can send the box is the panel's reflection, which the bake cannot see. The dark room's
		// walls are white too, so the panel's blue is the only color in it.
		const plain = gloss || saturated !== null;
		surface(white, [6, 3, 0.2], [0, 1.5, -3.1]);
		surface(plain ? white : red, [0.2, 3, 6], [-3.1, 1.5, 0]);
		surface(plain ? white : green, [0.2, 3, 6], [3.1, 1.5, 0]);
		if (saturated !== null) {
			scene.createMesh({
				mesh: geometry.box({ width: 5.9, height: 2.9, depth: 0.08 }),
				material: materials.standard({
					color: '#000000',
					roughness: 1,
					emissive: '#0000ff',
					emissiveIntensity: Number(saturated),
				}),
				position: [0, 1.5, -2.95],
			});
		}
		const panel = gloss
			? materials.standard({
					color: '#000000',
					roughness: 1,
					emissive: '#ff2a18',
					emissiveIntensity: params.has('grid') ? 0 : PANEL_GLOW,
				})
			: undefined;
		if (panel) {
			// A white diffuse box stands on the metal floor. The floor in front of the box reflects the
			// back wall at the panel's height, so the panel's red reaches the gather around the box's
			// base. The bake counts a glowing surface's light, so the panel stays dark until the bake is
			// done, and the bake's box holds none of the panel's red.
			surface(white, [0.8, 0.8, 0.8], [-1.7, 0.4, 0.2]);
			scene.createMesh({
				mesh: geometry.box({ width: 5.9, height: 2.9, depth: 0.08 }),
				material: panel,
				position: [0, 1.5, -2.95],
			});
		}

		if (params.has('bounce')) {
			// Eight rays each way at the default ceiling, and the steps of each march as the engine
			// gives them. The image test sets this itself, so a preset's own value cannot hide a fault.
			quality.set({ bounceRays: 8 });
			return {};
		}
		if (!params.has('grid')) return {};
		const grid = bakeProbes(scene, {
			box: { min: [-2.9, 0.1, -2.9], max: [2.9, 2.9, 2.9] },
			spacing: 1,
			environment,
			albedo: (object) => (object ? colours.get(object) : undefined),
		}).finish();
		panel?.set({ emissiveIntensity: PANEL_GLOW });
		scene.setLightProbeGrid({
			texture: grid.toTexture(textures),
			origin: grid.origin,
			spacing: grid.spacing,
			counts: grid.counts,
		});
		return {};
	},
);
