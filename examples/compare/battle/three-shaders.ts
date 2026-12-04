// Battle's custom materials in three.js, each the same intent as the null3D half's WGSL: the
// ground's layers, the units' surfaces, grass that sways in the wind, flags that ripple from their
// poles, and charred steel with embers that pulse in its cracks. Each is a MeshStandardNodeMaterial
// with color, normal, position, emissive and roughness nodes. The materials read the simulation's
// time from a uniform that `setTime` moves, as null3D's shaders read the sketch's.

import type * as TSL from 'three/tsl';
import type * as ThreeModule from 'three/webgpu';
import type { Hex } from '../../lib/compare-scene';
import type { Three } from '../../lib/three-worker';
import { GROUND_LOOK, linearColor, UNIT_LOOK } from './scene';

/** The look of one kind of unit's surface: a soldier's, a mech's or a rifle's. */
export type UnitSurfaceLook = (typeof UNIT_LOOK)['soldier' | 'mech' | 'rifle'];

/** A unit surface's detail texture: its color map, with heights in alpha, and its normal map. */
export interface DetailMaps {
	color: ThreeModule.Texture;
	normal: ThreeModule.Texture;
}

/** The unit shader's values, linear, as both engines' uniforms take them. */
function unitValues(look: UnitSurfaceLook, tint: Hex) {
	return {
		tint: linearColor(tint),
		detailScale: look.detailScale,
		mud: linearColor(UNIT_LOOK.mud),
		mudHeight: look.mudHeight,
		rim: linearColor(UNIT_LOOK.rim.color, UNIT_LOOK.rim.strength),
		shade: UNIT_LOOK.shade,
		glow: linearColor(UNIT_LOOK.glow.color, UNIT_LOOK.glow.strength),
		saturation: UNIT_LOOK.saturation,
		panels: look.panels,
	};
}

/** The ground's layers: each one's color map, with its heights in alpha, and its normal map. */
export type GroundMaps = Record<
	keyof typeof GROUND_LOOK.layers,
	{ color: ThreeModule.Texture; normal: ThreeModule.Texture }
>;

/** The custom materials, and the call that moves their time. */
export interface BattleShaders {
	ground(maps: GroundMaps): ThreeModule.Material;
	/** A unit's surface: a soldier's or a mech's in an army's tint, or a rifle's. */
	unit(look: UnitSurfaceLook, tint: Hex, maps: DetailMaps): ThreeModule.Material;
	grass(options: {
		color: Hex;
		roughness: number;
		amount: number;
		speed: number;
	}): ThreeModule.Material;
	flag(options: {
		color: Hex;
		roughness: number;
		amount: number;
		speed: number;
	}): ThreeModule.Material;
	embers(options: {
		color: Hex;
		roughness: number;
		metalness: number;
		ember: Hex;
		glow: number;
	}): ThreeModule.Material;
	setTime(seconds: number): void;
}

/** The name of the instanced attribute that holds each grass clump's phase of the wind. */
export const GRASS_PHASE = 'rowPhase';

/** A clump's phase of the wind from its place, as null3D's shader works it out from the row's. */
export function grassPhase(x: number, z: number): number {
	return x * 0.23 + z * 0.17;
}

