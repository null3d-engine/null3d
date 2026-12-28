# Maintainer guides

These guides hold the detail behind [AGENTS.md](../AGENTS.md), so that file can stay short. They are for people and agents who work on the engine, not for developers who use it. Public docs never link here.

| Guide | Contents |
| --- | --- |
| [AAA rendering](aaa-rendering.md) | The rendering techniques behind the look of the best current games, which of them null3D has, the most valuable gaps, and how to use them on a scene |
| [AAA light](aaa-light.md) | The detail on light, shadow, reflections, fog, volumetric light, sky and weather |
| [AAA surfaces](aaa-surfaces.md) | The detail on materials, texture detail, decals, wet and worn surfaces, and characters |
| [AAA worlds](aaa-worlds.md) | The detail on geometry, terrain, plants, water, particles, cloth and small life |
| [AAA image](aaa-image.md) | The detail on exposure, color, lens effects, clean edges, camera work and art direction, with the screenshot checklist |
| [Benchmarks](benchmarks.md) | How to run the benchmarks and read their numbers, the benchmark job in CI and its expected-change trailer, the sweeps for open defaults, allocation sampling and profiling |
| [Benchmark results](benchmark-results.md) | Every benchmark scene's figures against three.js, one row per device, browser, GPU path, date and commit, and the archive of each run's records that feeds them |
| [Choosing tests](choosing-tests.md) | Which test to write for a fault, what a new rendering feature adds, where CI draws it, and the limits that every CI job keeps |
| [Code review](code-review.md) | The findings of the library code review that are still open, each with its reason and its fix |
| [Decision records](decisions/README.md) | Design choices settled by measurement: the question, the rule, the data and the outcome of each. `bun run decisions` prints the list of records from the records themselves |
| [Device sessions](devices.md) | The device runner and its plans, which device runs each check, and how to set up and run the Android phone, the iPad, a Mac's browser apps and BrowserStack's device cloud |
| [Writing docs](docs.md) | How a page under `docs/` is ordered, how much code it shows, what its technical details blocks hold, what it must cover, and how it links to demos and code |
| [Driver bug reports](driver-bugs.md) | Faults of GPU drivers and browsers that the engine works around, each with its device, its smallest known case and its workaround, ready to report upstream |
| [Examples](examples.md) | The demos in `examples/`: how one folder builds from a clone and on the website, which files a demo may load, and the owner's decisions on the examples and the comparisons with three.js |
| [Gaps](gaps.md) | What null3D lacks: features that are not built and limits of built features, which the docs state as facts without promises |
| [Browser tests of an app](../skills/null3d-develop/references/e2e-testing.md) | A skill reference, not a guide here: how a developer tests a whole null3D app or game in a browser, locally and in CI. Its companion, [Testing your scene](../skills/null3d-develop/references/scene-testing.md), gives the push and visual lanes, the GPU path and the CI setup. The repository's own browser tests follow [Image tests](image-tests.md) and AGENTS.md |
| [Image tests](image-tests.md) | The image test manifest, its references in each environment and on each device, the review step, and CI's shards |
| [Native port plan](native-port.md) | The plan for the port to iOS and Android: the ABI seam, the memory bridge, the native binding, the platform hosts, the build tooling, the milestones and the decisions to settle |
| [Implementation notes](implementation-notes.md) | Habits that keep the hot paths fast, and the browser faults that shaped the code |
| [Native H2 benchmarks](native-h2-bench.md) | The native-route benchmarks: the folder layout, the device apps and runner, the validity checks for a measured frame, the results that hold and the frame-rate answer |
| [Branches and parallel work](pull-requests.md) | How a branch lands on main through a pull request of its own, merging main into a branch and its generated files, commit messages and pushes, the GPU check, what CI runs and CI's jobs, several copies of the repository on one machine, and coordinating helper agents |
| [Releases](releases.md) | How a release is made, versions, and the one-time setup |
| [Sample content](sample-content.md) | The large models, textures and environments that tests and benchmarks load: where they live, how to fetch and use them, how to add one, and why they are not in this repository |
| [Screenshots](screenshots.md) | The docs pictures in `docs/images/shots.json`: how the capture tool draws them at about 1,600 pixels wide, how to review one, place one and redraw one, and the checks that keep pages and pictures in step |
| [Skill evaluations](skill-evaluations.md) | The run of the develop skill's cases with and without the skill, its trigger queries, the pass rates, the time and tokens, and the limits of the method |
| [Technique review](technique-review.md) | null3D's techniques against eight engines' source: where null3D's method falls short, the gaps, the porting verdicts, the `three-compat` add-on, the prototypes and their pass rules, the web search results with their sources, and the newer techniques that other engines and three.js offer |
| [Test memory](tests.md) | How the unit tests run in groups, each group in one process, what the run costs in memory, the rules that keep a test small, and the ceiling the unit script sets. Also the fuzz harness: the readers it covers and leaves out, the faults it found, and how a fault runs again |
| [Tested devices](tested-devices.md) | Every device and browser that null3D has run on, with the facts and the known issues, a folder of runs for each, and how to add a run |

A guide or a decision record follows AGENTS.md's writing rules, as a contributor file. It states what holds now, with the reasons, and keeps no log of what happened when ([hard rule 41](../AGENTS.md#hard-rules)).
