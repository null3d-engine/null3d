// The agent stop's example: the code that a coding agent writes for "Release 2,000 Chinese
// lanterns over the river". The page types out the lines between the two example markers, and the
// sky stage runs this same function, so the code on screen is the code that makes the lanterns.
//
// The lanterns are one particle system. The GPU moves each one in closed form: it starts still on
// the water, and drag pulls it toward the wind plus its lift over the drag, so it rises and drifts.
// The sketch releases each lantern itself and keeps its place and birth time, so it can work out
// where any lantern is with the same formula, and hang a warm light on the nearest ones.
import type { PointLight, SketchContext, Textures } from '@null3d/engine';
import { createParticles, type ParticleSystem } from '@null3d/particles';
import { RIVER_HALF, riverZ } from './world.ts';

/** Where the lanterns go up: this stretch of the river, in metres along x. */
const RIVER_FROM = 190;
const RIVER_TO = 520;
/** The water's height, where the lanterns start. */
const WATER_Y = 1.5;
/** Lanterns released per second, until every one is in the air. */
const RELEASE_RATE = 110;
/** How fast a light fades in or out when it moves to another lantern, per second. */
const LIGHT_FADE = 2.5;

export interface Lanterns {
	readonly lanterns: ParticleSystem;
	update(dt: number, eye: Float32Array): void;
}

export async function releaseLanterns(ctx: SketchContext, lightCount: number): Promise<Lanterns> {
	// example:start
	const air = { gravity: [0, 0.2, 0], drag: 0.1, wind: [-1.4, 0, 0.4] };
	const lanterns = await createParticles(ctx, {
		...paperLantern(ctx.textures), ...air, blending: 'normal',
		capacity: 2_000, lifetime: 150, speed: 0, turbulence: 0.8,
		size: [1.2, 1.8], colors: ['#ffffff', '#ffb48c'], intensity: 2,
	});
	const lights = Array.from({ length: lightCount }, () => ctx.scene
		.createPointLight({ color: '#ff8a3c', range: 40, dynamic: true }));
	const river = launchSite(2_000, air); // keeps each lantern's birth
	return {
		lanterns,
		update(dt: number, eye: Float32Array) {
			river.release(lanterns, dt); // a few each frame, off the water
			lanterns.update(dt);
			river.light(lights, eye, dt); // warm lights ride the nearest
		},
	};
	// example:end
}

interface Air {
	readonly gravity: readonly number[];
	readonly drag: number;
	readonly wind: readonly number[];
}

/**
 * The lanterns' births on the river: each one's place, start velocity and birth time, in the order
 * the system's rows take them. A row takes a new lantern only once its last one has burned out, so
 * the system never ends a lantern early.
 */