/** The units' surfaces as TSL nodes, from the unit's tint and the place of its feet. */
export function unitNodes(
	tsl: typeof TSL,
	look: UnitSurfaceLook,
	maps: DetailMaps,
	tint: ThreeModule.Node<'vec3'>,
	feet: ThreeModule.Node<'vec3'>,
	time: ThreeModule.Node<'float'>,
) {
	const v = unitValues(look, '#ffffff');
	const vec = (c: readonly number[]) => tsl.vec3(c[0] as number, c[1] as number, c[2] as number);
	const color = tsl.attribute('color', 'vec4');
	const part = color.w;
	const share = (code: number) => tsl.clamp(tsl.float(1).sub(part.sub(code).abs().mul(5)), 0, 1);
	const skin = share(0);
	const glow = share(0.2);
	const rubber = share(0.4);
	const metal = share(0.6);
	const paint = share(0.8);
	const cloth = share(1);
	const uv0 = tsl.uv();
	const uv = uv0.mul(v.detailScale);
	const detail = tsl.texture(maps.color, uv);
	const wear = tsl.texture(maps.color, uv0.mul(0.31)).a;
	const speck = tsl.texture(maps.color, uv0.mul(1.7).add(0.37)).a;
	const luma = tsl.dot(color.xyz, tsl.vec3(0.2126, 0.7152, 0.0722));
	let base = tsl
		.mix(tsl.vec3(luma), color.xyz, v.saturation)
		.mul(v.shade)
		.mul(tsl.mix(tsl.vec3(1), tint, cloth.add(paint)));
	base = base.mul(tsl.mix(tsl.float(1), detail.r.mul(1.25), cloth.add(paint.mul(v.panels))));
	base = tsl.mix(base, base.mul(1.45), cloth.mul(tsl.smoothstep(0.62, 0.8, wear)));
	const seam = paint.mul(v.panels).mul(tsl.float(1).sub(tsl.smoothstep(0.03, 0.1, detail.a)));
	const worn = tsl
		.float(1)
		.sub(tsl.smoothstep(0.08, 0.2, detail.a))
		.mul(tsl.smoothstep(0.45, 0.7, wear))
		.mul(v.panels);
	const chip = paint.mul(tsl.clamp(tsl.smoothstep(0.72, 0.8, speck).add(worn).sub(seam), 0, 1));
	base = tsl.mix(base.mul(tsl.float(1).sub(seam.mul(0.7))), tsl.vec3(0.3, 0.29, 0.27), chip);
	const height = tsl.positionWorld.y.sub(feet.y);
	const mudOn = Math.min(v.mudHeight * 100, 1);
	const mudLine = wear.mul(0.6).add(0.7).mul(Math.max(v.mudHeight, 0.01));
	const mud = tsl
		.float(1)
		.sub(skin)
		.sub(glow)
		.mul(tsl.float(1).sub(tsl.smoothstep(mudLine.mul(0.6), mudLine, height)))
		.mul(mudOn);
	base = tsl.mix(base, vec(v.mud).mul(speck.mul(0.4).add(0.8)), mud.mul(0.85));
	base = base.mul(
		tsl.float(1).sub(
			tsl
				.float(1)
				.sub(glow)
				.mul(tsl.smoothstep(0.72, 0.9, wear))
				.mul(0.6 * mudOn),
		),
	);
	const metalness = tsl.clamp(metal.mul(0.85).add(chip.mul(0.8)), 0, 1).mul(tsl.float(1).sub(mud));
	const rough = skin
		.mul(0.55)
		.add(glow.mul(0.4))
		.add(rubber.mul(0.7))
		.add(metal.mul(wear.mul(0.35).add(0.3)))
		.add(paint.mul(wear.mul(0.25).add(0.5)))
		.add(cloth.mul(0.92));
	const roughness = tsl.mix(tsl.mix(rough, tsl.float(0.35), chip), tsl.float(0.95), mud);
	// The normal map node gives a view-space normal; its type is not a vec3 node in three's types.
	const bumped = tsl.normalMap(tsl.texture(maps.normal, uv)) as unknown as ThreeModule.Node<'vec3'>;
	const normal = tsl.normalize(
		tsl.mix(
			tsl.normalView,
			bumped,
			cloth.add(paint.mul(v.panels)).mul(tsl.float(1).sub(mud.mul(0.6))),
		),
	);
	const pulse = tsl
		.sin(time.mul(3).add(feet.x.mul(0.7)))
		.mul(0.25)
		.add(0.75);
	const facing = tsl.clamp(tsl.dot(normal, tsl.positionViewDirection), 0, 1);
	const emissive = vec(v.glow)
		.mul(glow.mul(pulse))
		.add(vec(v.rim).mul(tsl.pow(tsl.float(1).sub(facing), 3).mul(tsl.float(1).sub(glow))));
	return { color: base, roughness, metalness, normal, emissive };
}

