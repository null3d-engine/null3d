// A screen that shows a live picture: a texture that a scene pass draws, such as a security
// camera's view, with the screen's own canvas over it for the camera's text. It builds on
// `createScreen`: the canvas, its refresh and its rectangles are the screen's, and only the panel's
// material changes, to one that grades the picture as a security monitor shows it.
import type { Material, SketchContext, Texture } from '@null3d/engine';
import feedShader from './feed.wgsl';
import { createScreen, type Screen, type ScreenOptions } from './index';

/** What `createFeedScreen` takes: a screen's options and the picture it shows. */
export interface FeedScreenOptions extends Omit<ScreenOptions, 'lcd'> {
	/** The live picture, such as `textures.fromPass` gives for a scene pass. */
	feed: Texture;
	/** How much the picture's gain lifts a dark scene, from 0 for none to 1. The default is 0.6. */
	gain?: number;
	/** How brightly the panel glows. The default is 1.4. */
	glow?: number;
}

/** A screen whose panel shows a live picture under its canvas. */
export interface FeedScreen extends Omit<Screen, 'material' | 'set' | 'boot'> {
	/** The panel's material, which reads the picture and the canvas. */
	readonly material: Material;
	/** Sets the panel's power, from 0 for off to 1, and the picture's gain. */
	set(values: { power?: number; gain?: number }): void;
}

/**
 * Makes a screen that shows `feed` under its canvas. Draw the canvas's text with a clear
 * background, so the picture shows through it. The panel keeps the LCD look's structure.
 */
export function createFeedScreen(ctx: SketchContext, options: FeedScreenOptions): FeedScreen {
	const { feed, gain = 0.6, glow = 1.4, ...rest } = options;
	const screen = createScreen(ctx, { ...rest, lcd: false });
	const material = ctx.materials.shader({
		wgsl: feedShader,
		textures: { screen: screen.texture, feed },
		uniforms: {
			resolution: [screen.width, screen.height],
			glow,
			power: 1,
			subpixels: 0.6,
			scan: 0.45,
			dead: 0.0015,
			gain,
		},
	});
	screen.mesh.setMaterial(material);
	screen.material.destroy();
	const { set: _set, boot: _boot, material: _plain, ...kept } = screen;
	return {
		...kept,
		material,
		set(values) {
			if (values.power !== undefined) material.setUniform('power', values.power);
			if (values.gain !== undefined) material.setUniform('gain', values.gain);
		},
		destroy() {
			screen.mesh.destroy();
			material.destroy();
			screen.texture.destroy();
		},
	};
}
