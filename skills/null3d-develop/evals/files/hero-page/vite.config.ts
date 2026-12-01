// The dev server and the build. `bun run dev` serves the site with live reload; `bun run build`
// writes the static site to dist/, which Cloudflare Pages serves.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import null3d from '@null3d/vite-plugin';
import { defineConfig, type Plugin } from 'vite';
import { pageIdFromPath, pageUrl } from './src/lib/docs-paths.ts';
import { REPO } from './scripts/docs.ts';
import { type DocsSite, fillDocsView, pageFragment, renderDocs } from './scripts/docs-render.ts';
import { llmsTxt } from './scripts/llms.ts';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const CONTENT = join(ROOT, 'content');

/** The skills that every release carries as a zip file beside its source. */
const SKILLS = ['null3d-develop', 'null3d-port-threejs'];

/** The zip of one skill: the latest release's, or the release that `version` names. */
const skillZip = (skill: string, version?: string) =>
	version
		? `https://github.com/${REPO}/releases/download/${version}/${skill}.zip`
		: `https://github.com/${REPO}/releases/latest/download/${skill}.zip`;

/**
 * The short links that install a skill: `/skills/<name>` gives the latest release's zip and
 * `/skills/<name>/<tag>` the zip of that release. The agents guide names these links, so no release
 * number sits in the docs. They are routes of the site, not moves of a docs page, so they live
 * here rather than in the synced content. Cloudflare matches the path as it arrives, so each link
 * has a rule with and without its closing slash.
 */
const SKILL_REDIRECTS = [
	...SKILLS.flatMap((skill) => [
		`/skills/${skill}/:version https://github.com/${REPO}/releases/download/:version/${skill}.zip 302`,
		`/skills/${skill}/:version/ https://github.com/${REPO}/releases/download/:version/${skill}.zip 302`,
		`/skills/${skill} ${skillZip(skill)} 302`,
		`/skills/${skill}/ ${skillZip(skill)} 302`,
	]),
	'/skills /docs/guides/agents/ 302',
	'/skills/ /docs/guides/agents/ 302',
].join('\n');

/**
 * The docs: each page at /docs/<id>/ as its own document, its article as JSON for moving between
 * pages without a reload, its markdown at /docs/<id>.md, the search list, llms.txt, the sitemap, the
 * redirects of moved pages and the short links that install a skill. The dev server renders the docs
 * on first use and again after the synced content changes; the build renders them once and fails on
 * a broken link.
 */
function docs(): Plugin {
	let site: Promise<DocsSite> | null = null;
	let strict = false;
	const load = () => {
		site ??= renderDocs(ROOT, { strict }).then((s) => {
			for (const p of s.problems) console.warn(`docs: ${p}`);
			return s;
		});
		return site;
	};
	const send = (res: import('node:http').ServerResponse, type: string, body: string) => {
		res.setHeader('content-type', type);
		res.end(body);
	};
	return {
		name: 'site:docs',
		configResolved(config) {
			strict = config.command === 'build';
		},
		configureServer(server) {
			server.watcher.add(CONTENT);
			server.watcher.on('all', (_event, file) => {
				if (!file.startsWith(CONTENT)) return;
				site = null;
				server.ws.send({ type: 'full-reload' });
			});
			server.middlewares.use(async (req, res, next) => {
				const path = (req.url ?? '/').split(/[?#]/)[0];
				try {
					if (path === '/skills' || path === '/skills/') {
						res.statusCode = 302;
						res.setHeader('location', '/docs/guides/agents/');
						return res.end();
					}
					const skill = /^\/skills\/([^/]+)(?:\/([^/]+))?\/?$/.exec(path);
					if (skill) {
						const [, name, version] = skill;
						if (!name || !SKILLS.includes(name)) {
							res.statusCode = 404;
							return res.end();
						}
						res.statusCode = 302;
						res.setHeader('location', skillZip(name, version));
						return res.end();
					}
					if (path === '/llms.txt') return send(res, 'text/plain; charset=utf-8', llmsTxt(ROOT));
					if (path === '/sitemap.xml') return send(res, 'application/xml', (await load()).sitemap);
					if (path === '/docs/search.json') return send(res, 'application/json', (await load()).searchIndex);
					const id = pageIdFromPath(path.replace(/(\/page\.json|\.md)$/, '/'));
					if (id === null) return next();
					const page = (await load()).pages.get(id);
					if (!page) return next();
					if (path.endsWith('/page.json')) return send(res, 'application/json', pageFragment(page));
					if (path.endsWith('.md')) return send(res, 'text/markdown; charset=utf-8', page.markdown);
					// A page's address without its closing slash moves to the address with it.
					if (path !== pageUrl(id)) {
						res.statusCode = 301;
						res.setHeader('location', pageUrl(id));
						return res.end();
					}
					const html = await server.transformIndexHtml(path, readFileSync(join(ROOT, 'index.html'), 'utf8'), req.originalUrl);
					return send(res, 'text/html; charset=utf-8', fillDocsView(html, await load(), page));
				} catch (e) {
					next(e);
				}
			});
		},
		// The home page's document carries the docs view's sidebar too, so docs pages open in place.
		transformIndexHtml: {
			order: 'post',
			async handler(html, ctx) {
				// The dev server's docs pages fill their own view after this.
				return ctx.server && pageIdFromPath(ctx.path) !== null ? html : fillDocsView(html, await load());
			},
		},
		generateBundle: {
			order: 'post',
			async handler(_options, bundle) {
			const s = await load();
			const index = bundle['index.html'];
			if (!index || index.type !== 'asset') throw new Error('The build has no index.html.');
			const base = String(index.source);
			const emit = (fileName: string, source: string) => this.emitFile({ type: 'asset', fileName, source });
			for (const page of s.pages.values()) {
				const dir = pageUrl(page.id).slice(1);
				emit(`${dir}index.html`, fillDocsView(base, s, page));
				emit(`${dir}page.json`, pageFragment(page));
				emit(`docs/${page.id}.md`, page.markdown);
			}
			emit('docs/search.json', s.searchIndex);
			emit('sitemap.xml', s.sitemap);
			emit('llms.txt', llmsTxt(ROOT));
			emit('_redirects', `${[s.redirects, SKILL_REDIRECTS].filter(Boolean).join('\n')}\n`);
			},
		},
	};
}

export default defineConfig({
	// The list that `bunx @null3d/cli shaders record` writes: a build copies only the shader builds
	// of the words that the page draws with, not the engine's whole set.
	plugins: [null3d({ shaders: { list: 'shader-permutations.txt' } }), docs()],
	server: { port: 5173 },
	// The dev server prebundles the add-ons together at its start. Found one by one as the scene
	// imports them, each new one rebuilds the bundles, and an add-on whose module had already loaded
	// then fails to import the shared part it loads later, such as the water add-on's spray.
	optimizeDeps: {
		include: ['@null3d/grass', '@null3d/impostors', '@null3d/particles', '@null3d/splats', '@null3d/terrain', '@null3d/water', '@null3d/wind'],
	},
	build: {
		target: 'es2022',
		outDir: 'dist',
		emptyOutDir: true,
		assetsDir: 'static',
	},
	clearScreen: false,
});
