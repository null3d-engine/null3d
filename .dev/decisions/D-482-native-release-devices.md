# D-482: A native release passes on classes of phone that hold over 90% of the market

Status: the owner decided the rule and the services. The table of classes, the pass list and the runner
are written. The first wide round runs on BrowserStack and TestMu AI when the Android features are
complete. Google's device labs come after it. The first round alone does not meet the 90%. iOS follows
Android.

Summary: A release of the native build needs a pass on current devices that stand for over 90% of the
Android devices in use, Xiaomi and Huawei phones with Android among them. The set counts classes of
phone, not models. BrowserStack and TestMu AI reach brands that hold 82.08%. Google's labs add Infinix
and Tecno, which makes 91.01%. The same rule then holds for iOS.

## Question

The milestones judge the native build on a Pixel 9 and a few Galaxy phones. Which devices must it pass
on before a developer can trust it in an app store?

## Rule

The set must stand for over 90% of the devices in use, and each device in it must pass the same list.
The share must come from a named source. Where no source gives a share, the table says so.

## What the 90% counts

No public source gives the share of a brand on one Android version, of a GPU family, or of a memory
size. So no figure here is a share of classes, and none says that so many phones were proved to work.
The set is checked on two separate counts: the brands of its phones, and their Android versions. Each
must pass 90%.

