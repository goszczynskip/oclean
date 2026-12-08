// Derived from Mole (github.com/tw93/Mole), © tw93 and contributors, GPL-3.0,
// ported and modified 2026-12. Paths, guards, ages and regeneration semantics
// come from Mole's lib/clean/user.sh and lib/clean/system.sh; the format and
// the selection are ours. Changed from Mole: saved window states wait 30 idle
// days (Mole's constant, which its row does not use); the system caches of a
// daemon that runs all the time are guarded by open handles, not by the
// daemon's process; the wallpaper and GPU sweeps cover only the user's own
// folder (Mole sweeps every user's, with sudo).
import type { ItemRule } from "../drivers/shared/items.ts";
import { DriverId, OwnerKey, RuleId } from "../ids.ts";
import type { GuardTemplate, PathRule } from "../rule.ts";

const DRIVER = DriverId.make("appleData");
const USER = "lib/clean/user.sh";
const DAY = 1440;

const owner = (key: string, label: string) =>
  ({ _tag: "Tool", driver: DRIVER, key: OwnerKey.make(key), label }) as const;

const LOGS = owner("userLogs", "Logs");
const MESSAGES = owner("messages", "Messages");
const CACHES = owner("macosCaches", "macOS caches");
const openHandles: GuardTemplate = { _tag: "NoOpenHandles" };
const messagesIdle: GuardTemplate = { _tag: "ToolNotRunning", names: ["Messages"] };

type Extra = Partial<Pick<PathRule, "kind" | "regenerates" | "guards">>;

// [id, owner, pattern, Mole's file:line]
type Where = readonly [id: string, owner: PathRule["owner"], pattern: string, source: string];

const rule = ([id, ruleOwner, pattern, source]: Where, extra: Extra = {}): PathRule => ({
  id: RuleId.make(id),
  owner: ruleOwner,
  pattern,
  kind: extra.kind ?? "Cache",
  regenerates: extra.regenerates ?? "Rebuilt",
  risk: "Low",
  guards: extra.guards ?? [openHandles],
  action: { _tag: "TrashContents" },
  source: `mole:${source}`,
});

// Logs are written again; nothing the owner needs is lost.
const logs = (days: number) => ({
  kind: "Logs" as const,
  regenerates: "Rebuilt" as const,
  guards: [{ _tag: "IdleFor", days } as GuardTemplate],
});

const caches = (id: string, pattern: string, line: number) =>
  rule([id, CACHES, pattern, `${USER}:${line}`]);

export const appleDataRules: ReadonlyArray<PathRule> = [
  // The root only: an app's own Logs/<name> is claimed deeper by its app.
  rule(["user-logs", LOGS, "~/Library/Logs", `${USER}:208`], logs(7)),
  rule(
    ["user-diagnostic-reports", LOGS, "~/Library/Logs/DiagnosticReports", `${USER}:260`],
    logs(7),
  ),
  rule(
    ["crash-reporter", LOGS, "~/Library/Application Support/CrashReporter", `${USER}:1086`],
    logs(30),
  ),
  rule(["messages-sticker-cache", MESSAGES, "~/Library/Messages/StickerCache", `${USER}:1099`], {
    guards: [messagesIdle],
  }),
  rule(
    [
      "messages-preview-attachments",
      MESSAGES,
      "~/Library/Messages/Caches/Previews/Attachments",
      `${USER}:1100`,
    ],
    { guards: [messagesIdle] },
  ),
  rule(
    [
      "messages-preview-stickers",
      MESSAGES,
      "~/Library/Messages/Caches/Previews/StickerCache",
      `${USER}:1101`,
    ],
    { guards: [messagesIdle] },
  ),
  caches("photo-analysis-cache", "~/Library/Caches/com.apple.photoanalysisd", 1285),
  caches("apple-id-cache", "~/Library/Caches/com.apple.akd", 1286),
  caches("webkit-network-cache", "~/Library/Caches/com.apple.WebKit.Networking", 1287),
  caches("quicklook-thumbnails", "~/Library/Caches/com.apple.QuickLook.thumbnailcache", 1289),
  caches("quicklook-cache", "~/Library/Caches/Quick Look", 1290),
  caches("icon-services-cache", "~/Library/Caches/com.apple.iconservices*", 1291),
  caches("identity-caches", "~/Library/IdentityCaches", 1295),
  caches("help-cache", "~/Library/Caches/com.apple.helpd", 1325),
  caches("maps-tiles", "~/Library/Caches/GeoServices", 1326),
  caches("media-services-cache", "~/Library/Caches/com.apple.AppleMediaServices", 1332),
  caches("duet-expert-cache", "~/Library/Caches/com.apple.duetexpertd", 1333),
  caches("parsecd-cache", "~/Library/Caches/com.apple.parsecd", 1334),
  caches("apple-python-cache", "~/Library/Caches/com.apple.python", 1335),
  caches("rosetta-user-cache", "~/Library/Caches/com.apple.rosetta.update", 3979),
  caches("media-sevices-cache", "~/Library/Caches/com.apple.amp.mediasevicesd", 3980),
  ...[
    ["media-analysis-cache", "com.apple.mediaanalysisd/Data/Library/Caches", 1313],
    ["media-analysis-temp", "com.apple.mediaanalysisd/Data/tmp", 1314],
    ["app-store-cache", "com.apple.AppStore/Data/Library/Caches", 1315],
    ["configurator-temp", "com.apple.configurator.xpc.InternetService/Data/tmp", 1316],
    ["aerials-temp", "com.apple.wallpaper.extension.aerials/Data/tmp", 1317],
    ["geod-temp", "com.apple.geod/Data/tmp", 1318],
    ["stocks-cache", "com.apple.stocks/Data/Library/Caches", 1319],
    ["memoji-cache", "com.apple.AvatarUI.AvatarPickerMemojiPicker/Data/Library/Caches", 1327],
    ["album-art-cache", "com.apple.AMPArtworkAgent/Data/Library/Caches", 1328],
    ["coredevice-cache", "com.apple.CoreDevice.CoreDeviceService/Data/Library/Caches", 1329],
    ["intelligence-cache", "com.apple.NeptuneOneExtension/Data/Library/Caches", 1330],
    ["media-services-temp", "com.apple.AppleMediaServicesUI.UtilityExtension/Data/tmp", 1331],
  ].map(([id, inside, line]) => caches(String(id), `~/Library/Containers/${inside}`, Number(line))),
];

