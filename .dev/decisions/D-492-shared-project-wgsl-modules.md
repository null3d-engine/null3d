# D-492: A project shares WGSL between its shaders through modules that the Vite plugin lists

Status: decided and built. The owner approved the option and its rules. Task: none.

Summary: The Vite plugin's `shaders.modules` option lists `.wgsl` files that a project's own shaders import, as they import from the engine's library. Each file starts with `#define_import_path` and a path of the project's choice, and `null3d::` stays reserved for the engine. A compile gets only the modules that its WGSL reaches, so an edit of another module leaves its cached result in place. The engine's own shaders do the same work as before, and only the variable names in the two hosts of joined effects changed.

## Question

Each WGSL of a project compiled alone, and `#import` reached only the engine's library. Two materials that needed one function each held a copy, and a test had to hold the copies equal. How does a project share WGSL functions between its custom materials, effects, tone curves, sky layers and whole shaders?

## Rule

- A shader imports from a project module as it imports from the engine's library. A project module may import engine modules and other project modules.
- An error names the module's own file, line and column.
- A module declares no uniforms, storage buffers, textures or samplers. The compiler refuses each one at its line in the module's file.
- A module declares no private variables. The compiler refuses each one at its line in the module's file.
- The build adds WGSL after the WGSL of a custom material, an effect and a tone curve, and into its texture calls. Its `#import` lines cannot bind the name of a function, a type or a global that the added WGSL declares or uses. The shader cannot declare a name that the added WGSL declares either.
- A parameter or a local variable of the added WGSL does not count. The text that the added WGSL copies from the shader's own lines does not count either. The letters of a number count, such as the `u` of `0u`, and the error then names the number.
- The error names the shader's line. For an item of a project module, a second error names the module's line. This holds for each kind of material, for an effect's own pass and its pieces, and for a curve's piece. A sky layer, a full shader and a plain shader get no WGSL after their own.
- A custom effect may declare private variables of its own. A private variable may start from an imported constant or have an imported struct as its type.
- In a joined shader, each copy of the effect starts from their first values, as in a pass of its own. The run that the chain calls for each copy first calls a function without parameters that sets them. So an effect's constant or private variable keeps its meaning when it has the name of a run's parameter, such as `slot` or `input`.
- Custom effects that share a module, call the engine's functions of one name, or set different `#define` values join into one shader on both GPU paths. This also holds when a shared function takes, returns or holds a struct, or has a loop. It holds when a shared function builds an array from values that are not constants. It holds too where the names of two functions' variables met before, such as `blur`'s `h_size` beside `blur_h`'s `size`.
- A custom tone curve can share a function with the effects that fold with it into the final pass. The function can come from a project module or from the engine's library. The final pass then holds one copy of it on both GPU paths.
- The tests join the pieces into the engine's built hosts with the engine's own joiner, which Bun runs. They validate the joined WGSL with naga. No GLSL compiler runs in the tests, so for WebGL2 they check that each function is defined once and before its calls. They also check that each call has the function's number of parameters.
- For the curve, the tests fold two pairs into the final pass. In one, an effect and a curve share a function of a project module. In the other, they share the engine's `fbm2`, which the final pass does not hold. On WebGPU naga validates each joined shader, and on WebGL2 the check above runs on each.
- On the dev server, an edit to a module updates every shader that reaches it, directly or through another module. It counts as an edit of each of those shaders. A shader that does not compile stops only its own update and shows only its own error.
- The shader cache never serves a result of an older module. An edit of a module that a shader does not reach keeps that shader's cached result.
- The engine's built shaders do the same work as before. Only the two hosts of joined effects change, in the names of their variables. A project that lists no modules sends the same compile requests as before.

## Data

