// Adds a full-screen pass or a custom effect, takes it away, and adds it again with the same shader,
// for the test of passes that come back. `?kind=` names the one: a pass, an effect, or an effect
// after another that stays, which the engine joins with it in a group before bloom, or in its last
// pass. A material goes with each, since the engine frees the shader programs that nothing draws
// with when a material is destroyed. After each change the sketch posts what the picture shows, and
// waits for the page to look at it. The kind `layer` keeps a sky layer and destroys only a material.
import { defineFeature, defineSketch } from '@null3d/engine';
import veil from './sky-layer-scene-pass.wgsl';

const KIND = new URL(import.meta.url).searchParams.get('kind');

/** Times that the pass or the effect comes. */
const ROUNDS = 3;
/** The kinds whose effect joins one that stays. */
const JOINS = KIND === 'group' || KIND === 'fold';
/**
 * Frames that a change draws before the page may look, so that its programs are built. Joined
 * effects build one after the other, and a sky layer fills the sky's map in steps.
 */
const FRAMES = JOINS || KIND === 'layer' ? 60 : 12;

/** Red over the top half of the pass's texture, and green over the other. */
const paint = /* wgsl */ `
fn effect(input: EffectInput) -> vec4f {
    return select(vec4f(0.1, 0.8, 0.2, 1.0), vec4f(0.9, 0.1, 0.1, 1.0), input.uv.y < 0.5);
}
`;

/** The frame a little darker, for the effect that stays. */
const dim = /* wgsl */ `
fn effect(input: EffectInput) -> vec4f {
    return vec4f(input.color.rgb * 0.8, input.color.a);
}
`;

/** The frame with its red and blue in each other's place. */
const swap = /* wgsl */ `
fn effect(input: EffectInput) -> vec4f {
    return input.color.bgra;
}
`;

/** The description of the sky layer. */
const LAYER = defineFeature({
	name: 'veil',
	frame: 'background',
	kind: 'draw',
	provides: ['sky'],
	views: ['main', 'scenePass', 'reflection'],
});

export default defineSketch(({ scene, geometry, materials, textures, render, post, page }) => {
	scene.setBackground('#203050');
	scene.setActiveCamera(scene.createPerspectiveCamera({ position: [0, 0, 6], target: [0, 0, 0] }));
	const plane = geometry.plane({ width: 3, height: 3 });
	scene
		.createMesh({ mesh: plane, material: materials.unlit({ color: '#c06020' }) })
		.setPosition(-2, 0, 0);

	if (JOINS) post.addEffect({ wgsl: dim });
	if (KIND === 'group') post.set({ bloom: {} });

	/** Adds the pass, on a screen of its own, or the effect. Returns what takes it away. */
	const add = (): (() => void) => {
		if (KIND === 'pass') {
			const pass = render.addPass({
				kind: 'fullscreen',
				wgsl: paint,
				writes: 'painted',
				size: [64, 64],
			});
			const material = materials.unlit({ map: textures.fromPass(pass) });
			const screen = scene.createMesh({ mesh: plane, material, position: [2, 0, 0] });
			return () => {
				screen.destroy();
				material.destroy();
				render.removePass(pass);
			};
		}
		const effect = post.addEffect({ wgsl: swap });
		const material = materials.unlit({ color: '#ffffff' });
		return () => {
			post.removeEffect(effect);
			material.destroy();
		};
	};

	let frameWaiters: (() => void)[] = [];
	const frames = async (count: number) => {
		for (let k = 0; k < count; k++)
			await new Promise<void>((resolve) => frameWaiters.push(resolve));
	};
	let go: (() => void) | undefined;
	page.onMessage(() => go?.());
	const look = async (shows: string) => {
		await frames(FRAMES);
		await new Promise<void>((resolve) => {
			go = resolve;
			page.post('look', shows);
		});
	};
	const keepLayer = async () => {
		scene.setBackground({ sky: {} });
		scene.setSkyLayer(LAYER, { wgsl: veil, refresh: 0 });
		const material = materials.unlit({ color: '#ffffff' });
		await look('layer');
		material.destroy();
		await look('layer');
	};
	(async () => {
		if (KIND === 'layer') {
			await keepLayer();
			page.post('done', null);
			return;
		}
		await look('without');
		for (let round = 0; round < ROUNDS; round++) {
			const remove = add();
			await look('with');
			remove();
			await look('without');
		}
		page.post('done', null);
	})().catch((error: unknown) =>
		page.post('done', error instanceof Error ? error.message : String(error)),
	);
	return {
		onUpdate() {
			const waiting = frameWaiters;
			frameWaiters = [];
			for (const resolve of waiting) resolve();
		},
	};
});
