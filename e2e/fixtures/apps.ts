// Names and icons are made up.
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { age, filled, MB, text } from "./files.ts";
import { type Rgb, writeIcns } from "./icon.ts";

export interface FakeApp {
  readonly name: string;
  readonly bundleId: string;
  readonly colour: Rgb;
  // Days since anything of it changed: past apps.unused_days, it is unused.
  readonly idleDays: number;
  readonly cacheMb: number;
  readonly dataMb: number;
  // Chromium's caches inside its data folder, as an Electron app keeps them.
  readonly electron: boolean;
}

export const APPS: ReadonlyArray<FakeApp> = [
  {
    name: "Paintbox",
    bundleId: "dev.fixture.paintbox",
    colour: { r: 200, g: 70, b: 60 },
    idleDays: 200,
    cacheMb: 48,
    dataMb: 30,
    electron: true,
  },
  {
    name: "Notewell",
    bundleId: "dev.fixture.notewell",
    colour: { r: 60, g: 130, b: 200 },
    idleDays: 150,
    cacheMb: 22,
    dataMb: 12,
    electron: false,
  },
  {
    name: "Tracklog",
    bundleId: "dev.fixture.tracklog",
    colour: { r: 70, g: 170, b: 90 },
    idleDays: 2,
    cacheMb: 15,
    dataMb: 8,
    electron: false,
  },
];

// An app config.json keeps (apps.keep): shown locked, with why, in the Apps
// Kept group (owner decision 2026-12-05).
export const KEPT: FakeApp = {
  name: "Ferrydock",
  bundleId: "dev.fixture.ferrydock",
  colour: { r: 150, g: 110, b: 190 },
  idleDays: 220,
  cacheMb: 26,
  dataMb: 14,
  electron: false,
};

// An app removed long ago whose data stayed behind.
export const GONE = { name: "Oldchat", bundleId: "dev.fixture.oldchat", cacheMb: 18, dataMb: 25 };

const infoPlist = (app: FakeApp) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${app.bundleId}</string>
  <key>CFBundleName</key><string>${app.name}</string>
  <key>CFBundleDisplayName</key><string>${app.name}</string>
  <key>CFBundleExecutable</key><string>${app.name}</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
</dict>
</plist>
`;

const bundle = async (home: string, app: FakeApp) => {
  const path = join(home, "Applications", `${app.name}.app`);
  await text(join(path, "Contents/Info.plist"), infoPlist(app));
  const executable = join(path, "Contents/MacOS", app.name);
  await text(executable, "#!/bin/sh\nexit 0\n");
  await chmod(executable, 0o755);
  await writeIcns(join(path, "Contents/Resources/AppIcon.icns"), app.colour);
  return path;
};

const library = (home: string, ...names: ReadonlyArray<string>) => join(home, "Library", ...names);

// What the app keeps in ~/Library, aged as it was last used.
const footprint = async (home: string, app: FakeApp) => {
  const caches = library(home, "Caches", app.bundleId);
  const data = library(home, "Application Support", app.name);
  await filled(caches, app.cacheMb * MB);
  await filled(join(data, "Documents"), app.dataMb * MB);
  if (app.electron) {
    await filled(join(data, "Code Cache"), 12 * MB);
    await filled(join(data, "GPUCache"), 6 * MB);
  }
  const logs = library(home, "Logs", app.name);
  await filled(logs, 2 * MB, 2);
  const preferences = library(home, "Preferences", `${app.bundleId}.plist`);
  await text(preferences, infoPlist(app));
  for (const path of [caches, data, logs, preferences]) await age(path, app.idleDays);
};

export const makeApps = async (home: string) => {
  for (const app of [...APPS, KEPT]) {
    const path = await bundle(home, app);
    await footprint(home, app);
    await age(path, app.idleDays);
  }
  const caches = library(home, "Caches", GONE.bundleId);
  const data = library(home, "Application Support", GONE.name);
  await filled(caches, GONE.cacheMb * MB);
  await filled(data, GONE.dataMb * MB);
  await age(caches, 400);
  await age(data, 400);
};
