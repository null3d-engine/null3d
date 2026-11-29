// How the dev server serves the engine's generated modules: the shader builds and the tables that
// the shader build writes into packages/engine/src/generated.
import type { Plugin } from 'vite';

/** The address or file of one of the engine's generated modules. */
const GENERATED_MODULE = /\/packages\/engine\/src\/generated\/[^/?]+\.(?:js|ts)(?:\?|$)/;

/**
 * Serves the engine's generated modules without a source map. The dev server otherwise writes a
 * full source map into each answer of a module that has none, with the whole source inside it,
 * which makes a shader module's answer about five times its file. A shader page downloads
 * hundreds of these modules at once. Nobody steps through the generated text, so its answers carry
 * the code alone. The generated TypeScript modules, such as core.ts, gpu.ts and shaders.ts, also
 * lose the map that stripping their types makes, with their source inside it; the stripping keeps
 * their lines. An empty map tells the server that the module has one. Vite keeps a transform's
 * map only when the transform changed the code, and a module that imports nothing comes back from
 * every other plugin unchanged, so the code gains a final line break.
 */
export function generatedModulesWithoutMaps(): Plugin {
	return {
		name: 'null3d-generated-modules-without-maps',
		apply: 'serve',
		enforce: 'post',
		transform(code, id) {
			if (!GENERATED_MODULE.test(id)) return null;
			return { code: `${code}\n`, map: { mappings: '' } };
		},
	};
}