const item = (
  fields: Omit<ItemRule, "id" | "source" | "kind" | "regenerates" | "risk"> &
    Partial<Pick<ItemRule, "kind" | "regenerates" | "risk">> & {
      readonly id: string;
      readonly source: string;
    },
): ItemRule => ({
  kind: "Temp",
  // Transient files: nothing the owner keeps, nor anything that comes back
  // for sure; each item says more where it can.
  regenerates: "Unknown",
  risk: "Low",
  ...fields,
  id: RuleId.make(fields.id),
  source: `mole:${fields.source}`,
});

const DOWNLOADS = owner("incompleteDownloads", "Incomplete downloads");
const MAIL = owner("mailDownloads", "Mail attachments opened");
const TEMP = owner("userTemp", "Temporary files");

export const appleDataItems: ReadonlyArray<ItemRule> = [
  item({
    id: "saved-application-state",
    owner: owner("savedState", "Saved window states"),
    pattern: "~/Library/Saved Application State/*.savedState",
    regenerates: "Rebuilt",
    risk: "Medium",
    guards: [],
    idleMinutes: 30 * DAY,
    source: `${USER}:1284`,
  }),
  item({
    id: "handoff-pasteboard",
    owner: owner("handoff", "Handoff clipboard"),
    pattern:
      "~/Library/Group Containers/group.com.apple.coreservices.useractivityd/shared-pasteboard/*",
    guards: [],
    idleMinutes: 60,
    source: `${USER}:1411`,
  }),
  ...[
    "~/Library/Mail Downloads/*",
    "~/Library/Containers/com.apple.mail/Data/Library/Mail Downloads/*",
  ].map((pattern, index) =>
    item({
      id: index === 0 ? "mail-downloads" : "mail-container-downloads",
      owner: MAIL,
      pattern,
      kind: "Downloads",
      regenerates: "Rebuilt",
      guards: [{ _tag: "ToolNotRunning", names: ["Mail"] }],
      idleMinutes: 30 * DAY,
      source: `${USER}:434`,
    }),
  ),
  ...["download", "crdownload", "part"].map((extension) =>
    item({
      id: `incomplete-download-${extension}`,
      owner: DOWNLOADS,
      pattern: `~/Downloads/*.${extension}`,
      kind: "Downloads",
      guards: [openHandles],
      idleMinutes: null,
      source: `${USER}:365`,
    }),
  ),
  item({
    id: "device-firmware",
    owner: owner("firmware", "Device firmware"),
    pattern: "~/Library/iTunes/*Software Updates/*.ipsw",
    kind: "Downloads",
    regenerates: "Redownloaded",
    guards: [openHandles],
    idleMinutes: null,
    source: `${USER}:3022`,
  }),
  item({
    id: "aborted-wallpaper-downloads",
    owner: TEMP,
    pattern: "/private/var/folders/*/*/T/com.apple.idleassetsd/CFNetworkDownload_*.tmp",
    kind: "Downloads",
    regenerates: "Redownloaded",
    guards: [],
    idleMinutes: 60,
    source: "lib/clean/system.sh:750",
  }),
  ...["com.apple.metal*", "com.apple.gpuarchiver"].map((name) =>
    item({
      id: name === "com.apple.gpuarchiver" ? "gpu-archive-cache" : "metal-shader-cache",
      owner: TEMP,
      pattern: `/private/var/folders/*/*/C/*/${name}`,
      kind: "Cache",
      regenerates: "Rebuilt",
      guards: [],
      idleMinutes: DAY,
      source: "lib/clean/system.sh:639",
    }),
  ),
];