| Measure | Before | With this change |
| --- | --- | --- |
| Files of the engine's shader set | 7,904 | 7,904 |
| Files whose bytes differ | not applicable | 0 |
| Files whose bytes differ after the names of joined items follow their final text | not applicable | 0 |
| Files whose bytes differ after the GLSL of pieces counts its made names in each function | not applicable | 0 |
| Files whose bytes differ after a curve writes only the items that the effects do not hold | not applicable | 0 |
| Files whose bytes differ after each variable's name ends with letters that its function's name sets | not applicable | 2 |
| Files whose bytes differ after each copy of an effect sets its private variables first | not applicable | 0 |
| Files whose bytes differ after the private variables are set in a function of their own and each WebGL2 function numbers its helper arrays | not applicable | 0 |
| Files whose bytes differ after the copied preprocessor lines skip comments and a joined effect's clash shows at its line | not applicable | 0 |
| Files whose bytes differ after the preprocessor lines count after any white space and an effect cannot take a host item's name | not applicable | 0 |
| Files whose bytes differ after an effect's imports cannot bind a name of its added WGSL | not applicable | 0 |
| Files whose bytes differ after the imports of every kind of shader cannot bind a name of its added WGSL | not applicable | 0 |
| Files whose bytes differ after an import may take the name of a parameter or a copied value of the added WGSL | not applicable | 0 |
| Files whose bytes differ after the check reads parameters after texture calls and names the number of a refused letter | not applicable | 0 |

How the data was produced: `bun tools/shaders.ts` wrote the set at the branch's base and on the branch. The compiler program differs between the two, so the second run compiled all 106 entries again and reused none. A SHA-256 of each file in `packages/engine/src/generated` was compared by name.

The next three rows compare the set before and after each later change, in the same way. No file of the set holds a joined piece, so no such change can reach it. The third of them is in the engine's joiner, which runs only in the browser. The build said that the set was up to date.

The row of the variables' names compares the set at ebea15483 with the set after the change of variable names. That build compiled all 106 entries again. The two files that differ hold the hosts of joined effects for both GPU paths: `shaders-effect-groups-wgsl.js` and `shaders-effect-groups-glsl.js`. They are builds for joined effects, so their variables take the new names.

Each file holds the same tokens in the same order as before. Each token that differs is a variable's name, which now ends with the letters, so the shaders do the same work. The WGSL file grew from 30,920 to 30,993 bytes, and the GLSL file from 34,052 to 34,220 bytes. The other 7,902 files are byte-identical.

The next row compares the set at 11da30d44 with the set after the change of the effects' run functions. That build compiled all 106 entries again and reused none. No file of the set holds an effect's piece, so all 7,904 files are byte-identical.

The row of the function that sets the private variables compares the set at f3ba98386 with the set after the two changes that it names. That build also compiled all 106 entries again, and all 7,904 files are byte-identical. No file of the set holds an effect's piece. Each of the 2,164 files with a helper array names only `_n3d_array1`, so no count of a function changes.

The next row compares the set at 70d1a6412 with the set after the two changes that it names. That build compiled all 106 entries again and reused none, and all 7,904 files are byte-identical. No file of the set holds an effect's piece.

The next row compares the set at a24ec8aa4 with the set after the two changes that it names, in the same way. That build compiled all 106 entries again and reused none, and all 7,904 files are byte-identical. No file of the set holds an effect's piece.

The next row compares the set at baabae14f with the set after the change that it names, in the same way. That build compiled all 106 entries again and reused none, and all 7,904 files are byte-identical. No file of the set holds an effect's piece.

The next row compares the set at 12850dc1e with the set after the change that it names, in the same way. That build compiled all 106 entries again and reused none, and all 7,904 files are byte-identical. The check only refuses WGSL. It changes no WGSL that the build writes.

The next row compares the set at f7d57d267 with the set after the change that it names, in the same way. That build compiled all 106 entries again and reused none, and all 7,904 files are byte-identical. The change refuses less WGSL, and the glue that the build writes is the same text.

The last row compares the set at aa02a1002 with the set after the change that it names, in the same way. That build compiled all 106 entries again and reused none, and all 7,904 files are byte-identical. The change refuses less WGSL and words one error in another way. It changes no WGSL that the build writes.

## Look

The options draw the same pixels: a function gives the same result from a module as from a copy.

A small project drew three materials that share a module, which imports a second module, on both GPU paths in Chrome on a Mac's GPU. Both paths drew the shared function the same way. An edit of the second module on the dev server changed all three materials in place, and no page reloaded.

The effects of two join tests were joined once with the engine's joiner, in the group host and in the final pass. One test shares functions with struct values and loops, and the other calls `fbm2` after `worley2`. Chrome for Testing 156 on an Apple M5 Max (ANGLE on Metal) compiled and linked all four WebGL2 shaders.

The two curve tests' effects and curves were also folded into the final pass with the engine's joiner. The same browser compiled and linked both WebGL2 shaders, and each held one copy of its shared function.

