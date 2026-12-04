# D-439: A texture budget file of classes, path globs and waivers with reasons

Status: decided and built. `bunx @null3d/cli assets audit` reads the file and checks every image of a model or a folder against it. The scene load-budget report reads the same file.

Summary: A budget file is JSON. Its classes match models and loose files by path globs, and the first match sets their limits. Exceptions waive one limit for named images, each with a reason. On four states of a game's venue, light maps included, the command gave every finding of the game's audit, up to 355, and no other.

## Question

A game holds its models to texture limits by class: tables, the room, hero props, outdoor models and small props. It checked them with a script of its own, with the classes, sizes and waivers in code. What file format lets the asset tool run that audit for any project, and lets a later tool read the same classes?

## Rule

- The file holds what the game's script held in code. That is its classes by model path, each class's largest side and a larger side for some materials. It also holds the rules that every class shares, and the waivers with their reasons.
- Run on the game's models with a file written for them, the command gives the game's own figures for each class, finding for finding. Each difference has a stated cause.
- A person reads and writes the file by hand, and a game's tools read it with no parser of their own.
- A mistake in the file names its key and what the key takes, and the command stops.

## Data

The game's audit and the command each ran on four states of the venue. The comparison groups both sides' findings by class, with the game's own class function on the game's side.

| Asset state | Models | Images | Stored images | Base color maps measured | Findings, game and command | On one side only | Values compared, of which differ |
| --- | ---: | ---: | ---: | ---: | --- | ---: | --- |
| Current, from the game's working tree | 92 | 436 | 332 | 146 | 3 and 3, all waived black shares | 0 | 3, 0 |
| The game's curated folders of links to the current files | 92 | 436 | 332 | 146 | 3 and 3 | 0 | 3, 0 |
| An earlier asset commit, with images over their class sizes | 92 | 436 | 332 | 146 | 294 and 294 | 0 | 294, 0 |
| An older asset commit, with black base color maps and unread images | 92 | 440 | 335 | 146 | 339 and 339 | 0 | 335, 0 |
| The oldest asset commit, with PNG images inside 8 models | 92 | 440 | 335 | 146 | 355 and 355 | 0 | 351, 0 |

In every state the command also found the venue's two light maps, as loose files, and checked their four pages. Their sizes equal the game's: 4,096 and 2,048 texels for the room, 2,048 and 1,024 for the props. Each sits at the game's cap, and no page failed on either side. A run of the current state with the room's light limit at 2,048 and the props' direction limit at 512 failed those two pages alone.

The last state's figures by class, the same on both sides:

| Class | Models | Images | Stored images | Over the size | Over the black share | Black share waived | Images inside a model | Read by no material |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| table | 2 | 13 | 13 | 0 | 0 | 0 | 0 | 0 |
| prop | 69 | 276 | 174 | 265 | 3 | 0 | 3 | 1 |
| hero-prop | 5 | 16 | 13 | 9 | 1 | 0 | 4 | 3 |
| outdoor | 15 | 72 | 72 | 0 | 11 | 1 | 18 | 0 |
| room | 1 | 63 | 63 | 51 | 0 | 2 | 0 | 0 |

How the data was produced: each state is an export of the game's tools at one commit. Beside them are the shipped asset files of one asset commit. The game's audit ran read-only on each export. The command ran from this branch, with one budget file for each state, through the machine's job queue beside other builds.

The command's runs took 2 to 4 s and peaked at 1.8 to 2.4 GB. The game's took 1 to 2 s and peaked at 0.8 to 1.5 GB. Both decode the KTX2 base color maps on worker threads.

The values compared are each size failure's width, height and limit, and each black share at the game's two decimals. Each model's count of images inside it is compared too.

A second comparison takes every base color map, not only the ones that fail. It runs the game's own decode on each map file, and compares its black share with the command's at full precision. All 111 distinct maps of the first three states and all 103 map files of the oldest are equal.

No map in any state has a fully transparent texel. So a rule that counted transparent black would give the same shares on this venue, and a unit test covers a cut-out map.

The budget files differ where the game's code differed. In the current state, two more models are hero props. In the two oldest states, the room's stone and floor rule matched no material. Its pattern needed a word boundary, and an underscore joins the material names.

The differences, each with its cause:

- The game finds its two light maps through its scene registry, and caps each page by the map's label. The command finds every light map in the folder by its format marker, and classes it by its path. Both read the same four sizes.
- The game reports a model's images inside it as one finding with a count. The command reports each image, and the count matches for each of the 8 models.
- The game checks the type of image files alone. The command checks every image, so the 25 PNG images inside models also fail its type rule. The comparison counts those apart.
- The game reads the five core material slots. The command reads every slot that names a texture, extensions' slots too. The report counts the images that only extensions' slots read apart, and that count is 0 in every state.
- The game warns when a header gives no size. The command fails the size rule, since the limit cannot be checked. No image lacked a size.
- The game measures black in PNG and KTX2 base color maps. The command also decodes JPEG. No base color map was a JPEG.
- The game lists its models from its scene registry. The command takes every model in a folder. The game's curated folders of links hold exactly its 92 shipped models, and the command reads through the links. Its raw asset repository holds 442 models, with sources and build steps.

