// No third-party artwork.
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";
import { crc32, deflateSync } from "node:zlib";

const run = promisify(execFile);

const SIZE = 256;

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const chunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

const inRoundedSquare = (x: number, y: number) => {
  const radius = 56;
  const cx = Math.min(Math.max(x, radius), SIZE - radius);
  const cy = Math.min(Math.max(y, radius), SIZE - radius);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2;
};

const pixel = (x: number, y: number, colour: Rgb): readonly [number, number, number, number] => {
  if (!inRoundedSquare(x, y)) return [0, 0, 0, 0];
  const inDisc = (x - SIZE / 2) ** 2 + (y - SIZE / 2) ** 2 <= 64 ** 2;
  const lift = inDisc ? 90 : 0;
  return [
    Math.min(255, colour.r + lift),
    Math.min(255, colour.g + lift),
    Math.min(255, colour.b + lift),
    255,
  ];
};

// The PNG's bytes: RGBA rows, each after a filter byte of 0.
export const iconPng = (colour: Rgb) => {
  const rows: Array<number> = [];
  for (let y = 0; y < SIZE; y += 1) {
    rows.push(0);
    for (let x = 0; x < SIZE; x += 1) rows.push(...pixel(x, y, colour));
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(SIZE, 0);
  header.writeUInt32BE(SIZE, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

// Writes the icon as an .icns at `icns`, by way of a PNG beside it.
export const writeIcns = async (icns: string, colour: Rgb) => {
  const png = `${icns}.png`;
  await mkdir(dirname(png), { recursive: true });
  await writeFile(png, iconPng(colour));
  await run("/usr/bin/sips", ["-s", "format", "icns", png, "--out", icns]);
  await rm(png);
};
