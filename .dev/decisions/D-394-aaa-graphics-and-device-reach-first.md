# D-394: The front pages lead with AAA graphics and device reach

Status: decided and written. The README, the docs home page, the engine package's README, and the descriptions of the repository and the engine package carry the wording. The command line tool's package, the skills' marketplace entry and the develop skill name the engine the same way.

Summary: The owner ruled that the front pages open with two claims. null3D is a high-performance 3D engine for AAA-quality graphics. It is built for maximum compatibility across devices and browsers. The speed claim against three.js stands in the README's Performance section, as five of six benchmark scenes, because null3D loses S1-static. The docs home page gives the S2 comparison with three.js in its third point, "Performance", and names no scene that null3D loses.

## Question

What do the first screens of the README, the docs and the engine package say about null3D?

## Rule

The owner decides the engine's public description. Each claim must match the engine's features, the benchmark table and the record of tested devices.

## Data

| Claim | What supports it |
| --- | --- |
| AAA-quality graphics | The README's Features section, which links the page of each feature. |
| Faster than three.js | The README's performance table: null3D takes less time in S2, S4, S5, S1 and the desert, and more in S1-static (0.20 ms against 0.07 ms). |
| Wide device compatibility | The README's table of browsers and GPU paths, and the [tested devices](../tested-devices.md). Engine tests have run on 24 models of phone and tablet: iPhone 13 to iPhone 18 Pro, Pixel 6 to Pixel 11, Galaxy S24 and S25, Galaxy M32, Redmi Note 13, iPads and Galaxy Tab tablets. They have also run on Macs. Four of the 24 were first sold more than 5 years ago. They count as tested, and the support claim leaves them out ([GPU tiers and backends](../../docs/concepts/backends.md#the-age-of-devices)). |

The count of 24 leaves out three models of the record. The engine did not start on the iPad Air 6. The Galaxy S23 and the iPhone 17 Pro Max ran page-load measurements only. The Windows machines of the record are rented and have no graphics chip, so no front page says that the tests ran on Windows.

How the data was produced: the figures are those of the README's performance table, and the devices are the folders in `tested-devices/`. No new run was made.

## Look

The options look the same. The change is text only.

## Decision

The README opens with AAA-quality graphics, then compatibility across devices and browsers. It gives no count of devices or browsers. Its "Where it runs" section names the browsers' GPU paths and the devices that pass the whole check. Its "Why null3D" section gives four points in this order: graphics, devices, performance and coding agents. The comparison with three.js stands in the Performance section and in the porting section.

The docs home page opens with the same claims, and names four aims: AAA-quality graphics, wide device compatibility, speed and coding with agents. Its points follow that order. The third is titled "Performance". It opens with what the engine is built for: fast frames, a quick start and low memory use. It says how the core works and that optional code loads on first use, then gives the S2 figures against three.js. It names no scene that null3D loses, and links the table of every scene.

The engine package's README opens the same way and has four points in the same order. Its "Performance" point says that null3D beats three.js in five of its six benchmark scenes. The descriptions of the repository and the engine package make no claim about three.js.

The public text states the owner's aim for device reach: to support 90% of the phones, tablets and computers first sold in the last five years. It is an aim, so no sentence says that the share was measured or reached. The [tested devices page](../../docs/concepts/tested-devices.md) lists the devices that pass, and the [record of tested devices](../tested-devices.md#the-public-list) gives its rule.

Options rejected:

- "Faster than three.js" with no limit. null3D loses S1-static, so the README says five of six scenes. The docs home page gives the S2 figures and links the table of every scene.
- The speed claim first. The owner wants graphics and compatibility to stand first, and the comparison stays further down the page.
- "Tested on every device". Some runs in the record have failed pages, and many devices have no run. The text says that one sketch runs on current computers, tablets and phones, and names the devices that pass the whole check.
- The older opening, "for games and apps with many moving objects". It describes one kind of scene and leaves out the graphics and the device reach.

## Consequences

A change to the benchmark table also checks the count of scenes won in the README, the performance guide and the engine package's README. It also checks the S2 figures on the docs home page. A device that passes the whole check joins the README's "Where it runs" section. The openings hold no device or browser count, so they do not change with it.
