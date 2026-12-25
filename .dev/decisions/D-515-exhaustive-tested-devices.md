# D-515: The public tested-device list is exhaustive and keeps the newest passing run

Status: decided by the owner; built in the docs generator, the record and the README part.

Summary: The public list has one row for every phone and tablet whose record has at least one passing run,
in a browser or in the native app. It shows the system, the browser, the GPU paths, the last passed date,
the null3D build and where the run happened. A later failure does not remove a row. The list has 30 browser
rows and 14 native app rows; computers and CI machines stay out. Pixel 7 Chrome joined when its Creek
cost runs passed with no failure.

## Question

The public list showed a device only when its newest whole check passed and no later run took it back. The
owner asked for an exhaustive list of the devices and browsers on which the engine works and has been
tested, including the native app, with the date, the version and where it ran. Which runs count, which
columns show, and how do older tested devices fit the five-year support promise?

## Rule

- A row exists when the record has at least one passing run for that phone or tablet and browser or app.
  A later failing, refused or unfinished run does not remove it.
- A Check run passes when it passed more than zero pages, every failure is absent or in `KNOWN_FAILURES`,
  and its extent is `complete`, `short`, `part`, or a whole check made from `stopped early` and `the rest`
  on one commit with same-commit `again` runs clearing failed pages. An `again` rerun alone does not count.
  A known failure is the test page that starts and stops engines in frames that it removes; a game does
  not meet it.
- An old run without a Check line passes by a clause of its Result: an explicit pass with a positive count
  or pass verdict, and no failure or rerun word. A subset sentence in a run that failed, such as one path's
  images passing, does not count. After a clause that states a failure, only a new date-stamped run entry
  counts; a citation in the explanation to an earlier pass or another build does not. Refusal-check files
  do not count.
- `Last passed` is the date in the newest passing run file's name. `null3D` is the run's version and commit,
  or "not recorded" with the commit when the run does not state a version.
- The GPU paths cell lists paths named by passing runs, limited to the paths the folder README lists. When
  no passing run names a path, the cell takes the README fact and carries an asterisk.
- Computers, containers and CI machines are left out. The two tables are "In a browser" and "In the native
  app".
- Older tested devices stay in the list, with a section that names them. The five-year support promise is
  separate and covers only models first sold in the last five years. The README part lists every browser
  row and every native app row and carries the same note.
- The native app rows hold the small CI sketch check: `start` and `picture`. Game frames, demo pictures and
  device probes are not part of that row definition.

## Data

| Table | Rows | Phones | Tablets | Notes |
| --- | ---: | ---: | ---: | --- |
| In a browser | 29 | 21 | 8 | 8 cells take README paths with an asterisk |
| In the native app | 14 | 12 | 2 | 8 devices from the wide round, Galaxy S20 included |

How the data was produced: `readRecord` over `.dev/tested-devices/` with the passing-run rule above, and
`bun tools/tested-devices.ts --readme` for the README part. The wide-round app rows come from the phone
result files whose `start` and `picture` lines both pass; the Galaxy S20 row comes from its CI-sketch run
record with no stated version.

## Look

No look changes. The new tables name what ran and drop the memory, page-count and outcome cells, so a
reader sees only the devices that passed and the run that puts each one there.

## Decision

Use the exhaustive rule and the two tables. The alternatives rejected:

- Keep the newest-whole-check rule: it hides devices with older passes or newer failing runs, such as the
  Galaxy S23, Pixel 6, Tab S8, iPhone 17 Safari and the wide-round native phones.
- Require zero failures for every path: it hides the iPhone 15, Pixel 7, Pixel 8 and Redmi Note 13, whose
  working paths are known but which lack a clean run. They wait for a clean run instead: Pixel 7 Chrome
  now has clean runs and is listed on WebGPU.
- Admit a subset sentence inside a failed run: it would list a row for a run that failed, such as the
  Pixel 8's shader page or the Redmi's WebGPU pages.
- Leave older tested devices off: the owner asked for an exhaustive tested list, and the record has passing
  runs for the Galaxy M32 5G, Galaxy S20, iPad Pro 11-inch (2018), iPhone 13 and Pixel 6. They are listed
  without a support promise.
- Add computers and CI machines: the owner chose two phone and tablet tables.

## Consequences

- `tools/lib/device-page.ts` builds rows with `passingRuns`/`lastPass`, the clause-level old-result rule,
  the tested-path intersection, the README star and the normalised system, browser and where facts. The
  tests in `tools/lib/device-page.test.ts` cover the rules, the normalisation and the real record counts.
- `docs/concepts/tested-devices.md` is generated with two tables and the older-device section.
  `.dev/tested-device-tables.md` remains the record's facts and issue tables.
- The README part lists every browser row and native app row, and its support text splits the five-year
  promise from the older tested devices. `.dev/tested-devices.md`, `docs/pages.md`,
  `docs/concepts/backends.md`, `docs/guides/choose-devices.md` and `.dev/native-port.md` state the same
  rule.
- The record gains the eight wide-round native app folders, the newer runs for the Galaxy Tab A9+, OnePlus
  Nord CE 3 and Vivo T1 5G, the Galaxy S20 app folder, and the device-model entries for the Galaxy S24
  Ultra, Galaxy Tab S10 Plus, Oppo Reno8 and Galaxy S20. The duplicate iPad folder is merged into the iPad
  Pro 11-inch Safari folder, and the Galaxy M32 5G, Galaxy Tab S8 and Galaxy S23 README facts are corrected.
- [D-97](D-97-tested-devices-per-file.md) keeps its per-run record layout; its public-list consequence is
  replaced by this rule. [D-482](D-482-native-release-devices.md) keeps its release coverage and age rule;
  the tested list is not the release set or the support promise. [D-64](D-64-minimum-browsers.md) still
  explains the old-browser refusals.