function launchSite(count: number, air: Air) {
	const LIFETIME = 150;
	const born = new Float32Array(count * 7); // x, y, z, vx, vy, vz, birth time
	const placed = new Float32Array(count * 3);
	const at = new Float32Array(3);
	const velocity = new Float32Array(3);
	let next = 0;
	let due = 0;
	let now = 0;
	let seed = 41;
	const rand = () => {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		return seed / 4294967296;
	};
	// The velocity that drag eases each lantern toward: the wind plus its lift over the drag.
	const k = air.drag;
	const terminal = [air.wind[0] + air.gravity[0] / k, air.wind[1] + air.gravity[1] / k, air.wind[2] + air.gravity[2] / k];

	// The nearest lanterns this frame, and each light's lantern and level.
	const nearest = new Int32Array(16);
	const nearestD = new Float32Array(16);
	const ridden = new Int32Array(16).fill(-1);
	const level = new Float32Array(16);

	return {
		release(system: ParticleSystem, dt: number) {
			due = Math.min(due + RELEASE_RATE * dt, 400);
			while (due >= 1) {
				const row = next % count;
				if (next >= count && system.time - born[row * 7 + 6] < LIFETIME) break;
				const x = RIVER_FROM + rand() * (RIVER_TO - RIVER_FROM);
				at[0] = x;
				at[1] = WATER_Y;
				at[2] = riverZ(x) + (rand() - 0.5) * 1.7 * RIVER_HALF;
				// A small push off the water, so neighbours part as they climb.
				velocity[0] = (rand() - 0.5) * 0.6;
				velocity[1] = 0.4 + rand() * 1.6;
				velocity[2] = (rand() - 0.5) * 0.6;
				system.burst(1, at, velocity);
				born.set(at, row * 7);
				born.set(velocity, row * 7 + 3);
				born[row * 7 + 6] = system.time;
				next++;
				due--;
			}
			if (due >= 1) due = 0;
			now = system.time;
		},
		/** Puts each light on one of the lanterns nearest the eye, and keeps it there while it stays near. */
		light(lights: readonly PointLight[], eye: Float32Array, dt: number) {
			const n = Math.min(lights.length, 8);
			const keep = 2 * n;
			nearestD.fill(Number.POSITIVE_INFINITY);
			nearest.fill(-1);
			const live = Math.min(next, count);
			for (let i = 0; i < live; i++) {
				const age = now - born[i * 7 + 6];
				if (age < 0 || age >= LIFETIME) continue;
				const f = (1 - Math.exp(-k * age)) / k;
				const o = i * 7;
				const px = born[o] + terminal[0] * age + (born[o + 3] - terminal[0]) * f;
				const py = born[o + 1] + terminal[1] * age + (born[o + 4] - terminal[1]) * f;
				const pz = born[o + 2] + terminal[2] * age + (born[o + 5] - terminal[2]) * f;
				placed[i * 3] = px;
				placed[i * 3 + 1] = py;
				placed[i * 3 + 2] = pz;
				const d = (px - eye[0]) ** 2 + (py - eye[1]) ** 2 + (pz - eye[2]) ** 2;
				if (d >= nearestD[keep - 1]) continue;
				let j = keep - 1;
				while (j > 0 && nearestD[j - 1] > d) {
					nearestD[j] = nearestD[j - 1];
					nearest[j] = nearest[j - 1];
					j--;
				}
				nearestD[j] = d;
				nearest[j] = i;
			}
			for (let l = 0; l < n; l++) {
				const light = lights[l];
				let held = ridden[l] >= 0 && nearest.indexOf(ridden[l]) >= 0 && nearest.indexOf(ridden[l]) < keep;
				if (!held && level[l] <= 0.01) {
					// A dark light takes the nearest lantern that no other light rides.
					ridden[l] = -1;
					for (let j = 0; j < keep && ridden[l] < 0; j++) {
						const c = nearest[j];
						if (c >= 0 && ridden.indexOf(c) < 0) ridden[l] = c;
					}
					held = ridden[l] >= 0;
				}
				level[l] = Math.min(1, Math.max(0, level[l] + (held ? LIGHT_FADE : -LIGHT_FADE) * dt));
				const c = ridden[l];
				if (c >= 0) light.setPosition(placed[c * 3], placed[c * 3 + 1] - 0.4, placed[c * 3 + 2]);
				// A flame that breathes, on its own beat for each light.
				const flicker = 0.85 + 0.1 * Math.sin(now * 7.3 + l * 2.1) + 0.05 * Math.sin(now * 17.9 + l);
				light.setIntensity(LANTERN_CANDELA * level[l] * flicker);
			}
		},
	};
}

/** The light that each riding light gives, in candela. */
const LANTERN_CANDELA = 260;

/**
 * A paper lantern seen from the side, made in code: a red body that burns yellow at its heart,
 * dark caps top and bottom, and a soft halo round it. Its colors are linear, with alpha.
 */
function paperLantern(textures: Textures) {
	const size = 64;
	const data = new Uint8Array(size * size * 4);
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const u = ((x + 0.5) / size) * 2 - 1;
			const v = ((y + 0.5) / size) * 2 - 1;
			const o = (y * size + x) * 4;
			// The halo, deep orange, under everything.
			const r2 = u * u + v * v;
			let r = 1;
			let g = 0.32;
			let b = 0.07;
			let a = 0.3 * Math.exp(-r2 * 4.5);
			// The body: an upright oval, hottest at its heart.
			const e = (u / 0.5) ** 2 + (v / 0.64) ** 2;
			if (e < 1.15) {
				const heat = Math.max(0, 1 - e) ** 1.5;
				const edge = Math.min(1, (1.15 - e) / 0.15);
				r = 0.95 + 0.05 * heat;
				g = 0.05 + 0.6 * heat;
				b = 0.02 + 0.22 * heat;
				a = a + (1 - a) * edge;
			}
			// The caps: short dark rims, top and bottom.
			const cap = Math.abs(Math.abs(v) - 0.67) < 0.07 && Math.abs(u) < 0.26;
			if (cap) {
				r = 0.35;
				g = 0.16;
				b = 0.04;
				a = 1;
			}
			data[o] = Math.round(r * 255);
			data[o + 1] = Math.round(g * 255);
			data[o + 2] = Math.round(b * 255);
			data[o + 3] = Math.round(a * 255);
		}
	const map = textures.fromData({ width: size, height: size, data, mipmaps: true, wrap: 'clamp' });
	return { map, flipbook: { columns: 1, rows: 1 } };
}
