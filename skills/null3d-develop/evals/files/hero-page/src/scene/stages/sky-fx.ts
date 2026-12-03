// The sky over the last two stops. At the agent stop, once the page has typed the agent's code
// out, the stage runs that same code: 2,000 paper lanterns rise off the river as one particle
// system, and a few warm lights ride the nearest ones. At the last stop, fireworks burst over the
// skyline: each shell climbs on a trail of sparks, bursts into a sphere of streaks, throws comets
// that leave trails of their own, and lights the city in its colour. Every other shell crackles
// into glitter as its stars burn out. Each boom reaches the camera late, by its distance at the
// speed of sound. A tap on the sky sends a shell up to where the visitor tapped.
import type { Group, PointLight, RaycastHit } from '@null3d/engine';
import { createParticles, type ParticleSystem, particleTextures } from '@null3d/particles';
import type { SoundShot } from '@null3d/sound';
import { releaseLanterns } from '../lanterns.ts';
import type { Frame, Stage, StageContext } from '../stage.ts';
import { STOP } from '../stops.ts';

/** Everything that the preset scales, in one table. */
const FX = {
	low: { lanternLights: 3, shells: 3, stars: 180, comets: 0 },
	medium: { lanternLights: 4, shells: 4, stars: 280, comets: 3 },
	high: { lanternLights: 6, shells: 5, stars: 420, comets: 5 },
	ultra: { lanternLights: 6, shells: 6, stars: 600, comets: 6 },
} as const;

/** The speed of sound in air, in metres per second. */
const SOUND_SPEED = 343;
/** Seconds that a shell climbs before it bursts. */
const CLIMB = 1.9;
/** The height that shells leave from: the roofs, behind the skyline. */
const LAUNCH_Y = 60;
/**
 * The boxes that the automatic shells burst in, x, y and z, each from and to: right of the card
 * on a wide screen, or round the tower on a tall one, whose view is narrow.
 */
const SKY_BOX = [-100, 470, 230, 420, -260, 60] as const;
const SKY_BOX_NARROW = [-170, 250, 280, 440, -200, 40] as const;
/** The plane across the skyline where a tapped shell bursts, and the heights it may burst at. */
const TAP_Z = -80;
const TAP_Y = [160, 480] as const;
/** The stars' speed out of the burst, and the drag that slows them. */
const STAR_SPEED = 125;
const STAR_DRAG = 1.15;
const STAR_LIFE = [2.0, 2.8] as const;
/** The comets' speed and life. They fly on the same drag and gravity as the stars. */
const COMET_SPEED = 115;
const COMET_LIFE = 2.4;
const GRAVITY = 9.8;
/** The burst's light at its flash, in candela, and how fast it dies, per second. */
const FLASH_CANDELA = 6e5;
const FLASH_DECAY = 2.6;
/** The lanterns' glow at night and by day. */
const LANTERN_GLOW = [2, 1.3] as const;

/** Each shell's colours: the stars' two colours and the light's. */
const PALETTES = [
	['#ffd27a', '#ffb347', '#ffc070'],
	['#ff5040', '#ff9070', '#ff6a50'],
	['#70ff90', '#d0ff70', '#90ff90'],
	['#9a88ff', '#d2c6ff', '#a898ff'],
	['#ffffff', '#d6e2ff', '#e8eeff'],
	['#ff78d8', '#ffc4f0', '#ff98e0'],
] as const;

const enum Phase {
	Idle,
	Climbing,
	Burning,
}

interface Shell {
	phase: Phase;
	rocket: Group;
	trail: ParticleSystem;
	stars: ParticleSystem;
	comets: Group[];
	cometTrails: ParticleSystem[];
	/** Each comet's start velocity, three numbers each. */
	cometV: Float32Array;
	light: PointLight;
	crackles: boolean;
	/** When it left, where from, and its start velocity and pull. */
	launchT: number;
	launchFrame: number;
	from: Float32Array;
	velocity: Float32Array;
	pull: number;
	/** When and where it burst. */
	burstT: number;
	burstFrame: number;
	at: Float32Array;
	palette: number;
}

