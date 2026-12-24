# null3D

The command-line tool for [null3D](https://github.com/null3d-engine/null3d), a high-performance 3D engine for AAA-quality graphics in the browser.

You do not need this tool to use the engine. Install `@null3d/engine` from npm, add `@null3d/vite-plugin` to your Vite config, and run Vite. This tool adds jobs that a bundler does not do, such as headless tests, screenshots and benchmarks.

The tool has thirteen commands:

- `create` writes a new project from a template. The project holds an `AGENTS.md` for AI agents and one hook that Claude Code and Codex both run. Its templates are `empty`, a turning cube, `product`, a product viewer, and `game`, a small game.
- `add android` writes the project's `android/` folder once: an Android app that runs the same sketch as the web build. After that the folder is yours. `build android` writes a debug APK or a release AAB. `run android` installs the app on a device or emulator, shows its log, and reloads the sketch when a file changes without another install.
- `shot` draws one frame of your project's page in a headless browser and saves it as a PNG file.
- `test` type checks your project and runs its lint script. Then it compares the image tests that `null3d.json` lists with their reference images.
- `bench frames` measures the engine on a production build of your page: CPU time per frame by thread, GPU time and frame rates, over fresh runs. `bench start` times cold starts of the same build under phone and desktop profiles, from the engine's readiness marks, with every request's bytes, protocol and compression. A budget file can limit its figures.
- `check-addon` runs the engine's gates on an add-on package: its public imports, the plugin interface it declares, its shaders on both GPU paths, the size of the files it loads after the start, and, with a page, its start from another origin under the strict policy, its cost per quality preset, and the bytes per frame that its own code allocates.
- `lighting-report` reads your project's lighting report in a headless browser after the scene settles. It fails the run for a visible mesh that draws black, a light map without its texture coordinates, or a shadow light too close to a large surface.
- `assets` prepares models and textures. `optimize` quantizes glTF meshes and encodes KTX2 textures. `convert` turns FBX, OBJ, STL and PLY files into glTF. The `pack-orm` and `normal-from-bump` commands make material maps, and `env` makes environment maps from HDR images. The `impostor` command bakes the atlases of `@null3d/impostors` cards from a model.
- `mcp` runs a Model Context Protocol server for your running scene. A coding agent lists and changes its objects, captures a frame, and reads its frame figures, errors and render graph.
- `upgrade` moves every null3D package in your `package.json` to one version, so that an add-on and the engine never mix two versions.
- `shaders record` writes the list of the shader permutation words that your pages draw with. The Vite plugin's `shaders.list` option names it, and a production build then copies only those words' shader builds, not the engine's whole set. Each run adds to the list. The `--manual` option opens a page for you to play through by hand. Your own browser tests can add the words that they reach with `@null3d/cli/shaders`.

```sh
bunx @null3d/cli create my-game
bunx @null3d/cli add android
bunx @null3d/cli build android
bunx @null3d/cli run android
bunx @null3d/cli shot --out shot.png --time 1.5 --gpu webgl2
bunx @null3d/cli test --gpu webgpu,webgl2
bunx @null3d/cli bench frames --gpu webgpu,webgl2
bunx @null3d/cli bench start --profile phone-20,desktop
bunx @null3d/cli check-addon packages/my-addon
bunx @null3d/cli lighting-report --check error
bunx @null3d/cli mcp
bunx @null3d/cli upgrade
bunx @null3d/cli shaders record --page / --live /
```

Run `create` where the project should go. Run the other commands in your project's folder. `add android`, `build android` and `run android` work on the project's `android/` folder and need the Android SDK and JDK 17.

`shot`, `test` and `lighting-report` start your project's own Vite dev server, and `bench frames` and `bench start` build your project with its own Vite config. The `check-addon` command builds the add-on in the folder that you name, or in the current folder. The `mcp` command starts your project's Vite dev server too, unless you give it a server or a Chrome that already runs. `shot`, `bench frames` and `bench start` save a JSON file with their figures and the page's errors, and `test` and `check-addon` print one line for each result. `upgrade` writes `package.json` alone, and you run `bun install` after it. The `shaders record` command starts your project's Vite dev server, unless `--base` names a server. It writes `shader-permutations.txt`. `bunx @null3d/cli <command> --help` lists a command's options.

## License

Licensed under either of the Apache License 2.0 or the MIT license, at your option.