## Decision

The project lists its modules in the plugin's options, with paths relative to Vite's root. The compiler checks the whole list once: each file has an import path, no path is reserved or repeated, and no import closes a circle. It then adds the project's modules to the composer that holds the engine's library, so both resolve by one mechanism.

The plugin gives each compile the modules that its WGSL reaches. WGSL reaches a module when it holds each part of the module's import path as a word. The scan follows the modules' own text in the same way. It can name a module that the WGSL does not use, which costs one extra compile after an edit and never a stale result.

A compile that reaches no module carries no list. Its request and its cache key are then those of a project without modules.

A custom effect or tone curve joins other effects as text at run time. The join writes an item once when its text is equal, so one name must never have two texts.

The text of a module's item does not follow from the module's text alone. The shader composer gives each imported module the `#define` values of the WGSL that imports it. An engine module's item also changes with the names of the engine's functions that it calls. In these joined builds, the name of each module item says everything that decides its text:

- An item of a project module takes a prefix from a hash. The hash covers the module's text and the prefixes of the modules that it imports. It also covers the value of each `#define` name that the module and its imports test.
- An item of an engine module can keep the name that the host shader gives it. It does so when each `#define` name that its module tests has the host's value. Its text is then the host's own, and the joined shader holds one copy.
- Another item of an engine module keeps its plain name only when no other engine module and no item of the shader declares that name. Else its name takes its module's path.
- An item of an engine module whose tested `#define` values differ from the host's also takes a prefix. A hash of the module's name and those values gives it.

Before this rule, the join failed in two cases. One effect set a `#define` that its module tests, and another effect did not, so one name had two texts. Two effects called the engine's `linear_to_srgb`, one of the color module and one of a second module that the engine had then. The engine's own builds join no pieces, so their output stays byte-identical.

On WebGL2, the join also failed when a shared function took, returned or held a struct, or had a loop. The engine's `fbm2` after `worley2`, which both loop, failed in the same way. The WebGL2 build splits each struct value into values without names, and naga's GLSL writer names them. It also names the flag of each loop with a continuing block, and the flag of a `continue` inside a switch.

The writer counts these names across the whole shader, so a function's text changed with the functions before it. Each GLSL function now numbers these names from its own start. A name of the shader's other items keeps its place, and no made name takes it. The build does this for every WebGL2 shader, so the text of the engine's own builds changes too, and what they compute does not.

A unit test reads naga's namer and GLSL writer for each name that they give as fixed text. Each such name must be one that the renumbering knows, or a name outside functions. So a naga update that adds a counted name fails the test.

The crate's own WebGL2 rewrite (`glsl.rs`) also makes names. Arm's Mali compiler refuses an array constructor of values that are not constants. So the rewrite moves each array constructor inside a function into a helper array. It numbered these arrays across the whole shader.

So a module function that builds such an array read two ways in two pieces, and the join defined it twice on WebGL2. Each function now numbers its helper arrays from its own start. A join test covers a module function that builds one, in a group and in a fold with a curve. The test of naga's names does not read this rewrite.

In joined builds, each argument, local variable and named expression also takes a name tied to its function. The writers of naga make names unique across the module, in order, so without the tie a name would follow the functions before it. The tie put the function's name first, so two names of one module could meet. `blur`'s `h_size` and `blur_h`'s `size` both read `blur_h_size`.

A parameter `x` of a function `f` met a function `f_x`. A parameter `x` of `g` met a constant `g_x`. In a build that held both, naga renamed the second of each pair, so a function that two effects shared read two ways. The join then defined it twice, and a test of each pair failed in that way on WebGPU.

A variable's name is now its own name, `_`, and eight letters from `a` to `p`. A hash of its function's name sets the letters. Letters end the name, not digits: naga adds an underscore after a final digit. The WebGL2 renumbering also reads a final `_` and digits as a number.

The build fails where such a name still meets another name of the module, as naga's namer compares names. Its message names the variable and its function, so a clash shows at build time, not as effects that draw a pass each. Two variables of one function may still share a name, as a variable of an inner block may. The writers then number the second from that function's names alone.

The engine's two hosts of joined effects are such builds, so their two files of the set change (see Data). No other file of the set holds a build of a joined shader.