/** The ground's uniforms: each layer's tiles per meter and the tints, as three.js takes them. */
function groundUniforms(three: Three) {
	const { layers, tints } = GROUND_LOOK;
	return {
		grassRepeat: layers.grass.repeat,
		earthRepeat: layers.earth.repeat,
		rockRepeat: layers.rock.repeat,
		groundLush: new three.Color(tints.lush),
		groundDry: new three.Color(tints.dry),
		groundEarth: new three.Color(tints.earth),
		groundMud: new three.Color(tints.mud),
		groundScorch: new three.Color(tints.scorch),
		groundStone: new three.Color(tints.stone),
	};
}

export async function battleShaders(three: Three): Promise<BattleShaders> {
	const tsl = await import('three/tsl');
	const time = tsl.uniform(0);
	const uv = tsl.uv();
	return {
		unit(look, tint, maps) {
			const material = new three.MeshStandardNodeMaterial();
			const nodes = unitNodes(
				tsl,
				look,
				maps,
				tsl.vec3(...linearColor(tint)),
				tsl.modelPosition,
				time,
			);
			material.colorNode = nodes.color;
			material.roughnessNode = nodes.roughness;
			material.metalnessNode = nodes.metalness;
			material.normalNode = nodes.normal;
			material.emissiveNode = nodes.emissive;
			return material;
		},
		ground(maps) {
			const material = new three.MeshStandardNodeMaterial();
			const values = groundUniforms(three);
			const tint = (color: ThreeModule.Color) => tsl.vec3(color.r, color.g, color.b);
			const p = tsl.positionWorld.xz;
			const layers = tsl.attribute('color', 'vec4');
			const gp = p.mul(values.grassRepeat);
			const ep = p.mul(values.earthRepeat);
			const rp = p.mul(values.rockRepeat);
			const grass = tsl.texture(maps.grass.color, gp);
			const soil = tsl.texture(maps.earth.color, ep);
			const rock = tsl.texture(maps.rock.color, rp);
			const bump = (texture: ThreeModule.Texture, at: typeof p) =>
				tsl.texture(texture, at).xyz.mul(2).sub(1);
			const broad = tsl.texture(maps.earth.color, p.mul(0.011)).a;
			const grassShare = tsl.clamp(
				layers.r.mul(1.8).sub(0.4).add(grass.a.sub(soil.a).mul(0.9)),
				0,
				1,
			);
			const blade = grass.rgb.mul(
				tsl.mix(tint(values.groundLush), tint(values.groundDry), layers.a),
			);
			const mudShare = tsl.clamp(
				layers.g.mul(1.6).sub(0.3).add(tsl.float(0.5).sub(soil.a).mul(0.8)),
				0,
				1,
			);
			const scorchShare = tsl.clamp(layers.b.mul(1.5).sub(0.2).add(soil.a.sub(0.5).mul(0.6)), 0, 1);
			// The ground stands at the origin unturned, so its own normal is the world's.
			const n = tsl.normalLocal;
			const rockShare = tsl.clamp(
				tsl
					.float(1)
					.sub(n.y)
					.sub(0.2)
					.mul(5)
					.add(tsl.positionWorld.y.sub(40).div(60))
					.add(rock.a)
					.sub(0.5),
				0,
				1,
			);
			let color = tsl.mix(soil.rgb.mul(tint(values.groundEarth)), blade, grassShare);
			color = tsl.mix(color, soil.rgb.mul(tint(values.groundMud)), mudShare);
			color = tsl.mix(color, soil.rgb.mul(tint(values.groundScorch)), scorchShare);
			color = tsl.mix(color, rock.rgb.mul(tint(values.groundStone)), rockShare);
			let rough = tsl.mix(tsl.float(0.93), tsl.float(0.85), grassShare);
			rough = tsl.mix(rough, tsl.float(0.35), mudShare);
			rough = tsl.mix(rough, tsl.float(0.97), scorchShare);
			rough = tsl.mix(rough, tsl.float(0.85), rockShare);
			let b = tsl.mix(bump(maps.earth.normal, ep), bump(maps.grass.normal, gp), grassShare);
			b = tsl.mix(b, tsl.vec3(0, 0, 1), mudShare.mul(0.7));
			b = tsl.mix(b, bump(maps.rock.normal, rp), rockShare);
			const tangent = tsl.normalize(tsl.vec3(1, 0, 0).sub(n.mul(n.x)));
			const world = tsl.normalize(
				tangent.mul(b.x).add(tsl.cross(tangent, n).mul(b.y)).add(n.mul(b.z)),
			);
			material.colorNode = color.mul(broad.mul(0.5).add(0.75));
			material.roughnessNode = rough;
			material.metalnessNode = tsl.float(0);
			material.normalNode = tsl.normalize(tsl.cameraViewMatrix.mul(tsl.vec4(world, 0)).xyz);
			return material;
		},
		grass({ color, roughness, amount, speed }) {
			const material = new three.MeshStandardNodeMaterial({
				color,
				roughness,
				metalness: 0,
				side: three.DoubleSide,
			});
			const phase = tsl.attribute(GRASS_PHASE, 'float');
			const t = time.mul(speed);
			const gust = tsl.sin(t.add(phase)).add(tsl.sin(t.mul(2.3).add(phase.mul(1.7))).mul(0.4));
			const bend = uv.y.mul(uv.y).mul(amount).mul(gust);
			material.positionNode = tsl.positionLocal.add(
				tsl.vec3(bend.mul(0.8), bend.abs().mul(-0.25), bend.mul(0.6)),
			);
			return material;
		},
		flag({ color, roughness, amount, speed }) {
			const material = new three.MeshStandardNodeMaterial({
				color,
				roughness,
				metalness: 0,
				side: three.DoubleSide,
			});
			const phase = tsl.dot(tsl.modelPosition.xz, tsl.vec2(0.31, 0.19));
			const t = time.mul(speed).add(phase);
			const ripple = tsl
				.sin(t.sub(uv.x.mul(7)))
				.add(tsl.sin(t.mul(1.9).sub(uv.x.mul(13)).add(uv.y.mul(3))).mul(0.35));
			material.positionNode = tsl.positionLocal.add(
				tsl.vec3(0, uv.x.mul(uv.x).mul(-0.18), ripple.mul(amount).mul(uv.x)),
			);
			return material;
		},
		embers({ color, roughness, metalness, ember, glow }) {
			const material = new three.MeshStandardNodeMaterial({ color, roughness, metalness });
			const p = tsl.positionWorld.mul(2.7);
			const a = tsl
				.sin(p.x.mul(1.7).add(tsl.sin(p.z.mul(2.3))))
				.mul(tsl.sin(p.z.mul(1.9).add(tsl.sin(p.y.mul(2.9)))));
			const cracks = tsl.pow(tsl.float(1).sub(a.abs()), 22);
			const pulse = tsl
				.sin(time.mul(2.6).add(p.x.mul(0.7)).add(p.z.mul(0.5)))
				.mul(0.45)
				.add(0.55);
			const low = tsl.clamp(
				tsl.float(1.4).sub(tsl.positionWorld.y.sub(tsl.modelPosition.y).mul(0.6)),
				0,
				1,
			);
			const patches = tsl.smoothstep(
				0.25,
				0.85,
				tsl.sin(p.x.mul(0.45).add(1.3)).mul(tsl.sin(p.z.mul(0.5).add(p.y.mul(0.3)))),
			);
			const emberColor = new three.Color(ember);
			material.emissiveNode = tsl
				.vec3(emberColor.r, emberColor.g, emberColor.b)
				.mul(cracks.mul(pulse).mul(low).mul(patches).mul(glow));
			material.roughnessNode = tsl.mix(tsl.float(roughness), tsl.float(1), cracks);
			return material;
		},
		setTime(seconds) {
			time.value = seconds;
		},
	};
}
