---
id: guides/agents
title: Working with AI agents
summary: "Installing the null3D skills in Claude Code, claude.ai and other agent tools; prompts that build a new scene or port a project; docs by ID; the test loop; the MCP server and the in-page inspector."
---

# Working with AI agents

null3D comes with two agent skills. A skill is a folder of instructions that a coding agent loads when a task needs it.

| Skill | What it does |
| --- | --- |
| [`null3d-develop`](https://github.com/null3d-engine/null3d/tree/main/skills/null3d-develop) | Builds, debugs and speeds up null3D projects, including product and marketing pages |
| [`null3d-port-threejs`](https://github.com/null3d-engine/null3d/tree/main/skills/null3d-port-threejs) | Ports three.js and React Three Fiber projects to null3D |

Each release of the engine has its own skills. The links in this page give the latest release's skills. [Other agent tools](#other-agent-tools) shows how to pin an older release.

## Claude Code

```sh
claude plugin marketplace add null3d-engine/null3d
claude plugin install null3d@null3d
```

The plugin holds the skills of the latest release ([marketplace.json](https://github.com/null3d-engine/null3d/blob/main/.claude-plugin/marketplace.json)), and Claude Code downloads only the skills, not the engine's source. They appear as `null3d:null3d-develop` and `null3d:null3d-port-threejs`. After a new release, `claude plugin marketplace update null3d` fetches its skills.

## claude.ai and the Claude desktop app

Download each skill as a zip and upload it where the app lets you add skills:

- [null3d-develop](https://null3d.dev/skills/null3d-develop)
- [null3d-port-threejs](https://null3d.dev/skills/null3d-port-threejs)

## Other agent tools

The [`skills` command](https://github.com/vercel-labs/skills) installs a skill into many agent tools, including Claude Code, Cursor and OpenCode:

```sh
bunx skills add https://null3d.dev/skills/null3d-develop
bunx skills add https://null3d.dev/skills/null3d-port-threejs
```

The command asks which agents to install into, and `-a` names them. These links give the latest release. For an older engine, add its release tag as a last path segment, such as `/skills/null3d-develop/<tag>`.

To install by hand, unzip a skill into your agent's skills folder and keep the folder's name.

## Prompts to paste

Claude Code, Codex, Cursor or any other agent that runs commands builds a scene or a port from these prompts. Change the bold part to your own scene or project, and send the block to the agent. The agent needs Bun 1.4.3 or newer.

### New scene

> Make a null3D scene: **a product viewer with a phone turning on a stone pedestal**.
> Create the project with `bunx @null3d/cli create my-scene`, then run `bun install` in it (needs Bun 1.4.3 or newer). Install the `null3d-develop` skill with `bunx skills add https://null3d.dev/skills/null3d-develop` if it is not installed, and read it. The engine docs are in `node_modules/@null3d/engine/docs/`; start with `getting-started/first-scene` and `concepts/architecture`.
> Write the scene in `src/sketch.ts` with `defineSketch`, and keep HTML and page code in `src/page.ts`. Use only calls that the docs and the engine's type declarations show, and check the `@null3d/*` add-on packages before you write a generator, control or effect yourself. Make no objects, arrays or strings inside `onUpdate`.
> Draw a frame with `bunx @null3d/cli shot --out frame.png`, open the image, and fix what you see. When an engine call or the page fails, read the error code, the fix it prints, and the page `docs/errors/<code>.md` in the engine's docs. Run `bunx @null3d/cli test` before you report the work as done. Show me the final images and the sketch.

### Port from three.js

> Port the three.js project at **/path/to/project** to null3D in a new folder `my-port`.
> Create the project with `bunx @null3d/cli create my-port`, then run `bun install` in it (needs Bun 1.4.3 or newer). Install the `null3d-port-threejs` skill with `bunx skills add https://null3d.dev/skills/null3d-port-threejs` if it is not installed, and read it.
> Run the skill's scanner on the original project first. Tell me what needs a hand rewrite, what is unsupported, and the workaround you propose for each, before you write code. Capture baseline frames of the original app, then keep the same look and compare each frame with `bunx @null3d/cli shot`. Use only calls that the installed engine's docs and type declarations show. When an engine call or the page fails, read the error code, the fix it prints, and the page `docs/errors/<code>.md`. Run `bunx @null3d/cli test` before you report the work as done. Show me the final frames beside the originals.

### Another engine

Babylon.js, Unity, Godot and plain WebGL projects have no scanner or mapping. The port is a rewrite by intent. Send the new-scene prompt with the porting instruction: install `null3d-develop` with `bunx skills add https://null3d.dev/skills/null3d-develop` and read it, map each part of the original to a null3D concept from the docs, capture baseline frames of the original before the agent starts, and compare each frame with `bunx @null3d/cli shot`.

## Start a project for an agent

`bunx @null3d/cli create` writes a project that an agent can work in. The template holds `AGENTS.md`, the rules for the agent, and an agent hook that checks those rules before each command and each edit. [Project structure](../getting-started/project-structure.md#the-agent-files) lists the files and explains the hook.

```sh
bunx @null3d/cli create my-game
```

## Docs by ID

Every docs page has an ID, such as `concepts/architecture`: its path under `docs/` without `.md`. The skills name pages by ID.

## The test loop

An agent checks its work with the `null3d` command, which prints short lines of text and saves images ([The `null3d` command](../cli/null3d.md)):

1. Change the code.
2. Run `bunx @null3d/cli test` ([test.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/test.js)). It type checks the project, runs its lint script, and compares each image test that `null3d.json` lists with its reference image.
3. Read the lines that it prints: pass or fail for each check, the reason, and the image files.
4. When an image test fails, open the image and its diff. Fix the code, or keep the new image with `bunx @null3d/cli test --update-references` when the change was on purpose.

`bunx @null3d/cli shot` draws one frame of a page, to look at a change that has no test yet. The command's browser draws the WebGPU path where the device offers it. Playwright's default headless Chromium draws WebGL2 without `--enable-unsafe-webgpu` ([Testing your sketch](testing.md#the-browser-and-the-gpu-path)).

## The MCP server

`bunx @null3d/cli mcp` starts a Model Context Protocol server for the project in the current folder ([mcp.js](https://github.com/null3d-engine/null3d/blob/main/packages/cli/src/mcp.js)). It runs over stdio, and an agent uses it to look inside the running scene and change it live. The server needs a development build, because a production build leaves the inspection channel out.

By default it starts the project's own Vite dev server and a headless Chrome; with `--connect <endpoint>` it drives a Chrome that you already run. [The `mcp` command](../cli/null3d.md#mcp) lists every option and tool.

Register the server in Claude Code with:

```sh
claude mcp add null3d -- bunx @null3d/cli mcp
```

Live changes are for exploring: the agent writes the final values into the sketch and its tests, and checks them with `bunx @null3d/cli test`.

The page also shows a panel of its own with `?inspect`, which lists the scene, selects an object and edits it. [The in-page inspector](debugging.md#the-in-page-inspector) describes it.

## Related pages

- [The `null3d` command](../cli/null3d.md): the checks that an agent runs.
- [The `mcp` command](../cli/null3d.md#mcp): the live scene over the Model Context Protocol.
- [The in-page inspector](debugging.md#the-in-page-inspector): the panel behind `?inspect`.
- [Testing your sketch](testing.md#the-browser-and-the-gpu-path): hold mode and the GPU paths.