The crate's join tests run the engine's own joiner (`effect-joiner.ts`) through Bun, on the engine's built hosts and the pieces that the crate builds. Before, the tests held a copy of the joiner's rules in Rust, and the two copies could differ without a test that failed. With the joiner of the commit before the curve's fold fix, the two curve tests fail.

CI's Rust test parts that run the workspace's tests install Bun to run the joiner, and their pass key covers its file. The tests read the joiner when they run, and no crate compiles it in. So the cache key of the built test binaries leaves it out. A change to the joiner alone then runs the tests again without a build.

The part that saves the binaries then restores the tree under its own key, so it does not save it again. A workflow test fails when a Rust file other than the join tests names the joiner, or when the join tests include its text.

Another workflow test checks each save of a cache under a key that a restore of its job may find. The save must skip when the restore found the key.

The test reads the steps of each job of `ci.yml` and of each shared action in `.github/actions` that runs steps of its own. A key can be the restore's key text or its `cache-primary-key` output. It can also be an expression with or without spaces, a `format()` call, or a variable of the step, the job or the workflow. An expression that gives no text on one branch of its `||` may leave its part out.

The rule counts only where each branch of the save's condition needs it: an `||` after the rule makes the save unguarded.

A curve's fold failed on both GPU paths when the curve and an effect called the same function. It came from a project module, or from an engine module that the final pass does not hold. The joiner wrote the effects' items before the chain and the curve's items before the hook, and it removed repeats only inside each group. So the final pass defined the function twice, both GPU paths refused it, and the engine drew the effects in a pass each.

The final pass defines the chain before the hook. So the joiner writes each shared item before the chain only, and writes before the hook only the curve's items that no effect holds. On WebGL2, where GLSL needs a function's definition before its calls, the curve's items can then call the shared item.

A module declares no uniforms, storage buffers, textures or samplers. The engine lays out the bindings of each kind of shader from the shader's own WGSL. A custom material's own rule refuses a texture with a binding of its own. The same line in a module compiled into a binding that the engine's layout does not have.

A uniform without a binding in a module failed in the shader composer, with a message that named no line. The compiler now refuses each resource at its line in the module. Its message says to declare the resource in the shader that reads it.

A module declares no private variables either (`var<private>`). Effects that share a module join into one shader, with the tone curve in a fold, and the join writes each module item once. A private variable of the module would then be one variable for all of them. Each would start from the value that the one before it left, while drawn apart each starts from the initial value.

So the joined picture would differ from the picture drawn apart. The compiler refuses such a variable at its line. Its message says to declare the variable in the shader that uses it, and to give the module's function a pointer to it. The crate's module test checks the refusal and its place.

The refusal is the simplest of three correct ways. The other two were rejected:

- A copy of the variable for each effect. Each function that reads it, and each function that calls one of those, would need a copy too, with names of its own.
- No join for a group or fold whose members share such a variable. The engine would have to tell such a variable from the private global that holds each effect's uniforms. Such effects would then draw a pass each without any message.

A module can still declare `var<workgroup>` variables, which take no binding. Only compute shaders use them, and those join nothing.

An effect's own WGSL may declare private variables, as it could before modules. Two copies of one effect in a group or a fold have one prefix and equal items. Two effects with equal WGSL from two files do too.

The join writes their items once, so it also writes the effect's private variables once. Each copy then started from the values that the copy before it left.

A WGSL cannot be both an effect and a tone curve: the compiler refuses one that declares both functions. A module declares no private variables. So a curve shares no private variable with an effect, and only copies of one effect can share one.

So the run function of each effect's piece, which the chain calls for each copy, first calls a function of the piece. That function sets each private variable of the effect. It sets the variable to its first value, or to its type's zero value when it has none. An effect without private variables gets no such function.

The run takes the input and the slot as `input` and `slot`. The build gives the run's parameters and the effect's names one prefix. So inside the run, a parameter hides an effect's constant or private variable of the same name.

Lines in the run itself would then set the slot number in place of a constant `slot`, with no error. They would fail to compile for a private variable `input`. The function that sets the variables takes no parameters, so each name in it is the effect's own.

The piece's build adds the uniforms' loader, the function that sets the variables and the run after the effect's WGSL. An effect that declares one of their names gets an error at its own line. Before, the build failed on a name declared twice, at a line past the end of the file.

