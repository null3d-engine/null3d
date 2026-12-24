# D-394: The README leads with AAA graphics and device reach

Status: decided and written. The README carries the wording. The docs home page and the package descriptions lead with speed.

Summary: The owner ruled that the README opens with two claims. null3D is a high-performance 3D engine for AAA-quality graphics. Its tests have run on a wide range of devices and browsers. The speed claim against three.js stands in the README's Performance section, as five of six benchmark scenes, because null3D loses S1-static. The docs home page titles the point "Performance", gives the S2 comparison with three.js, and names no scene that null3D loses.

## Question

What does the first screen of the README and of the docs say about null3D?

## Rule

The owner decides the engine's public description. Each claim must match the engine's features, the benchmark table and the record of tested devices.

## Data

| Claim | What supports it |
| --- | --- |
| AAA-quality graphics | The README's Features section, which links the page of each feature. |
| Faster than three.js | The README's performance table: null3D takes less time in S2, S4, S5, S1 and the desert, and more in S1-static (0.20 ms against 0.07 ms). |
| Wide device compatibility | The README's table of browsers and GPU paths, and the [tested devices](../tested-devices.md). Engine tests have run on 24 models of phone and tablet: iPhone 13 to iPhone 18 Pro, Pixel 6 to Pixel 11, Galaxy S24 and S25, Galaxy M32, Redmi Note 13, iPads and Galaxy Tab tablets. They have also run on Macs. Devices first sold more than 5 years ago are not part of the claim ([GPU tiers and backends](../../docs/concepts/backends.md#the-age-of-devices)). |

The count of 24 leaves out three models of the record. The engine did not start on the iPad Air 6. The Galaxy S23 and the iPhone 17 Pro Max ran page-load measurements only. The Windows machines of the record are rented and have no graphics chip, so the opening does not name Windows.

How the data was produced: the figures are those of the README's performance table, and the devices are the folders in `tested-devices/`. No new run was made.

## Look

The options look the same. The change is text only.

## Decision

The README opens with AAA-quality graphics, then the devices and browsers that the tests have run on. Its "Why null3D" section gives four points in this order: graphics, devices, performance and coding agents. The comparison with three.js stands in the Performance section and in the porting section.

The docs home page opens with the owner's sentence on what null3D is built for. It names high performance, and scenes that work in every major browser on every current device. Its first point is titled "Performance". It opens with what the engine is built for: fast frames, a quick start and low memory use. It says how the core works and that optional code loads on first use, then gives the S2 figures against three.js. It names no scene that null3D loses, and links the table of every scene. "Where it runs" moves up, to follow the performance section, and names the tested devices.

The public text states the owner's aim for device reach: to support 90% of the phones, tablets and computers first sold in the last five years. It is an aim, so no sentence says that the share was measured or reached. The [tested devices page](../../docs/concepts/tested-devices.md) lists the devices that pass, and the [record of tested devices](../tested-devices.md#the-public-list) gives its rule.

Options rejected:

- "Faster than three.js" with no limit. null3D loses S1-static, so the README says five of six scenes. The docs home page gives the S2 figures and links the table of every scene.
- The speed claim first in the README. The owner wants graphics and compatibility to stand first, and the comparison stays further down the page.
- "Tested on every device". Some runs in the record have failed pages, and many devices have no run. The text says that one sketch runs on current computers, tablets and phones, and names the devices that the test pages run on.
- The older opening, "for games and apps with many moving objects". It describes one kind of scene and leaves out the graphics and the device reach.

## Consequences

A change to the benchmark table also checks the count of scenes won in the README, the performance guide and the engine package's README. It also checks the S2 figures on the docs home page. A new kind of tested device may join the README's opening and its "Where it runs" section.