export async function createSkyFx(sc: StageContext): Promise<Stage> {
	const { ctx } = sc;
	const { scene, textures, quality } = ctx;
	const fx = FX[quality.preset];

	// ---- The lanterns: the agent's own code ------------------------------------------------------
	const lanterns = await releaseLanterns(ctx, fx.lanternLights);
	let released = false;
	let restPending = false;
	const lanternLook = { intensity: LANTERN_GLOW[0] as number };

	// ---- The fireworks ---------------------------------------------------------------------------
	const spark = particleTextures.spark(textures);
	const glow = particleTextures.glow(textures);
	const glitter = await createParticles(ctx, {
		...glow,
		capacity: fx.stars * Math.ceil(fx.shells / 2),
		lifetime: [0.08, 0.3],
		speed: [0, 3],
		shape: { type: 'sphere', radius: 0.5 },
		size: [1.6, 3.2],
		colors: ['#fff6dc', '#ffe0a0'],
		intensity: 14,
		alphaOverLife: [1, 0.4, 1, 0],
	});
	const starsLook = {
		...spark,
		capacity: fx.stars,
		lifetime: STAR_LIFE,
		shape: { type: 'sphere', radius: 2 },
		speed: [STAR_SPEED * 0.82, STAR_SPEED],
		gravity: [0, -GRAVITY, 0],
		drag: STAR_DRAG,
		facing: 'velocity',
		stretch: 0.07,
		size: [2.6, 3.6],
		intensity: 14,
		colorOverLife: ['#ffffff', '#ffffff', '#ffd8c0', '#a05030'],
		alphaOverLife: [1, 1, 0.85, 0],
	} as const;
	const trailLook = {
		...spark,
		rate: 140,
		lifetime: [0.35, 0.75],
		shape: { type: 'sphere', radius: 0.3 },
		speed: [0, 3],
		gravity: [0, -5, 0],
		drag: 0.8,
		facing: 'velocity',
		stretch: 0.05,
		size: [1.1, 1.6],
		colors: ['#ffe4a8', '#ffb050'],
		intensity: 6,
		alphaOverLife: [1, 0.5, 0],
	} as const;
	const cometLook = {
		...spark,
		rate: 150,
		lifetime: [1.2, 2.2],
		speed: [0, 1.5],
		gravity: [0, -3, 0],
		drag: 0.5,
		facing: 'velocity',
		stretch: 0.05,
		size: [1.3, 2],
		colors: ['#ffd890', '#ffb060'],
		intensity: 5,
		colorOverLife: ['#ffffff', '#ffc080', '#a04818'],
		alphaOverLife: [1, 0.7, 0],
	} as const;
	const paletteLook = PALETTES.map(([a, b]) => ({ colors: [a, b] as const }));

	const shells: Shell[] = [];
	for (let s = 0; s < fx.shells; s++) {
		const rocket = scene.createGroup({ name: `shell-${s}`, dynamic: true, position: [0, -500, 0] });
		const trail = await createParticles(ctx, { ...trailLook, follow: rocket, seed: 100 + s });
		trail.emitting = false;
		const crackles = s % 2 === 1;
		const stars = await createParticles(ctx, {
			...starsLook,
			seed: 200 + s,
			...paletteLook[s % PALETTES.length],
			subEmitters: crackles ? [{ system: glitter, on: 'death', count: 1 }] : undefined,
		});
		const comets: Group[] = [];
		const cometTrails: ParticleSystem[] = [];
		for (let c = 0; c < fx.comets; c++) {
			const comet = scene.createGroup({ name: `comet-${s}-${c}`, dynamic: true, position: [0, -500, 0] });
			const cometTrail = await createParticles(ctx, { ...cometLook, follow: comet, seed: 300 + s * 16 + c });
			cometTrail.emitting = false;
			comets.push(comet);
			cometTrails.push(cometTrail);
		}
		const light = scene.createPointLight({ name: `burst-${s}`, color: PALETTES[0][2], intensity: 0, range: 900, dynamic: true });
		shells.push({
			phase: Phase.Idle,
			rocket,
			trail,
			stars,
			comets,
			cometTrails,
			cometV: new Float32Array(fx.comets * 3),
			light,
			crackles,
			launchT: 0,
			launchFrame: 0,
			from: new Float32Array(3),
			velocity: new Float32Array(3),
			pull: 0,
			burstT: 0,
			burstFrame: 0,
			at: new Float32Array(3),
			palette: 0,
		});
	}

	// ---- Sound: a boom for each burst, and the glitter's crackle --------------------------------
	const sound = await sc.sound();
	const boom: SoundShot = sound.shot({ file: '/sounds/firework-boom.mp3', voices: 4, near: 350, far: 6000 });
	const crackle: SoundShot = sound.shot({ file: '/sounds/firework-crackle.mp3', voices: 3, near: 300, far: 4500 });
	/** Sounds on their way to the camera: when each arrives, where from, which and how loud. */
	const heard = new Float32Array(16 * 6);
	let heardCount = 0;
	function hear(at: number, p: Float32Array, kind: number, level: number) {
		if (heardCount >= 16) return;
		const o = heardCount++ * 6;
		heard[o] = at;
		heard[o + 1] = p[0];
		heard[o + 2] = p[1];
		heard[o + 3] = p[2];
		heard[o + 4] = kind;
		heard[o + 5] = level;
	}

	// ---- State -------------------------------------------------------------------------------------
	let frames = 0;
	let nextAuto = -1;
	let seed = 7;
	const rand = () => {
		seed = (seed * 1664525 + 1013904223) >>> 0;
		return seed / 4294967296;
	};
	const target = new Float32Array(3);
	const pos = new Float32Array(3);
	const burstVelocity = new Float32Array([0, 2, 0]);

	/** Sends an idle shell up to burst at `target`. Returns false when every shell is busy. */
	function launch(t: number): boolean {
		let shell: Shell | null = null;
		for (const s of shells) if (!shell && s.phase === Phase.Idle) shell = s;
		if (!shell) return false;
		shell.phase = Phase.Climbing;
		shell.launchT = t;
		shell.launchFrame = frames;
		shell.from[0] = target[0] + (rand() - 0.5) * 60;
		shell.from[1] = LAUNCH_Y;
		shell.from[2] = target[2] + (rand() - 0.5) * 60;
		// A climb that slows to a stop at the burst's height.
		const rise = target[1] - LAUNCH_Y;
		shell.pull = (2 * rise) / (CLIMB * CLIMB);
		shell.velocity[0] = (target[0] - shell.from[0]) / CLIMB;
		shell.velocity[1] = (2 * rise) / CLIMB;
		shell.velocity[2] = (target[2] - shell.from[2]) / CLIMB;
		shell.rocket.setPosition(shell.from[0], shell.from[1], shell.from[2]);
		shell.palette = Math.floor(rand() * PALETTES.length);
		return true;
	}

	function burst(shell: Shell, t: number, eye: Float32Array) {
		shell.phase = Phase.Burning;
		shell.burstT = t;
		shell.burstFrame = frames;
		shell.at[0] = shell.from[0] + shell.velocity[0] * CLIMB;
		shell.at[1] = shell.from[1] + shell.velocity[1] * CLIMB - 0.5 * shell.pull * CLIMB * CLIMB;
		shell.at[2] = shell.from[2] + shell.velocity[2] * CLIMB;
		const palette = PALETTES[shell.palette];
		shell.stars.set(paletteLook[shell.palette]);
		shell.stars.burst(fx.stars, shell.at, burstVelocity);
		shell.light.setColor(palette[2]);
		shell.light.setPosition(shell.at[0], shell.at[1], shell.at[2]);
		for (let c = 0; c < shell.comets.length; c++) {
			// Comets leave in even turns round the burst, tipped up a little.
			const a = ((c + rand() * 0.5) / shell.comets.length) * Math.PI * 2;
			const up = 0.25 + rand() * 0.5;
			const flat = Math.sqrt(1 - up * up);
			shell.cometV[c * 3] = Math.cos(a) * flat * COMET_SPEED;
			shell.cometV[c * 3 + 1] = up * COMET_SPEED;
			shell.cometV[c * 3 + 2] = Math.sin(a) * flat * COMET_SPEED;
			shell.comets[c].setPosition(shell.at[0], shell.at[1], shell.at[2]);
		}
		// The boom and the crackle travel to the camera at the speed of sound.
		const delay = Math.hypot(shell.at[0] - eye[0], shell.at[1] - eye[1], shell.at[2] - eye[2]) / SOUND_SPEED;
		hear(t + delay, shell.at, 0, 2.4);
		if (shell.crackles) hear(t + delay + STAR_LIFE[0] - 0.1, shell.at, 1, 2);
	}

	/** Where a comet is, `age` seconds after the burst, on the stars' drag and gravity. */
	function cometAt(shell: Shell, c: number, age: number, out: Float32Array) {
		const k = STAR_DRAG;
		const f = (1 - Math.exp(-k * age)) / k;
		const fall = -GRAVITY / k;
		out[0] = shell.at[0] + shell.cometV[c * 3] * f;
		out[1] = shell.at[1] + fall * age + (shell.cometV[c * 3 + 1] - fall) * f;
		out[2] = shell.at[2] + shell.cometV[c * 3 + 2] * f;
	}

	const stage: Stage = {
		name: 'sky-fx',
		show() {},
		update(frame: Frame) {
			frames++;
			const t = frame.t;
			const P = frame.presence;

			// The lanterns glow brighter at night.
			const glowNow = LANTERN_GLOW[0] + (LANTERN_GLOW[1] - LANTERN_GLOW[0]) * frame.day;
			if (Math.abs(glowNow - lanternLook.intensity) > 0.03) {
				lanternLook.intensity = glowNow;
				lanterns.lanterns.set(lanternLook);
			}

			// Automatic shells while the last stop shows, never under reduced motion.
			const present = P[STOP.start];
			if (present > 0.3 && !frame.reducedMotion) {
				if (nextAuto < 0) nextAuto = t + 0.4;
				if (t >= nextAuto) {
					const box = frame.narrow ? SKY_BOX_NARROW : SKY_BOX;
					target[0] = box[0] + rand() * (box[1] - box[0]);
					target[1] = box[2] + rand() * (box[3] - box[2]);
					target[2] = box[4] + rand() * (box[5] - box[4]);
					launch(t);
					nextAuto = t + (7.5 + rand() * 3) / fx.shells;
				}
			} else nextAuto = -1;

			for (const shell of shells) {
				if (shell.phase === Phase.Climbing) {
					const age = t - shell.launchT;
					if (age >= CLIMB) burst(shell, t, frame.eye);
					else
						shell.rocket.setPosition(
							shell.from[0] + shell.velocity[0] * age,
							shell.from[1] + shell.velocity[1] * age - 0.5 * shell.pull * age * age,
							shell.from[2] + shell.velocity[2] * age,
						);
				}
				if (shell.phase === Phase.Burning) {
					const age = t - shell.burstT;
					for (let c = 0; c < shell.comets.length; c++) {
						cometAt(shell, c, Math.min(age, COMET_LIFE), pos);
						shell.comets[c].setPosition(pos[0], pos[1], pos[2]);
					}
					// A flash, then a glow that dies with the stars, and flickers while glitter crackles.
					let light = Math.min(1, age / 0.04) * Math.exp(-FLASH_DECAY * age);
					if (shell.crackles && age > STAR_LIFE[0] - 0.1 && age < STAR_LIFE[1]) light += 0.08 + 0.08 * rand();
					shell.light.setIntensity(FLASH_CANDELA * light * (1 - 0.6 * frame.day));
					if (age > STAR_LIFE[1] + 0.2) {
						shell.phase = Phase.Idle;
						shell.light.setIntensity(0);
					}
				}
			}

			// The sounds that reach the camera this frame.
			for (let i = 0; i < heardCount; ) {
				const o = i * 6;
				if (heard[o] > t) {
					i++;
					continue;
				}
				const shot = heard[o + 4] === 0 ? boom : crackle;
				shot.play(heard[o + 1], heard[o + 2], heard[o + 3], heard[o + 5], 0.9 + rand() * 0.2);
				heard.copyWithin(o, o + 6, heardCount * 6);
				heardCount--;
			}
		},
		lateUpdate(frame: Frame) {
			const dt = frame.dt;
			if (released) {
				if (restPending) {
					// Under reduced motion the lanterns rest where they would be after a while: the
					// code runs in long steps once, and then holds still.
					restPending = false;
					for (let k = 0; k < 10; k++) lanterns.update(2.2, frame.eye);
				} else lanterns.update(dt, frame.eye);
			}
			for (const shell of shells) {
				// A trail starts the frame after its object takes its first place, so no streak joins
				// its last place to its new one.
				shell.trail.emitting = shell.phase === Phase.Climbing && frames > shell.launchFrame;
				shell.trail.update(dt);
				shell.stars.update(dt);
				const flying = shell.phase === Phase.Burning && frames > shell.burstFrame && frame.t - shell.burstT < COMET_LIFE;
				for (const cometTrail of shell.cometTrails) {
					cometTrail.emitting = flying;
					cometTrail.update(dt);
				}
			}
			glitter.update(dt);
		},
		tap(origin, direction, frame) {
			if (frame.presence[STOP.start] < 0.5 || frame.reducedMotion || direction[2] > -0.05) return false;
			// The shell bursts where the tap's ray crosses the plane through the skyline.
			const s = (TAP_Z - origin[2]) / direction[2];
			if (s <= 0) return false;
			const hit = scene.raycast(origin, direction, { maxDistance: s }, HIT);
			if (hit) return false;
			target[0] = origin[0] + direction[0] * s;
			target[1] = Math.min(TAP_Y[1], Math.max(TAP_Y[0], origin[1] + direction[1] * s));
			target[2] = TAP_Z;
			return launch(frame.t);
		},
		message(type) {
			if (type !== 'release' || released) return;
			released = true;
			restPending = sc.ctx.preferences.reducedMotion;
		},
	};
	return stage;
}

const HIT: RaycastHit = { object: null, instance: -1, point: [0, 0, 0], normal: [0, 0, 0], distance: 0, triangle: -1 };