The loader also calls the host's function that reads the uniform block at a slot, and the run takes the host's input type. The build gives the prefix to each name that the effect declares, in the loader too. So a function of the effect with the reader's name took the reader's place in each joined copy, with no error. A pass of its own read the real block.

An effect that declares a name of a host's item that the added WGSL uses now gets the same error at its own line. A unit test checks that the added WGSL uses no other item of the two hosts.

The preprocessor puts an imported item in place of each later use of its name, in the added WGSL too. So an `#import` line that bound the reader's name to a module's function took the reader's place in each joined copy, with no error. An import of the run's name or the loader's name failed with a message that named no line.

The build now refuses each name that an `#import` line binds where the added WGSL declares or reads it at module scope. The added WGSL includes the hook's call of the piece, for an effect and a tone curve. The error names the import line. When the item comes from a project module under that name, a second error names the module's line.

The scan reads the import lines as the preprocessor does, and it gets the bound names from the preprocessor's own reader. The check runs before the effect's own build, so an import that its own code also uses gets the same error.

A module test imports such names from a project module and from an engine module: by name, over lines with a comment, and with `as`. Without the check, the first effect builds, and its joined loader calls the module's function.

That check read only the WGSL of the pieces. An effect's own pass also gets WGSL after its lines: the loader of its uniforms calls the template's reader of the uniform block, `effect_value`. The bindings of its textures and the loader of their layers follow. The build also puts each texture call's layer into the effect's own lines.

So an effect that imported a module's `effect_value` read each uniform and each layer from the module, on both GPU paths, with no error. An effect with textures has no pieces, so no check read it.

A custom material gets the same added WGSL, with `custom_value` as the reader of its row of custom values. The standard material imports that reader by name, so a material's import of a module's `custom_value` failed as an ambiguous import, with no line. Imports of the layers' array and of the loader, and a declaration of the loader, failed with a redefinition and no line.

One check now reads each kind. It takes the WGSL that the build adds, with the template items that this WGSL uses. A tone curve's own pass adds nothing.

A sky layer is built after its template's lines, a full shader after one directive line, and a plain shader alone. The preprocessor binds an imported name only for the lines after the import. So the WGSL that the build adds before their lines cannot take an imported item.

A second module test builds an effect with uniforms and one with a texture, each with an import of `effect_value`. It builds each of the five kinds of material with an import of `custom_value`. A material with a texture imports the layers' array, and other cases import and declare both loaders.

An import under another name builds, and no build holds the module's value. Without the check, the two effects build and read the module on both paths. The other ten cases fail with no line.

The first form of the check counted every name of the added WGSL but a field after `.`. That refused two kinds of import that change nothing.

The lines that set an effect's private variables copy the value that each variable starts from, or its type, from the effect's own line. The preprocessor reads the copy as it reads that line.

So the check refused an effect whose private variable started from an imported constant, such as `PI` of `null3d::math`. It also refused one whose private variable had an imported struct as its type, in each form of import. The build before modules had no such check, and built such effects.

The preprocessor leaves a field after `.`, an attribute after `@` and a part of a path after `::` as they are. It gives a parameter or a local variable the item's name together with each use of it, which stays the function's own. Yet the check refused imports named like a parameter of the added WGSL. Such names are `color` in a tone curve, `slot` in an effect and `id` in a material.

The check now reads the glue with an empty body in the function that sets the private variables. It counts only the names that the added WGSL declares or reads at module scope. Fields, attributes, parts of paths, struct members, and parameters and locals where they are in scope stay out.

The preprocessor also reads the letters of a number as a name, such as the `u` of `0u`, and puts an imported item there. The loaders write such numbers. Without a count of those letters, the check would pass an import of `u`, and the build would fail inside the engine's WGSL. The check counts them, so the error names the import line.

The error for such a name also names the number, such as `0u`. It says that an import reads the letters of a number as a name.

The build puts parts of calls into each texture call: a `select(` before the call, and the layer and a `)` after it. Each part opens or closes a parenthesis alone.

The check read these parts before the loaders, so it read the loaders' parameters inside a parenthesis and counted them as names at module scope. A material with a texture call then refused an import of `id`, a parameter of its loaders. The check now starts each function at module scope outside all parentheses.

A join test builds four effects. Their private variables start from `PI` or from a project module's constant, by name, with `as` and by the module's name. Two have the module's struct as their type, and pass a pointer to the variable to the module's function, as the guides advise.

