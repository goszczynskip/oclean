// A volume as the CLI shows it to the plugin, nothing purgeable: used is the
// capacity less what is available.
export const volumeOf = (totalBytes: number, freeBytes: number) => ({
  totalBytes,
  freeBytes,
  availableBytes: freeBytes,
  usedBytes: totalBytes - freeBytes,
  purgeableBytes: 0,
});
