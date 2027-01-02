// A sheet of the menu: panels, and words over them, in two instance batches on the overlay. Places
// are in CSS pixels from the canvas's top left corner, with y down, as on a web page. The overlay's
// y points up, so the sheet turns the sign.
import type { InstanceBatch, SketchContext } from '@null3d/engine';
import type { Cell, WordAtlas } from './atlas';

/** A panel with round corners and an edge line. Its values: width, height, corner radius, line. */
const PANEL = /* wgsl */ `
struct Uniforms { clip: vec4f }

// Keeps what lies inside the sheet's window, a rectangle in the canvas's pixels.
fn inside(input: SurfaceInput) -> f32 {
    let at = input.fragCoord.xy;
    return select(0.0, 1.0, all(at >= material.clip.xy) && all(at < material.clip.zw));
}

fn unlit(input: SurfaceInput) -> vec4f {
    let size = object.values.xy;
    let radius = object.values.z;
    let corner = abs((input.uv - 0.5) * size) - size * 0.5 + radius;
    let edge = length(max(corner, vec2f(0.0))) + min(max(corner.x, corner.y), 0.0) - radius;
    // The size of a canvas pixel in the overlay's units.
    let pixel = fwidth(input.uv.y) * size.y;
    let fill = saturate(0.5 - edge / pixel);
    // The line lies along the inside of the edge, a little brighter than the panel.
    let line = saturate(0.5 + (edge + object.values.w) / pixel) * step(0.01, object.values.w);
    let color = input.vertexColor;
    return vec4f(mix(color.rgb, vec3f(0.35), line * 0.6), color.a * fill * inside(input));
}
`;

/** One word of the atlas. Its values: the cell's left, top, width and height in texels. */
const WORD = /* wgsl */ `
struct Uniforms { clip: vec4f }

// Keeps what lies inside the sheet's window, a rectangle in the canvas's pixels.
fn inside(input: SurfaceInput) -> f32 {
    let at = input.fragCoord.xy;
    return select(0.0, 1.0, all(at >= material.clip.xy) && all(at < material.clip.zw));
}
var atlas: texture_2d<f32>;

fn unlit(input: SurfaceInput) -> vec4f {
    let size = vec2f(textureDimensions(atlas));
    let at = object.values.xy + vec2f(input.uv.x, 1.0 - input.uv.y) * object.values.zw;
    let uv = vec2f(at.x / size.x, 1.0 - at.y / size.y);
    let ink = textureSampleLevel(atlas, atlasSampler, uv, 0.0).a;
    return vec4f(input.vertexColor.rgb, input.vertexColor.a * ink * inside(input));
}
`;

/** A color with its opacity: linear red, green and blue, as a batch's `colors` take them. */
export type Ink = readonly [number, number, number, number];

/** The rows of one batch, filled from the start in each layout of the menu. */
class Rows {
	readonly values: Float32Array;
	private used = 0;

	constructor(private readonly batch: InstanceBatch) {
		this.values = batch.values as Float32Array;
	}

	begin(): void {
		this.used = 0;
	}

	/** Writes a row, and returns where its four values start. It makes no arrays. */
	put(x: number, y: number, width: number, height: number, ink: Ink): number {
		const { positions, scales, colors, count } = this.batch;
		const row = this.used++;
		if (row >= count) throw new Error('the menu has more items than its batch has rows');
		positions[row * 3] = x + width / 2;
		positions[row * 3 + 1] = -(y + height / 2);
		scales[row * 3] = width;
		scales[row * 3 + 1] = height;
		colors?.set(ink, row * 4);
		return row * 4;
	}

	end(): void {
		this.batch.setActiveCount(this.used);
		this.batch.markDirty();
	}
}

export class Sheet {
	private readonly panels: Rows;
	private readonly words: Rows;
	private readonly materials: { set(values: { clip: readonly number[] }): void }[] = [];
	private readonly clip = [0, 0, 1e5, 1e5];
	private readonly uniforms = { clip: this.clip };

	/** A sheet whose panels draw at `order` and whose words draw right over them. */
	constructor(
		{ scene, geometry, materials }: SketchContext,
		private readonly atlas: WordAtlas,
		layers: number,
		order: number,
	) {
		const quad = geometry.plane({ width: 1, height: 1 });
		const batch = (wgsl: string, count: number, over: number, textures = {}) => {
			const material = materials.shader({
				wgsl,
				textures,
				alphaMode: 'blend',
				uniforms: this.uniforms,
			});
			this.materials.push(material);
			const rows = scene.createInstances(quad, count, {
				material,
				colors: true,
				values: true,
				layers,
			});
			rows.setRenderOrder(over);
			return new Rows(rows);
		};
		this.panels = batch(PANEL, 40, order);
		this.words = batch(WORD, 120, order + 1, { atlas: atlas.texture });
	}

	begin(): void {
		this.panels.begin();
		this.words.begin();
	}

	end(): void {
		this.panels.end();
		this.words.end();
	}

	/** Shows the sheet inside a window only, as a list that scrolls needs. */
	window(x: number, y: number, width: number, height: number): void {
		const { clip } = this;
		const { ratio } = this.atlas;
		clip[0] = Math.round(x * ratio);
		clip[1] = Math.round(y * ratio);
		clip[2] = Math.round((x + width) * ratio);
		clip[3] = Math.round((y + height) * ratio);
		for (const material of this.materials) material.set(this.uniforms);
	}

	panel(x: number, y: number, width: number, height: number, ink: Ink, radius = 8, line = 0) {
		const { panels } = this;
		const at = panels.put(x, y, width, height, ink);
		panels.values[at] = width;
		panels.values[at + 1] = height;
		panels.values[at + 2] = radius;
		panels.values[at + 3] = line;
	}

	/** Draws a word with its top at `y`. `align` is 0 for left and 1 for right. */
	word(cell: Cell, x: number, y: number, ink: Ink, align = 0): void {
		const { words, atlas } = this;
		const { ratio } = atlas;
		const [width, height] = [cell.width / ratio, cell.height / ratio];
		// The corner goes on a whole pixel of the canvas, so that no texel falls between two.
		const left = Math.round((x - width * align) * ratio) / ratio;
		const at = words.put(left, Math.round(y * ratio) / ratio, width, height, ink);
		words.values[at] = cell.left;
		words.values[at + 1] = cell.top;
		words.values[at + 2] = cell.width;
		words.values[at + 3] = cell.height;
	}
}