## Look

The options look the same: the command reads the models and changes no picture.

## Decision

The file is JSON, with three keys:

- `rules` sets the limits that every class takes, and the limits of a model that no class takes.
- `classes` is a list of classes in order. Each has a `name`, its `models` globs and its own limits over `rules`. A class's `materials` list sets `maxSize` or `maxBlackShare` for the materials whose names match its globs.
- `exceptions` waive one image limit for the models and images that their globs match, each with a `reason`.

The limits are `maxSize`, `maxImageBytes`, `imageTypes`, `embeddedImages`, `unreferencedImages` and `maxBlackShare`. `maxSize` takes a number, or numbers by map role with a `default`.

The data meets the rule. The game's classes, sizes, material rule and waivers each became a line of the file. With the file for each state, the command gave every one of the game's findings and no other.

The choices, each with its reason and the options it rejects:

- JSON, not YAML or a JavaScript module. The tool reads JSON with no other package, and a game's tools read it too. A module would run code to check textures. The command's report is JSON as well.
- The first class whose globs match takes the model. The game's class function works the same way, and a last class of `**` takes the rest. The most specific match was rejected: two globs have no clear order of specificity.
- Globs, not regular expressions. People write globs for paths already, and a glob in JSON needs no escaped backslashes. The game's own material pattern failed on a word boundary, which `*stone*` does not have.
- Paths start at the budget file's folder, or at a folder that the command names, with `/` between folders. One file then serves every computer, and a model given alone takes the class of a folder run. Paths from the input folder were rejected, since a script that audited one model at a time classed the room as a prop.
- Material names match in either letter case, as the game's pattern does. Path globs keep their case, since a web server's paths do.
- A material entry gives a role's limit only when it names that role, or gives a `default` or a single number. The class's limit holds for the other roles. An entry that raised a floor's base color would otherwise leave the floor's normal map with no limit.
- A shared image takes the largest limit among the slots and materials that read it. The game's room rule works the same way: a stone material's 2,048 texels hold even where a plain material shares the map.
- A waiver names its images and its reason, and the report prints the reason. The game kept a list of allowed black shares with reasons. A flag on a whole class was rejected, since it would waive images that nobody looked at.
- No waiver for `maxImageBytes`. A waiver on a class's total would remove its limit, so the class's limit is raised instead.
- The black share is measured on base color maps alone. Black in a normal or packed map is data. In a base color map, black between UV islands blends into the surface as dark seams at a distance.
- A fully transparent texel is not black for the audit, as in the game's rule, and the report states the rule. A cut-out map, such as a leaf card, holds such texels inside its UV islands by design.
- The pad command shares the measure, and still counts transparent black. It encodes a KTX2 or JPEG file again when the fill leaves fewer black texels between islands. Mip levels blend those texels' color into the visible edge, transparent or not. With the audit's rule, a cut-out map's black gutter would stay, so one rule for both commands was rejected.
- A light map that a Needle file lists for its nodes is a use of its image, with the role `lightMap`, as the engine reads it. A count of material slots alone calls it unread, and its advice to remove it would break the light.
- In a folder, the command also lists the loose files that no model names: images, and light maps in the engine's baked-light format. A light map's pages count as images for the size and byte limits, with the roles `lightMap` and `lightMapDirection`. The type rule passes over them, since they are raw texels. The rules of a model's images alone, held inside or unread, pass over every loose file.
- The report counts the stored images by the map role that reads them. It names apart the images that only extensions' slots read. A tool that reads glTF's five slots alone calls those unread, and the command calls them read.
- A base color map that the tool cannot decode fails the black share. A pass would hide a map that nobody measured.
- The type rule reads every image, not image files alone. A type rule that skipped images inside a model would pass a PNG wherever `embeddedImages` is allowed.

## Consequences

- `packages/cli/src/assets/budget-file.js` reads and checks the file, matches classes, and finds limits and waivers. It is a module of its own, so the scene load-budget report reads the same classes.
- `packages/cli/src/assets/audit.js` holds the command. Worker threads measure the black and gutter shares, one stored image at a time on each thread.
- The padding module's black share takes an option that leaves fully transparent texels out, which the audit uses.
- The tool reads AVIF images' type from their first bytes.
- The asset commands read an input folder's file list in one pass. The audit takes its models and its loose files from that list.
- [The `null3d` command](../../docs/cli/null3d.md#assets-audit) gives the format and every limit. [The asset pipeline](../../docs/guides/assets-pipeline.md#audit-the-images-of-your-models) says when to run it. The develop skill names it.
