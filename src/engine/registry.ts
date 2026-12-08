// The order is how claims and reports are listed; equally strong claims on one path are the owner's
// to decide (ownership.ts), never the order's.
import { Context, Layer } from "effect";
import type { Driver } from "./driver.ts";
import { appFootprintDriver } from "./drivers/appFootprint/driver.ts";
import { archivesDriver } from "./drivers/archives/driver.ts";
import { appleDataDriver } from "./drivers/appleData/driver.ts";
import { cloudDriver } from "./drivers/cloud/driver.ts";
import { devToolDataDriver } from "./drivers/devToolData/driver.ts";
import { dockerDriver } from "./drivers/docker/driver.ts";
import { downloadsDriver } from "./drivers/downloads/driver.ts";
import { homebrewDriver } from "./drivers/homebrew/driver.ts";
import { modelsDriver } from "./drivers/models/driver.ts";
import { packageManagersDriver } from "./drivers/packageManagers/driver.ts";
import { reposDriver } from "./drivers/repos/driver.ts";
import { residualDriver } from "./drivers/residual/driver.ts";
import { runtimesDriver } from "./drivers/runtimes/driver.ts";
import { xcodeDriver } from "./drivers/xcode/driver.ts";
import { claimOrder, type ManifestId } from "./drivers/manifest.ts";
import type { Scan } from "../domain/scan.ts";
import type { Platform } from "./ids.ts";

export interface DriversApi {
  // In precedence order.
  readonly all: ReadonlyArray<Driver>;
}

// Each driver of the manifest (drivers/manifest.ts), which says the order:
// cloud first, so nobody else claims inside its Sealed folders; then the
// tools that report their own data and the repositories; then apps; then the
// catch-all. It matters only for equal claims on one path, which are the
// owner's to decide.
const byId: { readonly [Id in ManifestId]: Driver } = {
  docker: dockerDriver,
  xcode: xcodeDriver,
  homebrew: homebrewDriver,
  appleData: appleDataDriver,
  repos: reposDriver,
  archives: archivesDriver,
  packageManagers: packageManagersDriver,
  runtimes: runtimesDriver,
  models: modelsDriver,
  devToolData: devToolDataDriver,
  appFootprint: appFootprintDriver,
  cloud: cloudDriver,
  downloads: downloadsDriver,
  residual: residualDriver,
};

const everyDriver: ReadonlyArray<Driver> = claimOrder.map((id) => byId[id]);

// What the drivers of this platform scan, of what every driver does (domain/driverMedia.ts): the
// only places a walk goes into (system/Places.ts).
export const platformScans = (platform: Platform, scans: ReadonlyArray<Scan>) =>
  scans.filter((scan) =>
    everyDriver.some((driver) => driver.id === scan.driver && driver.platforms.includes(platform)),
  );

export class Drivers extends Context.Service<Drivers, DriversApi>()("mac-cleanup/engine/Drivers") {
  static readonly listed = (all: ReadonlyArray<Driver>) => Layer.succeed(Drivers, { all });

  // The drivers that declare this platform, in precedence order.
  static readonly forPlatform = (platform: Platform) =>
    Drivers.listed(everyDriver.filter((driver) => driver.platforms.includes(platform)));
}
