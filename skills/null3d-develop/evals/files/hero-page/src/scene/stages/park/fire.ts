// The particles exhibit: a bonfire in a ring of stones, drawn by @null3d/particles: flames, embers
// that wander up, and smoke that rides the meadow's wind, so a gust that bends the grass bends the
// smoke too. Its light flickers over the meadow at night. The label puts the fire out: the emitters
// stop and their last particles live out their lives.
import { createParticles, type ParticleSystem, particleTextures as maps } from '@null3d/particles';
import { mulberry32 } from '../../../lib/util.ts';
import type { Exhibit, ExhibitEnv } from './exhibit.ts';
import { AT, lawnHeight } from './layout.ts';

/** How much larger than a campfire this fire is, so it reads from the stop's camera. */
const S = 3;
/** Each system's full rate, which the preset's share scales. */
const RATES = { flames: 70, embers: 34, smoke: 9 } as const;

export async function build({ sc, counts, air }: ExhibitEnv): Promise<Exhibit> {
	const { scene, geometry, materials, textures } = sc.ctx;
	const [x, z] = AT.fire;
	const y = lawnHeight(x, z);

	// The ring of stones and the logs, which stay when the fire goes out.
	const random = mulberry32(31);
	const stone = materials.standard({ color: '#6a6660', roughness: 0.9, flatShading: true });
	const ring = scene.createInstances(geometry.sphere({ radius: 0.5, widthSegments: 7, heightSegments: 5 }), 14, {
		material: stone,
		castShadows: true,
		receiveShadows: true,
	});
	for (let k = 0; k < 14; k++) {
		const a = (k / 14) * Math.PI * 2;
		ring.positions.set([x + Math.cos(a) * 1.25 * S, y + 0.1, z + Math.sin(a) * 1.25 * S], k * 3);
		const s = (0.55 + random() * 0.3) * S;
		ring.scales.set([s, s * 0.6, s], k * 3);
	}
	ring.markDirty(0, 14);
	const logs = scene.createInstances(geometry.cylinder({ radiusTop: 0.09, radiusBottom: 0.11, height: 1.5, radialSegments: 8 }), 5, {
		material: materials.standard({ color: '#3a2618', roughness: 0.85 }),
		castShadows: true,
	});
	for (let k = 0; k < 5; k++) {
		const a = (k / 5) * Math.PI * 2;
		// Each log leans in toward the fire's middle, as a cone of logs stands.
		const lean = 1.1;
		const qx = Math.sin(lean / 2) * Math.sin(a);
		const qz = -Math.sin(lean / 2) * Math.cos(a);
		logs.positions.set([x + Math.cos(a) * 0.35 * S, y + 0.3 * S, z + Math.sin(a) * 0.35 * S], k * 3);
		logs.rotations.set([qx, 0, qz, Math.cos(lean / 2)], k * 4);
		logs.scales.set([S, S, S], k * 3);
	}
	logs.markDirty(0, 5);

	const wind = air()?.field;
	const flames = await createParticles(sc.ctx, {
		...maps.flame(textures),
		position: [x, y + 0.15 * S, z],
		rate: RATES.flames * counts.fire,
		lifetime: [0.5, 0.8],
		shape: { type: 'cone', radius: 0.26 * S, angle: 0.15 },
		speed: [0.8 * S, 1.2 * S],
		size: [0.45 * S, 0.65 * S],
		sizeOverLife: [0.9, 1, 0.5, 0.15],
		colors: ['#ff9a48', '#e8601e'],
		intensity: 2.2,
		alphaOverLife: [0, 0.85, 0.55, 0],
		softness: 0.5,
	});
	const embers = await createParticles(sc.ctx, {
		...maps.spark(textures),
		position: [x, y + 0.3 * S, z],
		rate: RATES.embers * counts.fire,
		lifetime: [1.6, 2.8],
		shape: { type: 'cone', radius: 0.25 * S, angle: 0.35 },
		speed: [1.2 * S, 2.2 * S],
		turbulence: 0.35 * S,
		facing: 'velocity',
		size: [0.03 * S, 0.05 * S],
		colors: ['#ffb347', '#ff8c30'],
		intensity: 8,
		alphaOverLife: [1, 1, 0],
	});
	const smoke = await createParticles(sc.ctx, {
		...maps.smoke(textures),
		blending: 'normal',
		position: [x, y + 0.9 * S, z],
		rate: RATES.smoke * counts.fire,
		lifetime: 7,
		shape: { type: 'disc', radius: 0.2 * S },
		speed: 0.6 * S,
		drag: 0.35,
		turbulence: 0.5,
		size: [0.6 * S, 0.8 * S],
		sizeOverLife: [0.4, 1.5, 3.2],
		colors: ['#9a9aa2', '#84848c'],
		colorOverLife: ['#ffa266', '#c89c88', '#ffffff'],
		alphaOverLife: [0, 0.32, 0.16, 0],
		...(wind ? { windField: wind } : { wind: [0.5, 0.45, 0] }),
	});
	const systems: ParticleSystem[] = [flames, embers, smoke];
	const glow = scene.createPointLight({ position: [x, y + 1.2 * S, z], color: '#ff7428', intensity: 0, range: 34, decay: 1.4 });

	let shown = false;
	let near = false;
	let share = counts.fire;
	const apply = () => {
		const on = shown && near;
		ring.setActiveCount(near ? 14 : 0);
		logs.setActiveCount(near ? 5 : 0);
		for (const system of systems) {
			system.emitting = on;
			system.object.setVisible(near);
		}
		flames.rate = RATES.flames * share;
		embers.rate = RATES.embers * share;
		smoke.rate = RATES.smoke * share;
		if (!on) glow.setIntensity(0);
	};
	apply();
	return {
		setShown(on) {
			shown = on;
			apply();
		},
		setCounts(next) {
			share = next.fire;
			apply();
		},
		update(frame, isNear) {
			if (isNear !== near) {
				near = isNear;
				apply();
			}
			if (!near || !shown) return;
			// The firelight flickers in three waves that never fall in step, and the day outshines it.
			const t = frame.t;
			const flicker = Math.sin(t * 9.1) * 0.08 + Math.sin(t * 17.3) * 0.05 + Math.sin(t * 4.3) * 0.07;
			glow.setIntensity((40 + 110 * (1 - frame.day)) * (1 + flicker));
		},
		lateUpdate(_frame, isNear) {
			if (!isNear) return;
			for (const system of systems) system.update();
		},
	};
}
