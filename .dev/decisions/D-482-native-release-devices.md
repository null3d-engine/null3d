# D-482: A native release passes on classes of phone that hold over 90% of the market

Status: the owner decided the rule. The table of classes, the pass list and the runner are written. The
wide run waits for the Android features. Two services can supply the missing brands; neither is tried,
and the owner has not approved a cost. One question is open for the owner: what the 90% counts. iOS
follows Android.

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

## What the 90% counts

No public source gives the share of a brand on one Android version, of a GPU family, or of a memory
size. So no figure here is a share of classes. The set is checked on two separate counts: the brands of
its phones, and their Android versions. Each must pass 90%.

| Count | Share of Android devices | Source and age |
| --- | ---: | --- |
| Samsung 30.37, Xiaomi 16.03, vivo 10.71, Oppo 9.15, Honor 5.32, realme 4.79, Infinix 4.58, Tecno 4.35, Motorola 2.14, Huawei 2.11, Google 0.78, OnePlus 0.68 | **91.01%** | [AppBrain](https://www.appbrain.com/stats/top-manufacturers), December 2026, over 100 million monthly users. It counts tablets and TV sticks too |
| Android 10 5.7, 11 10.5, 12 9.6, 13 11.8, 14 15.3, 15 14.7, 16 25.4, 17 0.9 | **93.9%** | Google's [figures for Android Studio](https://dl.google.com/android/studio/metadata/distributions.json), 1 October 2026 |
| Vulkan 1.1 or later, which the app needs | 88.77% | Google's [dashboard](https://developer.android.com/about/dashboards), 28 days to 24 November 2025, phones and other handhelds |
<!-- outside date -->

Two readings of the rule give two answers:

- **Android phones that meet the engine's minimum.** The minimum is Android 10, Vulkan 1.1 and a 64-bit
  system. Every Android version of this group has a phone in the set, and the brands hold 91.01% of
  all Android devices. No source gives the brands' share inside this group. The set needs each of its
  big brands: without Infinix or Tecno, the brands fall below 90%.
- **All Android devices in use.** Brand and version together hold for at least 84.9% and at most
  91.01%. In November 2025 at most 88.77% of handhelds had Vulkan 1.1, so no set of phones could reach
  90% with this app then. No newer Vulkan figure is public.
<!-- outside date -->

The work goes on with the first reading until the owner decides. A game's own page in Play Console,
"Reach and devices", gives joint shares, but only to its owner.

Page views count differently. In StatCounter's
[share of phone brands](https://gs.statcounter.com/vendor-market-share/mobile) for November 2026,
Samsung has 21.03% of all phones, Xiaomi 10.69%, Oppo 7.23% and vivo 7.12%, and Android has 72.06%.
StatCounter can count China too low.
<!-- outside date -->

### Phones outside the set

| Devices | Why | What would reach them |
| --- | --- | --- |
| Android 9 and older, 6.1% | The app needs Android 10 | An older minimum version, and a test of the host on it |
| Vulkan 1.0 or none, 11.23% in November 2025, such as Mali-T8xx phones | Dawn refuses a device below Vulkan 1.1 | An OpenGL ES path in the native host. The web build has a WebGL2 path |
| 32-bit systems on cheap phones | The app holds 64-bit code only. No source gives their share | A 32-bit build of every native library |
| Phones with PowerVR BXM-8-256 and an older driver, such as the Moto G54 5G and G73 5G | Dawn needs room for 72 components between two shader stages, and this driver offers 64 | [One setting of Dawn](../native-port.md#the-webgpu-binding), which accepts 14 variables between stages. The host now sets it. No phone with this GPU has run the app, so they count as outside until one does |
| Huawei's newer phones, with HarmonyOS | They run no Android app | A build for HarmonyOS |

## The classes

A class is a GPU family with its driver age and its memory. The phones of a class differ in brand and
Android version. The frame rate is the target of the class, in frames a second. Each GPU links to its
source: a driver report of that model, or the phone's data sheet. Infinix and Tecno stand for any model
that Google's labs offer, so their GPU is the expected one.

| Class | Target | Memory | Phones |
| --- | ---: | --- | --- |
| Cheap Mali: G52 and G57 | 30 | 2 to 6 GB | Galaxy M32 (Android 11, [Mali-G52 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=20641)); Vivo Y22 (Android 14, [Mali-G52 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=53567)); Vivo Y20g (Android 11, [Mali-G52 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=27954)); Infinix, such as X6880 (Android 15, [Mali-G57 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=53693)); Tecno, such as KN4 (Android 16, [Mali-G52 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=53900)) |
| Cheap Adreno: 610, 618 and 619 | 30 | 4 to 8 GB | Huawei Nova 11 SE (Android 12, [Adreno 610](https://gadgets.beebom.com/mobile/huawei-nova-11-se)); Moto G71 5G (Android 11, [Adreno 619](https://www.gsmarena.com/motorola_moto_g71_5g-11223.php)); Galaxy Tab A9 Plus (Android 14, [Adreno 619](https://vulkan.gpuinfo.org/displayreport.php?id=45634)); Redmi Note 10 Pro (Android 11, [Adreno 618](https://vulkan.gpuinfo.org/displayreport.php?id=46209)); Oppo A96 (Android 13, [Adreno 610](https://vulkan.gpuinfo.org/displayreport.php?id=18754)); Honor X9a 5G (Android 13, [Adreno 619](https://vulkan.gpuinfo.org/displayreport.php?id=27178)) |
| Old cheap PowerVR: GE8320 | 30 | 2 to 4 GB | Redmi 9A (Android 10, [PowerVR GE8320](https://vulkan.gpuinfo.org/displayreport.php?id=40698)); Oppo A54 (Android 11, [PowerVR GE8320](https://vulkan.gpuinfo.org/displayreport.php?id=36238)); Moto G22 (Android 12, [PowerVR GE8320](https://vulkan.gpuinfo.org/displayreport.php?id=19627)) |
| Cheap PowerVR with narrow stages: BXM-8-256 | 30 | 4 to 12 GB | Moto G54 5G (Android 15, [PowerVR BXM-8-256](https://vulkan.gpuinfo.org/displayreport.php?id=46943)) |
| Middle: Mali-G68 and G76, Adreno 710 and 810 | 30 | 6 to 12 GB | Redmi Note 8 Pro (Android 11, [Mali-G76 MC4](https://vulkan.gpuinfo.org/displayreport.php?id=21004)); Redmi Note 12 Pro (Android 14, [Mali-G68 MC4](https://vulkan.gpuinfo.org/displayreport.php?id=45207)); Huawei P30 (Android 10, [Mali-G76](https://vulkan.gpuinfo.org/displayreport.php?id=45267)); realme P3 5G (Android 16, [Adreno 810](https://vulkan.gpuinfo.org/displayreport.php?id=51486)) |
| Fast Mali: G77, G78, G710 and G715 | 60 | 8 to 12 GB | Galaxy S20 (Android 10, [Mali-G77](https://vulkan.gpuinfo.org/displayreport.php?id=17750)); Pixel 6 (Android 12, [Mali-G78](https://vulkan.gpuinfo.org/displayreport.php?id=53386)); Pixel 7 (Android 13, [Mali-G710](https://vulkan.gpuinfo.org/displayreport.php?id=47341)); Pixel 8 (Android 14, [Mali-G715](https://vulkan.gpuinfo.org/displayreport.php?id=47617)); Pixel 9 (Android 16, [Mali-G715](https://vulkan.gpuinfo.org/displayreport.php?id=52097)); Oppo Reno8 (Android 14, [Mali-G77 MC9](https://vulkan.gpuinfo.org/displayreport.php?id=32260)) |
| Fast Adreno: 730, 740, 750 and 830 | 60 | 8 to 16 GB | Xiaomi 12 Pro (Android 13, [Adreno 730](https://vulkan.gpuinfo.org/displayreport.php?id=54036)); OnePlus 11R (Android 13, [Adreno 730](https://vulkan.gpuinfo.org/displayreport.php?id=43868)); OnePlus 12R (Android 14, [Adreno 740](https://vulkan.gpuinfo.org/displayreport.php?id=37288)); OnePlus 13R (Android 15, [Adreno 750](https://vulkan.gpuinfo.org/displayreport.php?id=49045)); Galaxy S25 (Android 15, [Adreno 830](https://vulkan.gpuinfo.org/displayreport.php?id=49865)) |
| Samsung Xclipse: 920 and 940 | 60 | 8 GB | Galaxy S22 (Android 12, [Xclipse 920 or Adreno 730](https://vulkan.gpuinfo.org/displayreport.php?id=51847)); Galaxy S24 (Android 16, [Xclipse 940](https://vulkan.gpuinfo.org/displayreport.php?id=49028)) |
| New PowerVR: Pixel 10 and 11 | 60 | 12 to 16 GB | Pixel 10 (Android 16, [PowerVR DXT-48-1536](https://vulkan.gpuinfo.org/displayreport.php?id=51806)); Pixel 11 (Android 17, [PowerVR CXTP-48-1536](https://vulkan.gpuinfo.org/displayreport.php?id=53788)) |

Of the 34 phones, BrowserStack has 17, TestMu AI 15 and Google's partner labs 2. The brands of
BrowserStack's phones hold 36.08% of Android devices, and with TestMu AI's 82.08%. Only Google's labs
have Infinix and Tecno, so the set needs all three services.

Cheap phones count by their weight. AppBrain's
[20 most used models](https://www.appbrain.com/stats/top-android-phones) hold 12.5% of devices. Most are
cheap phones with Mali-G52, Mali-G57 or PowerVR GE8320, such as the Galaxy A12, the Galaxy A16 and the
Redmi A5. So 19 of the 34 phones have a target of 30 frames a second.
<!-- outside date -->

The old cheap PowerVR phones offer textures of 4,096 pixels at most, so they draw in WebGPU's
compatibility mode. Two facts about them are open until a phone runs: whether the Redmi 9A has a 64-bit
system, and whether the picture matches.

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

The second service is one phone adapter in the runner, so a change of service changes no rule.

## Cost of one round

One round takes each phone through the pass list once, in about 25 minutes: 10 for the long run, and
the rest for the other runs, the loads and the installs. That time is an estimate until the trial gives
a figure. A milestone needs two sessions for a speed figure, which doubles the minutes.

| Service | Phones | Minutes | Cost of a round |
| --- | ---: | ---: | --- |
| BrowserStack App Automate | 17 | 425 | None beyond the plan. One session at a time, about 7 hours |
| TestMu AI | 15 | 375 | One month of the plan: 199 dollars when billed yearly. The price of a single month is not on the page |
| Google's partner labs | 2 | 50 | 3 dollars: 30 minutes are free, and 20 cost 15 cents each |

Google's labs name Xiaomi, Oppo and vivo among their makers. If they have like models, those 10 phones
cost about 38 dollars a round there. TestMu AI then stays for Honor, realme, the Huawei P30 and the two
Moto phones.
<!-- outside date -->

## Consequences

[Phones for a release](../native-port.md#phones-for-a-release) holds the pass list and the order of the
work. Milestone A5 needs the whole set to pass. The wide run starts when the Android features are
complete, and the iOS work starts after it.
