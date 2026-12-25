// The small sketch that the native CI emulator draws at 320 x 180: one meshopt-compressed glTF
// model with KTX2 textures, a directional light that casts shadows, one post effect, a glowing
// sphere that swings sideways so two nearby sketch times draw different pictures, and a small
// marker dot. Start data `{ omit: 'dot' }` or `{ omit: 'sphere' }` leaves that object out. The
// files are the repository's test fixtures, so the native build copies the model folder beside
// the sketch.
import { defineSketch } from '@null3d/engine';

const MODEL = '/tests/pages/assets/models/optimized/asset-scene.glb';
/** The glowing sphere's place, swing distance and swing rate: three cycles per second. */
const SPHERE = { x: 1.1, y: 0.5, z: 0.6, swing: 0.25, hz: 3 };
/** The small marker sphere's place and radius on the floor. */
const DOT = { x: -1.1, y: 0.07, z: 1.4, radius: 0.045 };

interface CiSketchData {
	omit?: string;
}

export default defineSketch<CiSketchData>(
	async ({ scene, assets, geometry, materials, post, time, data }) => {
		scene.setBackground('#161b24');
		post.set({ bloom: { intensity: 0.25, threshold: 1 } });
		scene.createDirectionalLight({
			direction: [-0.4, -1, -0.5],
			color: '#fff2df',
			intensity: 3,
			castShadows: true,
			shadow: { distance: 20 },
		});
		const model = await assets.loadGltf(MODEL);
		const { center, radius, min } = model.bounds;
		const size = radius > 0 ? 1.2 / radius : 1;
		const lift = -min[1] * size;
		scene.instantiate(model, {
			position: [-center[0] * size, lift, -center[2] * size],
			scale: [size, size, size],
			receiveShadows: true,
		});
		const floor = lift - 0.01;
		scene.createMesh({
			mesh: geometry.plane({ width: 8, height: 8 }),
			material: materials.standard({ color: '#343a45', roughness: 0.8 }),
			position: [0, floor, 0],
			rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
			receiveShadows: true,
		});
		if (data?.omit !== 'dot') {
			scene.createMesh({
				mesh: geometry.sphere({ radius: DOT.radius, widthSegments: 16, heightSegments: 8 }),
				material: materials.unlit({ color: '#ffd166' }),
				position: [DOT.x, lift + DOT.y, DOT.z],
			});
		}
		const sphere =
			data?.omit === 'sphere'
				? null
				: scene.createMesh({
						mesh: geometry.sphere({ radius: 0.12, widthSegments: 16, heightSegments: 8 }),
						material: materials.standard({
							color: '#000000',
							emissive: '#ffb45c',
							emissiveIntensity: 5,
						}),
						position: [SPHERE.x, lift + SPHERE.y, SPHERE.z],
						castShadows: true,
						dynamic: true,
					});
		scene.setActiveCamera(
			scene.createPerspectiveCamera({
				fov: 40,
				near: 0.1,
				far: 30,
				position: [2.3, lift + 1.5, 3.0],
				target: [0, lift + 0.4, 0],
			}),
		);
		return {
			onUpdate() {
				if (sphere === null) return;
				const swing = Math.sin(2 * Math.PI * SPHERE.hz * time.now);
				sphere.setPosition(SPHERE.x + SPHERE.swing * swing, lift + SPHERE.y, SPHERE.z);
			},
		};
	},
);