| Count | Share of Android devices | Source and age |
| --- | ---: | --- |
| First round: Samsung 30.37, Xiaomi 16.03, vivo 10.71, Oppo 9.15, Honor 5.32, realme 4.79, Motorola 2.14, Huawei 2.11, Google 0.78, OnePlus 0.68 | **82.08%** | [AppBrain](https://www.appbrain.com/stats/top-manufacturers), December 2026, over 100 million monthly users |
| With Google's labs: the same, with Infinix 4.58 and Tecno 4.35 | **91.01%** | The same page |
| Android 10 5.7, 11 10.5, 12 9.6, 13 11.8, 14 15.3, 15 14.7, 16 25.4, 17 0.9 | **93.9%** | Google's [figures for Android Studio](https://dl.google.com/android/studio/metadata/distributions.json), 1 October 2026 |
| Vulkan 1.1 or later, which the app needs | 88.77% | Google's [dashboard](https://developer.android.com/about/dashboards), 28 days to 24 November 2025, phones and other handhelds |
<!-- outside date -->

The 91.01% is the share of all the brands on the list. It holds only under these conditions:

- AppBrain counts devices that run an app with its kit, tablets and TV sticks among them.
- A brand counts in full, with its old and its cheap models, when the few phones of it pass.
- Infinix and Tecno each have a second name on that page, "Infinix mobility limited" and "Tecno mobile
  limited". Without the second names the sum is 89.71%. The page's figures for October 2026 give
  90.87% with them and 89.65% without.
<!-- outside date -->

The 82.08% rests on one realme model, the P3 5G, which is the only one on TestMu AI. Three tries to open
it failed: two with Android 16 and one with Android 15. Without realme the brands hold 77.29%. The phone
with Android 15 stands in for the one with Android 16 after three tries, an hour apart or more, in which the service had no free phone. When neither
opens, realme counts for nothing.

So the margin over 90% is thin, and it depends on how the names are counted. The way of counting was
set before any run, and a result does not change it.
<!-- outside date -->

Two readings of the rule give two answers:

- **Android phones that meet the engine's minimum.** The minimum is Android 10, Vulkan 1.1 and a 64-bit
  system. Every Android version of this group has a phone in the set, and the brands hold 91.01% of
  all Android devices. No source gives the brands' share inside this group.
- **All Android devices in use.** Brand and version together hold for at least 84.9% and at most
  91.01%. With Vulkan added, the least is 73.68% and the most is 88.77%. In November 2025 at most
  88.77% of handhelds had Vulkan 1.1, so no set of phones could reach 90% with this app then. No newer
  Vulkan figure is public.
<!-- outside date -->

The work goes on with the first reading until the owner decides. The goal stays open until Google's
labs bring Infinix and Tecno. A game's own page in Play Console, "Reach and devices", gives joint
shares, but only to its owner.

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
| Phones with PowerVR BXM-8-256 and an older driver, such as the Moto G54 5G and G73 5G | Dawn needs room for 72 components between two shader stages, and this driver offers 64 | [One setting of Dawn](../native-port.md#the-webgpu-binding), which accepts 14 variables between stages. The host now sets it. The small sketch passed on a Moto G54 5G, and Creek has not run there. So they count as outside until it does |
| Huawei's newer phones, with HarmonyOS 5 or later | They run no Android app. [HarmonyOS 4 and older still do](https://en.wikipedia.org/wiki/HarmonyOS_5) | A build for HarmonyOS |

The Nova 11 SE runs HarmonyOS 4 in some markets, and BrowserStack gives it as Android 12. The runner
records the version that the phone itself reports.

## The classes

A class is a GPU family with its driver age and its memory. The phones of a class differ in brand and
Android version. The frame rate is the target of the class, in frames a second.

Each GPU links to its source: a driver report of that model, or the phone's data sheet. A report proves
the GPU. It does not prove the age of the driver on the cloud phone. By these reports each phone meets
the engine's minimum.

Where a model was sold with two GPUs, the table names both, and the run shows which one the phone has.
A script has opened the Redmi Note 13 Pro on TestMu AI, and it named an Adreno 710. The same model name
also exists with another GPU, so the runner reads the GPU of each phone.

BrowserStack's Galaxy M32 is the Galaxy M32 5G: each session named the model SM-M326B and the chip
MT6853, MediaTek's Dimensity 720, with a Mali-G57 MC3. This table first named the Mali-G52 MC2 of the Galaxy
M32 without 5G, so the first trial run of the phone failed. The market counts go by brand, so they
do not change. The Vivo Y22 is now the one phone of the first round with a Mali-G52. No other Android phone
of App Automate's list has that GPU.

The realme P3 5G with Android 15 stands in for the one with Android 16, and is no phone of its own.

B is BrowserStack and T is TestMu AI, the two services of the first round. G is Google's labs, later. A
star marks a phone that the service's page promises and its list for automatic tests does not yet show.

| Class | Target | Memory | Phones |
| --- | ---: | --- | --- |
| Cheap Mali: G52 and G57 | 30 | 2 to 6 GB | Samsung Galaxy M32 5G (Android 11, [Mali-G57 MC3](https://mediatek-marketing.files.svdcdn.com/production/documents/MediaTek-Dimensity-720-Product-Brief-PDFMD720PB-0720.pdf), B); Vivo Y22 (Android 14, [Mali-G52 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=53567), T*); Infinix SMART 8 (Android 13, [Mali-G57](https://vulkan.gpuinfo.org/displayreport.php?id=30881), G, later); TECNO SPARK 10C (Android 12, [Mali-G57](https://vulkan.gpuinfo.org/displayreport.php?id=22150), G, later); Galaxy A06 (Android 15, [Mali-G52 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=44528), G, later) |
| Cheap Adreno: 610, 618 and 619 | 30 | 4 to 8 GB | Huawei Nova 11 SE (Android 12, [Adreno 610](https://gadgets.beebom.com/mobile/huawei-nova-11-se), B); Samsung Galaxy Tab A9 Plus (Android 14, [Adreno 619](https://vulkan.gpuinfo.org/displayreport.php?id=45634), B); vivo V20 (Android 11, [Adreno 618](https://vulkan.gpuinfo.org/displayreport.php?id=24234), T); Oppo A96 (Android 13, [Adreno 610](https://vulkan.gpuinfo.org/displayreport.php?id=18754), T); HONOR X9a 5G (Android 13, [Adreno 619](https://vulkan.gpuinfo.org/displayreport.php?id=27178), T) |
| Old cheap PowerVR: GE8320 | 30 | 2 to 4 GB | Galaxy Tab A7 Lite (Android 11, [PowerVR GE8320](https://vulkan.gpuinfo.org/displayreport.php?id=27941), T); Moto G22 (Android 12, [PowerVR GE8320](https://vulkan.gpuinfo.org/displayreport.php?id=19627), T) |
| Cheap PowerVR with narrow stages: BXM-8-256 | 30 | 4 to 12 GB | Moto G54 5G (Android 15, [PowerVR BXM-8-256](https://vulkan.gpuinfo.org/displayreport.php?id=46943), T) |
| Middle: Mali-G68 and G76, Adreno 642L, 710 and 810 | 30 | 6 to 8 GB | Huawei P30 (Android 10, [Mali-G76](https://vulkan.gpuinfo.org/displayreport.php?id=45267), T); realme P3 5G (Android 16, [Adreno 810](https://vulkan.gpuinfo.org/displayreport.php?id=51486), T*); realme P3 5G (Android 15, [Adreno 810](https://vulkan.gpuinfo.org/displayreport.php?id=51486), T*, stand-in); OnePlus Nord CE 3 (Android 14, [Adreno 642L](https://vulkan.gpuinfo.org/displayreport.php?id=48878), T); Redmi Note 13 Pro (Android 14, [Adreno 710](https://vulkan.gpuinfo.org/displayreport.php?id=49549), T); Galaxy A35 5G (Android 14, [Mali-G68](https://vulkan.gpuinfo.org/displayreport.php?id=41475), G, later); Galaxy A36 5G (Android 16, [Adreno 710](https://vulkan.gpuinfo.org/displayreport.php?id=50147), G, later) |
| Fast Mali: G77, G78 and G715 | 60 | 8 to 12 GB | Samsung Galaxy S20 (Android 10, [Mali-G77](https://vulkan.gpuinfo.org/displayreport.php?id=17750), B); Samsung Galaxy S21 (Android 12, [Mali-G78 or Adreno 660](https://vulkan.gpuinfo.org/displayreport.php?id=39426) and [a second report](https://vulkan.gpuinfo.org/displayreport.php?id=48718), B); Google Pixel 9 (Android 16, [Mali-G715](https://vulkan.gpuinfo.org/displayreport.php?id=52097), B); Oppo Reno8 (Android 14, [Mali-G77 MC9](https://vulkan.gpuinfo.org/displayreport.php?id=32260), T) |
| Fast Adreno: 740, 750 and 830 | 60 | 8 to 16 GB | Samsung Galaxy S23 (Android 13, [Adreno 740](https://vulkan.gpuinfo.org/displayreport.php?id=53287), B); Samsung Galaxy S24 Ultra (Android 14, [Adreno 750](https://vulkan.gpuinfo.org/displayreport.php?id=53683), B); Samsung Galaxy S25 (Android 15, [Adreno 830](https://vulkan.gpuinfo.org/displayreport.php?id=49865), B) |
| Samsung Xclipse: 530, 920 and 940 | 60 | 8 GB | Samsung Galaxy S22 (Android 12, [Xclipse 920 or Adreno 730](https://vulkan.gpuinfo.org/displayreport.php?id=14243) and [a second report](https://vulkan.gpuinfo.org/displayreport.php?id=15803), B); Samsung Galaxy S24 (Android 16, [Xclipse 940](https://vulkan.gpuinfo.org/displayreport.php?id=49028), B); Galaxy A55 5G (Android 16, [Xclipse 530](https://vulkan.gpuinfo.org/displayreport.php?id=52796), G, later) |
| New PowerVR: Pixel 10 and 11 | 60 | 12 to 16 GB | Google Pixel 10 (Android 16, [PowerVR DXT-48-1536](https://vulkan.gpuinfo.org/displayreport.php?id=51806), B); Google Pixel 11 (Android 17, [PowerVR CXTP-48-1536](https://vulkan.gpuinfo.org/displayreport.php?id=53788), B) |

The first round has 25 phones: 13 from BrowserStack and 12 from TestMu AI. Google's labs add 6 later.
The brands of BrowserStack's phones alone hold 33.26% of Android devices, so 48.82 of the 82.08 points
rest on TestMu AI.

The round starts with the GPUs on which Creek has never run in the native build. These are PowerVR BXM
and GE8320, Mali-G76, and Adreno 810, 710, 642L and 618.

**The round cannot pass yet, for three reasons:**

- The Galaxy S24 draws Creek wrong, because of a fault in its driver. Its kept picture differs from the
  Pixel 9's in 0.393% of pixels and is over the limits in 128 tiles. The owner chose a repair in the
  engine. The row cannot pass before that repair, and its limits stay.
- The web firewall of TestMu AI refused four of our five app files, one build of the small sketch among
  them. So no run can start on its 12 phones until its support allows our files. They count as not tested.
  The Vivo Y22 is one of them, so no phone with a Mali-G52 can run today.
- The picture of Chrome is not taken on any of the 12 phones of TestMu AI. Without it the game picture
  fails on Android 12 and later. The script for it exists, and it worked on a Pixel 9 there.

If TestMu AI never allows the files, no phone of BrowserStack can take the place of one of the 12. None
has the same maker, a GPU of the same generation and a close Android version. BrowserStack has a phone of two more
makers, the Moto G71 5G and the OnePlus 12R. With them the brands would hold 36.08%. Xiaomi, vivo, Oppo,
Honor and realme, which hold 46.00%, would have no full run of a game. No phone with a cheap PowerVR GPU
would have one either, and no phone with a Mali-G52. Three of the 12 have the GPU model of a BrowserStack
phone from another maker: the Oppo A96, the HONOR X9a 5G and the Oppo Reno8.

**Every phone of the list stays in the count.** Three results stand beside pass and fail: the service never
had the phone free, the service refused the app, or the app does not install or start. The last one is a
failure of the app. While one of the 25 phones has not passed, the table gives no share and names the
open classes. The one exception is realme, as [above](#what-the-90-counts).

These classes stay thin in the first round:

- **Cheap Xiaomi phones.** Xiaomi holds 16.03%, and the set has one phone of it, the Redmi Note 13 Pro.
  It has an Adreno 710, which is no GPU of the cheapest phones. BrowserStack has no Xiaomi phone. TestMu
  AI gives its other cheap ones, such as the Redmi 9A and Note 8, for use by hand only. Google has only
  the Xiaomi 14.
- **Infinix and Tecno**, which hold 8.93%, have no phone.
- **GPUs with no phone**: Mali-G57 on Unisoc phones, Mali-G68 and Xclipse 530.
- **GPUs of the years between**: Mali-G710, G610 and G615, and Adreno 730 when the Galaxy S22 is the
  model with Xclipse.

Cheap phones count by their weight. AppBrain's
[20 most used models](https://www.appbrain.com/stats/top-android-phones) hold 12.5% of devices. Most are
cheap phones with Mali-G52, Mali-G57 or PowerVR GE8320, such as the Galaxy A12, the Galaxy A16 and the
Redmi A5. So 14 of the 25 phones have a target of 30 frames a second.
<!-- outside date -->

The old cheap PowerVR phones offer textures of 4,096 pixels at most, so they draw in WebGPU's
compatibility mode. Whether the picture matches is open until a phone runs.

App Automate's list is the answer of its `devices.json` address for the project's account. No source with a stated method was found for the share of each GPU family.

### Services

Each row comes from the service's own pages. On TestMu AI one build of the small
sketch has run, and Creek has not. Google's labs have run nothing.

| Service | Round | What it adds | Price | How a test reaches the phone |
| --- | --- | --- | --- | --- |
| BrowserStack App Automate | First | Samsung, Pixel and one Huawei phone | The project's plan | Appium and the device log |
| [TestMu AI](https://www.testmuai.com/list-of-real-devices/), once LambdaTest | First | Xiaomi, vivo, Oppo, realme, Honor, Motorola, and an older Huawei phone | [A paid plan](https://www.testmuai.com/pricing/) for one session at a time | Appium and the device log |
| Google's [Developer Device Platform](https://docs.cloud.google.com/developer-device-platform/device-catalog) | Later | Infinix and Tecno, and more cheap Galaxy A and Motorola phones | [15 cents a minute for streaming and 8.3 cents for automatic tests, and 20 cents for both from April 2027](https://cloud.google.com/products/developer-device-platform). 30 streaming minutes a month are free | Streaming gives ADB. An automatic test alone does not |
<!-- outside date -->

Google's model list is public. It has 241 real phones and tablets, and none from vivo, Honor, Huawei or
Redmi. The platform replaces Firebase Test Lab, which
[closes on 2027-09-30](https://firebase.google.com/docs/test-lab/migrate-faq), and it needs a billing
account. [Android Device Streaming](https://developer.android.com/studio/run/android-device-streaming)
stays. AWS Device Farm shows its list only after sign-in, and costs 17 cents a minute.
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

The first wide round uses BrowserStack and TestMu AI, as the owner decided. Google's labs follow as a later
step, for Infinix, Tecno and more cheap phones. The table of classes marks those phones as later. The
runner's table names them as not run, and never counts them as passed.

Each service is one adapter in the runner, so a change of service changes no rule.

## Cost of one round

One round takes each phone through the pass list once. It has two long runs of 10 minutes, because a
frame rate needs two good sessions. With the other four runs, the loads, the installs and the picture
from the phone's own Chrome, a phone needs about 50 minutes. That time is an estimate until the trial
gives a figure.

| Service | Phones | Minutes | One session at a time |
| --- | ---: | ---: | --- |
| BrowserStack | 13 | 650 | About 11 hours |
| TestMu AI | 12 | 600 | About 10 hours |
| Google's labs, later | 6 | 300 | About 5 hours, and 40.50 dollars for streaming after the free minutes |

TestMu AI also gives Chrome with WebGPU on its phones. It has the full mode on the Redmi Note 13 Pro,
and the compatibility mode on the Moto G54 5G. The versions of Chrome differ between phones, so each
picture's record holds its version.

So one paid month of TestMu AI is enough for a round, and for several repeats.

## Consequences

[Phones for a release](../native-port.md#phones-for-a-release) holds the pass list and the order of the
work. Milestone A5 needs the whole set to pass, Google's phones among them. The wide run starts when the
Android features are complete, and the iOS work starts after it.
