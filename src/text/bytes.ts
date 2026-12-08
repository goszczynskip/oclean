// Decimal units, as Finder counts: 1 GB is 1000 MB of 1000 KB of 1000 bytes.
export const MB = 1e6;
export const GB = 1e9;

const units = ["B", "KB", "MB", "GB", "TB"] as const;

export const human = (bytes: number): string => {
  let value = bytes;
  for (const unit of units) {
    if (Math.abs(value) < 1000) return `${value.toFixed(1)} ${unit}`;
    value /= 1000;
  }
  return `${value.toFixed(1)} PB`;
};

// `value` as whole bytes, no fewer than none and no more than `most`.
export const clampBytes = (value: number, most: number) =>
  Math.min(most, Math.max(0, Math.round(value)));
