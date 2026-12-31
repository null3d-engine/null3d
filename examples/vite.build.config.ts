// The production build of the examples page and every demo, against this checkout's packages, as
// `bun run examples:build` makes it. Addresses are relative, so the build works under any prefix.
// `bun run examples:preview` serves the build with the isolation headers and the sample files
// under /samples/, which the demos that load files read. A website that ships the demos builds
// the same page with its own config: .dev/examples.md says how.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vite';
import null3d from '../packages/vite-plugin/src/index.ts';
import { refuseStaleCore } from '../tools/lib/core-sources.ts';
import {
	DEV_CERT_DIR,
	requireDevCertificate,
	servesHttp2,
	servesHttps,
} from '../tools/lib/dev-https.ts';
import { samplesServer } from '../tools/lib/samples.ts';
import { ensureShaderModules, refuseStaleCompiler } from '../tools/lib/shader-modules.ts';
import { sourceResolve } from '../tools/lib/source-condition.ts';

const repo = join(import.meta.dirname, '..');
/** The words that the demos draw with, which this build compiles instead of every word. */
const PERMUTATIONS = join(import.meta.dirname, 'shader-permutations.txt');

export default defineConfig(({ command, isPreview }) => {
	// The preview serves the demos, which a person may open from another machine, so it uses HTTPS
	// by default: a secure origin is what makes WebGPU, and so the High and Ultra presets,
	// available. NULL3D_HTTPS=0 opts out for a loopback-only server, which is secure already.
	const https = servesHttps(command);
	if (https) requireDevCertificate(repo);
	// The engine imports the shader modules, which git does not keep. A preview serves a build that
	// already holds them.
	if (!isPreview) {
		refuseStaleCore(repo);
		refuseStaleCompiler(repo);
		// The production build of the showcases compiles only the words that the demos draw with. A
		// caller that names another list, or names one as empty for a full build, decides for itself.
		if (existsSync(PERMUTATIONS) && process.env.NULL3D_SHADER_PERMUTATIONS === undefined)
			process.env.NULL3D_SHADER_PERMUTATIONS = PERMUTATIONS;
		ensureShaderModules(repo);
	}
	return {
		root: import.meta.dirname,
		base: './',
		// The engine's test switches, such as ?hold= and ?gpu=, work in this build too.
		// The certificate lives at the repository's root, where `bun run dev-cert` writes it, not
		// under this config's root.
		plugins: [
			null3d({
				https,
				http2: servesHttp2(),
				certDir: join(repo, DEV_CERT_DIR),
				urlSwitches: true,
				pipelineList: 'pipeline-lists.json',
				shaders: { modules: ['lib/map-frame.wgsl', 'showcase/creek/ripple-light.wgsl'] },
			}),
			samplesServer(repo),
		],
		// The demos take the packages' source, not the files that their pack step builds.
		resolve: sourceResolve,
		logLevel: 'warn',
		build: { outDir: join(repo, 'target/examples'), emptyOutDir: true },
		preview: { port: Number(process.env.NULL3D_PORT ?? 5173) },
	};
});
