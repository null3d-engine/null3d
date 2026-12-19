# D-482: A native release passes on classes of phone that hold over 90% of the market

Status: the owner decided the rule. The table of classes, the runner and the wide run are not built.
Two services can supply Xiaomi, Oppo and Vivo phones; neither is
tried, and the owner has not approved a cost. iOS follows Android.

Summary: A release of the native build needs a pass on current devices that stand for over 90% of the
Android devices in use, Xiaomi and Huawei phones with Android among them. The set counts
classes of phone, not models. BrowserStack App Automate alone cannot supply it. The same rule then
holds for iOS.

## Question

The milestones judge the native build on a Pixel 9 and a few Galaxy phones. Which devices must it pass
on before a developer can trust it in an app store?

## Rule

The set must stand for over 90% of the devices in use, and each device in it must pass the same list.
The share must come from a named source. Where no source gives a share, the table says so.

## Data

StatCounter's [share of phone brands](https://gs.statcounter.com/vendor-market-share/mobile) and its
[share of Android and iOS](https://gs.statcounter.com/os-market-share/mobile-/worldwide), both for
November 2026, count web page views. They can count China too low. The last column divides a
brand's share by Android's 72.06%.
<!-- outside date -->

| Brand | Share of all phones | Share of Android phones | In App Automate's list |
| --- | ---: | ---: | --- |
| Samsung | 21.06% | 29.2% | Galaxy S20 to S26, M32 and tablets |
| Xiaomi | 10.71% | 14.9% | None |
| Oppo | 7.24% | 10.0% | None |
| Vivo | 7.13% | 9.9% | None |
| Huawei | Not given | Not given | Nova 11 SE only |
| Google, OnePlus, Motorola | Not given | Not given | Several |

Android Studio's figures for October 2026, as
[Composables](https://composables.com/android-distribution-chart) and
[Android Authority](https://www.androidauthority.com/android-distribution-numbers-october-2026-3729798/)
report them, add up to about 94% of devices on Android 10 or later. Android 10 is the oldest
supported system, so the system version alone leaves room for the 90%.
<!-- outside date -->

App Automate's list is the answer of its `devices.json` address for the project's account. No source with a stated method was found for the share of each GPU family.

### Services that have the missing brands

Each row comes from the service's own pages. No run has used either service.

| Service | Phones of the missing brands | Price | How a test reaches the phone |
| --- | --- | --- | --- |
| [Android Device Streaming](https://developer.android.com/studio/run/android-device-streaming) with Google's partner device labs | Xiaomi, Oppo, Vivo and Transsion, beside Samsung and OnePlus. The models show only after sign-in. No Huawei | [30 free minutes a month, then 15 cents a minute](https://firebase.google.com/docs/test-lab/usage-quotas-pricing) | ADB, from the command line or an [API](https://docs.cloud.google.com/developer-device-platform/device-streaming). A session lasts up to 3 hours |
| [TestMu AI](https://www.testmuai.com/list-of-real-devices/), once LambdaTest | Redmi 9A, Note 8 Pro, 10 Pro, 12 Pro and 13 Pro, Xiaomi 12 Pro and Mi 11 Lite; Oppo A54, A96, K10 and Reno8; Vivo Y20g, Y22, V20 and T1; Huawei P30, P30 Pro and P50 Pro; realme, Honor and Motorola | [199 dollars a month, billed yearly](https://www.testmuai.com/pricing/), for one session that runs web pages or apps on real devices. The plan names Oppo and Vivo, but not Xiaomi or Huawei | Appium |

AWS Device Farm shows its list only after sign-in, and costs 17 cents a minute. Firebase Test Lab
[closes on 2027-09-30](https://firebase.google.com/docs/test-lab/migrate-faq).
<!-- outside date -->

## Look

Every option draws the same pictures. The choice is only where they are checked.

## Decision

Count classes of phone: the GPU family and the age of its driver, the Android version, the memory size
and the brand. These decide whether a game runs. The options rejected are three:

- **A list of models that adds up to 90%.** Thousands of models share the market, so no list that a
  team can run gets there.
- **The phones of App Automate only.** It has none from three brands that hold about 35% of Android
  phones, and few cheap ones.
- **The milestone phones only.** Nearly all of them are expensive phones, and cheap phones with little
  memory are the likeliest to fail.

Huawei's newer phones run HarmonyOS without Android apps, so an Android build cannot run there. They
are outside this rule.

For the missing brands, try Google's partner device labs first. They cost only the minutes used, and
they give ADB, which the Android scripts already use. TestMu AI is the second choice, for Huawei and
for cheap models that Google lacks. Three facts are open: which models Google has, whether TestMu AI's
plan includes Xiaomi and Huawei, and its price for a single month.

## Consequences

[Phones for a release](../native-port.md#phones-for-a-release) holds the pass list and the order of the
work. Milestone A5 needs the whole set to pass. The wide run starts when the Android features are
complete, and the iOS work starts after it.