Each copy in both hosts on both paths starts from the variable's first value. Without the change, all four effects are refused.

A module test builds a curve that imports `color`, an effect that imports `slot`, and materials that import `id` and the local `v0`. Each path calls the module's function. Imports of `effect_piece_curve`, `effect_value_at`, `custom_value` and `u` are still refused, and the error's two other ways to import the item build. Without the count of a number's letters, the import of `u` fails inside the standard material.

The module test also builds a material of each kind with texture calls that imports `id`. Each path calls the module's function where the build holds the hook. Without the new start of each function, all five are refused.

With texture calls, the imports of `custom_value` and `u` are still refused. The test checks that each error says why: an item that the build uses, or the letters of the number `0u`.

A second join test joins the effect and the curve. Without the change, the three tests fail.

The preprocessor lines that select a declaration also select its line in that function. They are read as the preprocessor reads them: with spaces after `#` too, and with the comments taken out. So a line inside a comment selects nothing, and a comment after a line stays out of its copy. The build's own scanner of WGSL finds the comments, and it nests block comments as WGSL does.

The preprocessor skips all Unicode white space before a line's `#`, such as a no-break space or a vertical tab. Text copied from a web page can start a line with a no-break space. The scanner skips only ASCII white space and keeps other white space as tokens. So a line counts when its tokens before `#` hold only white space, and the scan skips the same characters as the preprocessor.

The preprocessor reads each `#define` of the file before it reads the blocks, and it has no `#undef`. So a `#define` after a declaration selects the declaration and its line in the same way.

Each host calls the chain once for each pixel. So each copy starts where a pass of its own starts, and the copies still join.

Three other ways were rejected:

- A copy of each variable for each copy of the effect. Each function that reads the variable, and each function that calls one of those, would need a copy too. The joiner would have to rename them all at run time.
- No join for a group that holds two copies of such an effect. The build would have to mark such effects, and the engine's plan of groups would have to compare their pieces. The copies would then draw a pass each.
- A refusal, as for a module. Effects that keep a value across their own functions work today, and a refusal would break them.

A join test puts two copies of one effect into both hosts on both GPU paths. The effect has four private variables: one without a first value, one with an inferred type, an array, and one that a `#define` selects. Before them, `#ifdef` lines inside a block comment and a line comment open no block.

The test checks that the joined shader holds each variable once. It also checks that the run sets each variable to its first value before it calls the effect. naga validates each joined WGSL. Without the change, the test fails on each GPU path. With a scan that reads the lines inside comments, the run sets no variable, so the test fails too.

A second join test gives an effect's names the names of the run's parameters. One effect has a private variable that starts from a constant `slot`, and a private variable `input`. Another has a private variable `slot` beside its uniforms. A variable of the first is in a block that opens with a space after `#`, and a `#define` after the block selects it.

When the run sets the variables itself, the first effect does not compile. Without its variable `input`, the run sets the slot number in place of 3. With the old reading of the preprocessor lines, the variable that the block leaves out gets a line with no condition. The effect then does not compile.

A third join test starts the lines of a block with a no-break space, a vertical tab or an ideographic space. A `#define` selects the first of two first values. The join tests also check that the run sets each variable once.

Without the change, the function that sets the variables sets this one to both values, the second last. So each copy starts from the second value, and the test fails.

A page may need a new load of a module to take new WGSL. The plugin then gives the update to Vite, as it does for a file that reaches no module. Vite reloads the page, or a project's own `import.meta.hot.accept` handler takes the new module.

Only a file whose module failed to load gets its reload from the plugin, once its WGSL compiles. Vite passes no update through a module whose first load failed, because no page ran it. Without the plugin's reload, such a page would not reload.

The reload makes each open page load its modules again. So the plugin forgets the failure when the reload goes out, and a load that fails again notes it again. Until a page loads the file again, no page runs its WGSL.

An edit of a module that the file reaches then compiles the file and shows its error. The plugin sends the file neither to the pages nor to Vite. Vite's update would find no module that takes it, and would reload every page.

Before this rule, a file that no page loaded again after its fix made every later edit of its modules reload all pages. A hot test covers a file that broke at its first load, and a file that broke at a load after one that worked.

