# Writing docs

This guide holds the detail behind the "Writing docs" rules in [AGENTS.md](../AGENTS.md#writing-docs). It covers how a page under `docs/` is ordered and how much code it shows. It also covers what its technical details blocks hold, what it must cover, and how it links to demos and code.

AGENTS.md's sentence rules apply to every page, and `bun run docs:style` checks their mechanical part. The owner set these aims ([D-401](decisions/D-401-docs-structure.md)).

## The aims

A page is for a developer who uses the engine. It meets six aims:

1. A person can read it from the top, and each part follows from the one before.
2. Prose carries the explanation, and code shows use in short examples.
3. The facts that an implementer needs are on the page, in collapsible technical details blocks.
4. It matches the code, and it covers each feature with its limits and its costs.
5. It links freely to the demos and the source code behind the feature.
6. It gives the reason for each design choice that a reader meets, tied to what null3D is built for.

## Order and flow

The areas run from learning to reference. They are getting started, concepts, guides, cookbook, shaders, porting, the API, the command-line tool and errors.

Groups inside an area follow D-401. In `tools/lib/docs.ts`, `AREAS` sets the areas and their groups, and `PAGES` lists the pages in reading order. The generator writes `docs/nav.json` from both.

Within a group, a page assumes only what the pages before it explain. A page that needs a later idea links to it where it needs it. One sentence says what the reader finds there.

### The order inside a page

Most feature pages follow this order, and leave out a part that has nothing to say:

1. What the feature does, and when to use it. A page opens with this text, not a diagram.
2. The smallest example that works.
3. The settings and their defaults, often as a table.
4. The limits, each a present fact with its workaround.
5. The performance: what the feature costs, and what to turn down.
6. The demos and pages that relate to it.
7. On an `api/` page, the link to the API reference under its "API reference" heading.

A page about a feature with several main calls or settings groups, such as some add-ons, may repeat parts 2 to 5 for each. Each heading answers one question that a reader asks, such as "Turn shadows on" or "What a cascade costs". A section that answers two questions splits in two.

### Split, merge and move

Split a page when readers look up its topics apart, or when a reader scrolls past whole topics to find one. Merge two pages when a reader always needs both. Before a split, fold dense detail into technical details blocks, which often makes the split unneeded.

A page keeps its ID. A page that moves gets an entry in `docs/moves.json`, and no entry leaves that file. The skills, the engine's messages and the package READMEs link to pages by ID.

## Code on a page

Prose explains the feature, and code shows how to use it.

- A code block shows one idea, in about 25 lines or fewer in the main text.
- When one call says it, name the call in backticks inside a sentence instead of showing a code block.
- Longer code goes into the cookbook, a demo or a technical details block after the short example. Link a demo's file rather than paste it.
- A written page repeats no signatures or member lists. The generated API reference holds them, and the page links to it.
- A table of settings is better than a block of commented options.
- A code block uses only calls that the engine exports.

The cookbook and the command-line page show more code, because code is their content. They still keep one idea to a block.

## Technical details blocks

A technical details block holds facts for implementers, and the website shows it closed. Use the blocks freely. A closed block costs a casual reader nothing, and an implementer finds the fact on the page that needs it. Put each block after the text that it expands.

A block holds facts such as these:

- How the feature works inside: its technique, the passes it adds and the data it keeps.
- What it costs: CPU and GPU time, memory, download size and shader builds, with the benchmark behind each figure.
- How WebGPU, its compatibility mode and WebGL2 differ, and what each quality preset changes.
- Edge cases, precision and the order of operations.
- Longer code that the main text's example leaves out.
- A diagram of how the feature works, after the text that it expands.

The page must read right with every block closed. So instructions, defaults, limits and errors stay in the main text. The summary names what the block holds, and the block keeps this form:

```markdown
<details>
<summary>Technical details: how the cascades split</summary>

The body, in Markdown.

</details>
```

A block holds no heading and no other block. It never sits in a list item or a table. `bun run docs:style` refuses a block that breaks the form.

## Match the code, and cover every feature

The docs describe the engine that the repository builds now. Check each fact against the source when you write it: a default, a limit, a name, an error code or a figure. A change to a public API updates its page in the same branch (hard rule 18).

Each feature has one page that owns it. That page states:

- What the feature does, and how to turn it on.
- Its defaults.
- Its support on WebGPU, WebGPU's compatibility mode and WebGL2, with any fallback.
- What each quality preset changes.
- Its limits, as present facts with workarounds (hard rule 19).
- Its cost, and what to turn down when a frame runs long.
- The error codes that it raises, linked to their pages.

Other pages link to the owner page and keep a short summary, not its facts. D-401 names the owner of each topic that several pages tell.

Settings tables live on API pages, and a concept page explains how a feature works and links its table. Two concept pages are the exceptions. `concepts/instances` owns the instance batch options, and the generated `concepts/quality-preset-tables` lists each preset's values. The [gaps guide](gaps.md) lists what the engine lacks, and a page states such a limit without a promise.

A generated page takes its fixes at its source, never in the page. The API reference comes from the TSDoc comments and the error pages from `packages/engine/src/errors/codes.ts`. The three.js mapping comes from `docs/data/threejs-mapping.json`, and the shader library from its WGSL modules' doc comments.

The page list comes from `tools/lib/docs.ts`. The quality preset tables come from `packages/engine/src/quality/preset-docs.ts`, and the first-use shaders page from `crates/null3d-shaders/shaders.toml`.

## Give the reasons for design choices

null3D is built for two things: high performance, and scenes that work in every major browser on every current device. The docs home page says so in its first paragraph. A reader who meets a choice that costs them something should learn which goal it serves. Examples are a required setup step, a limit, a default or a rule such as "no allocation in the frame loop".

- Give the reason where the reader meets the choice, not only on one page. One or two sentences in the main text are often enough.
- A longer reason, with its figures, goes into a technical details block, or into a "Why" section on the concept page that owns the design. The architecture page's "Why the work is split this way" is the model.
- Name the benchmark or the browser and GPU fact behind a figure.
- Retell the reason from the decision record in `.dev/decisions/` for a developer who uses the engine. Public pages never link to `.dev/`.

## Links to demos and code

Link freely to the demos and to the source code. Coding agents read these pages as well as people, and an agent follows a link to the code to see how a feature works. A link between docs pages is relative, such as `../api/lights.md`, and a written API page links its reference as `reference/<page>.md`. A link into the repository's code or demos is absolute, because the pages ship inside the npm package and on the website.

- A feature's page links to the demos that show it. `examples/demos.ts` lists every demo.
- A link to one demo points at that demo's own folder: `https://github.com/null3d-engine/null3d/tree/main/examples/<demo>`.
- A link to one file of a demo points at that file: `https://github.com/null3d-engine/null3d/blob/main/examples/<demo>/<file>`.
- A page links the whole `examples` folder only when it means every demo.
- Link to the source behind each feature that a section describes. That can be its TypeScript module, Rust crate or WGSL module, an add-on's source, a starter template or a test page. The form is `https://github.com/null3d-engine/null3d/blob/main/<path>`.
- Put a code link beside the fact that it backs. It can sit in the main text or in a technical details block.
- Link to a file, not to a line number, because line numbers move with each change.
- Link code and demos on main, never on another branch. Main keeps no generated page, so text outside the docs that links a generated page points at the `generated` branch. The engine's error messages do this. A page may quote such a message exactly, as the debugging guide does; that quoted link is the one exception for a page.
- Never link to `.dev/` or to the maintainers' private files. The docs style check refuses a mention of `.dev/` in a public page.

The commit hook checks that each new external link answers.

## Kinds of page

| Kind | Opens with | Holds |
| --- | --- | --- |
| Getting started | What the reader has at the end | Steps in order, each with its command or code, and how to check that it worked |
| Concept | A plain explanation | How the engine works, short examples, limits and costs, and no lists of API members. Its diagram goes in a technical details block after the opening text |
| Guide | The task, and when a reader needs it | Steps toward a result, with each choice and its trade-off |
| Cookbook | A list of its recipes | Short recipes, each a working sketch for one task |
| API | What the area of the API does | The main calls in use, settings, limits, and the link to the generated reference |
| Porting | The three.js idea and its null3D match | What changes, what ports as it is, and what does not port |
