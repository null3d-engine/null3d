# D-461: A baked light file grows by major version and required features

Status: decided. The reader and the guide carry the rule. Task: the one command that encodes baked light.

Summary: A baked light file's `version` is its major version. It changes only when a reader built
before the change would read the file wrongly. A file that needs a reader to understand a feature
lists the feature in `requires`, and a reader refuses an unknown name with an error that names it.
Every other addition travels under `generator` or `extras`, which readers ignore. A reader accepts
its kind's current major version and the one before it.

## Question

A bake tool and the engine share one file format. How does the format gain a member without
breaking the readers that predate it, and how does a reader refuse a file that needs a feature it
lacks?

## Rule

- `version` is the major version. It changes only when a reader built before the change would read
  an old file wrongly, or read a new file as if the change were absent.
- A file may carry `requires`, a list of feature names that a reader must understand. A reader that
  does not know a name refuses the file and names the feature, as glTF's `extensionsRequired`
  refuses an extension that a reader lacks. A file without the list, or with an empty one,
  requires no feature.
- Information that a reader may ignore does not belong in `requires`. It travels under `generator`,
  the name of the tool that wrote the file, or under `extras`, an object that the tool owns. Every
  reader accepts both, and the load keeps them in the map's metadata.
- A reader accepts the current major version of its kind and the previous one. A file that a tool
  writes today therefore keeps loading after the next breaking change.
- A reader refuses a version outside that window, and its message names the versions that it takes.

## The window today

| Kind | Current | Oldest read | Why |
| --- | --- | --- | --- |
| `probe-grid` | 1 | 1 | Version 1 is the first and only readable probe grid |
| `light-map` | 2 | 2 | Version 1 never shipped: it held base64 payloads in the JSON, and [D-412](D-412-split-baked-light-format.md) replaced it before a release |

The window is one wide for both kinds because the format has had one readable major of each. The
check is a window rather than an equality, so the next breaking change adds the present version to
the window and no old file stops loading.

## Data

The format's own records and code:

- [D-243](D-243-baked-light-format.md) gives the probe grid's members and the marker.
- [D-412](D-412-split-baked-light-format.md) gives the light map's split payloads and `scale`.
- `requireVersion` and `requireFeatures` in `packages/baked-light/payload.js` apply the rule.
  `packages/engine/baked-light/payload.js` is a one-line re-export shim. `KNOWN_FEATURES` names
  the features that this reader understands; it is empty today.
- `packages/engine/src/scene/baked-light.test.ts` checks a window with a previous major, an
  unknown required feature, an empty list and a list that is not names.

## Decision

- The reader checks `version` against its kind's window, and `requires` against `KNOWN_FEATURES`.
- A tool writes `generator` with its own name. It writes source hashes and any other note under
  `extras`.
- A change that adds a member which every older reader can ignore does not change the version.
  It may add no `requires` entry. A change that an older reader would misread changes the major
  version and, where a reader must opt in, adds a feature name to `requires`.
- The `bunx @null3d/cli assets lightmap encode` command writes `requires` only when it needs one. It writes
  `generator` and `extras` always.

Rejected:

- An exact version check. Every file made today would stop loading at the next breaking change,
  and the format would have to keep a reader for each old version anyway.
- A minor version. The format has no reader that reads a minor version differently, and a member
  that a reader can ignore needs no version at all.
- A feature list that a reader only warns about. A file that needs the feature read differently
  would load wrongly, and a warning would not stop it.
- Versioning each member. The file is one format with one set of rules, and the reader decides
  from the version how to read all of it.

## Consequences

- `docs/guides/baked-light-data.md` states the version rule, the window and `requires`.
- A reader's message for a version outside its window names the versions that it takes.
- A future breaking change edits one table entry and adds the new reader beside the old one.

## Addendum: the first required features

A probe grid with a live bounce ([D-507](D-507-live-bounce-light.md)) names two features in
`requires`: `live-bounce`, for coefficients under a white sky and four sky numbers per probe, and
`half-float`, for 16-bit payloads. An earlier reader refuses the file and names the feature. The
kind's version stays 1, and a plain grid's file does not change.