After an edit to a module, each file that reaches it compiles again. Each file that compiles goes to the pages, and each file that does not shows its own error. A file that fails as it failed before the edit adds nothing new to the overlay. The overlay keeps the error that it shows while its file still gives it.

A failed read of the module list is not kept, so the next compile reads the files again.

No module uses half precision (`f16`), the engine's included. A project module follows the same portable rules as the rest of the project's WGSL.

These users of the compiler needed a decision:

- The add-on check (`check-addon`) builds an add-on without options, and it stays so. An add-on's `.wgsl` files compile in the project that installs it, and that project does not list the add-on's modules. A check that passed with a list would hide that failure. An add-on that ships compiled shaders has no import left.
- The compiler cannot tell the add-on check from a project that lists no modules, because both give it the same request. So the message for an unknown import speaks to both readers. It names the `shaders.modules` option for a project, and says that the WGSL of an add-on can import only the engine's library. The engine's own library build gives a message that names the lib folder.
- The shader list recording runs the project's own dev server with its own configuration, so it has the modules already. The recorder's server, started in a project with an empty compile cache, compiled a material that imports a project module.
- The packed shaders (`pack.ts`) hold only compiled output, so they need nothing. A plugin test packs a script whose WGSL reaches a module, and the packed output holds the module's code for both GPU paths.
- TypeScript declarations are for shaders that a script imports. A script cannot import a module, so a module gets none.

No demo shows the option. The website builds the demos from this repository with `null3d()` and no module list ([Examples](../examples.md#on-the-website)). The package check's copy of `examples/` (`tests/fresh-project.ts`) builds them in the same way. A demo that imported a project module would fail in both builds until each of them listed the module.

The demos' shared WGSL also does not fit a module. The wet surface block samples the material's mirror texture and reads the camera. Its canonical copy is in the weather add-on, whose WGSL cannot import a project module. The copies of Creek's cloud light and of Night town's lot functions read the material's uniforms, which a module cannot declare.

The guide's example and the plugin's tests show the option in place of a demo. The owner accepted these reasons for no demo.

Options rejected:

- Find the modules by a search of the project's files. A file could then join a build by its first line alone, and two packages could claim one path. A list is plain to read and needs no scan of the disk.
- Resolve an import from a relative path in the WGSL. A tagged literal, a file and an engine import would then follow different rules.
- Give every compile every module. Any edit would miss the cache of every shader in the project.
- Join the module's text to the WGSL before the compile. Names would clash, and an error's line would belong to no file.
- Add a bump helper to the engine's library. It answers one case, and the project's other functions would still be copied.

## Consequences

- `crates/null3d-shaders/src/library.rs` reads the project's modules, and `ShaderSource`, `MaterialSource`, `EffectSource` and `SkyLayerSource` take them. `Compiler::check_modules` checks the list, and `crates/null3d-shaders-wasm` exports it.
- `crates/null3d-shaders/src/names.rs` names the items of joined pieces, and ties each variable's name to its function. The crate's `effect.rs` gives each piece build the names of its host's build. Its `pieces.rs` numbers the GLSL writer's own names in each function of a piece. It also gives each effect's run a function without parameters that sets the effect's private variables to their first values.
- `crates/null3d-shaders/src/library.rs` holds the check of the names that the build adds to a material's, an effect's or a curve's WGSL. `effect.rs` and `material.rs` run it before their builds.
- `crates/null3d-shaders/src/glsl.rs` numbers the WebGL2 build's helper arrays in each function.
- The crate's join tests (`tests/pieces.rs`) run the engine's joiner, so CI's Rust test parts that run them install Bun.
- `packages/engine/src/gpu/effect-joiner.ts` writes each item that a tone curve shares with the effects once, before the final pass's chain.
- `packages/vite-plugin/src/wgsl-modules.ts` reads the files and finds what each WGSL reaches. `shader-list.ts` holds the option, and `index.ts` updates the pages after an edit of a module.
- The [shader cache's key](D-175-vite-plugin-shader-cache.md) covers the modules that the WGSL reaches.
- An add-on's shaders still cannot import another add-on's WGSL ([D-224](D-224-addon-namespaces.md), [D-265](D-265-wind-field-first-stage.md)).
- The guides `guides/custom-shaders`, `guides/custom-passes`, `guides/add-ons`, `getting-started/install`, `porting/threejs-shaders` and `api/wind`, the library page, the plugin's README and both skills describe the modules.
