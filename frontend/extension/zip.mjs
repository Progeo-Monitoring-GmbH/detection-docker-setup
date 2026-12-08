// A zip file of a folder, for build.mjs: what the browsers' stores take for
// an extension (Firefox signs it, Chrome and Edge publish it).
//
// Written out here instead of taking a package for it: the format's plain
// part is small, and the same files give the same bytes - no dates, a fixed
// order - so a build can be compared with the one that was signed.

import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

const LOCAL_FILE = 0x04034b50;
const CENTRAL_FILE = 0x02014b50;
const CENTRAL_END = 0x06054b50;
/** The format's version these fields are of (2.0: folders, deflate). */
const VERSION = 20;
/** Bit 11: the names are UTF-8. */
const UTF8_NAMES = 0x0800;
const DEFLATE = 8;
/** 1980-01-01, the earliest day the format knows - for every file. */
const NO_DATE = 0x21;
/** Sizes and offsets are four bytes each (no zip64 here). */
const LIMIT = 0xffffffff;

/** A folder's files, as the paths they have in the zip. */
const filesIn = async (folder) =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(folder, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join('/'),
    )
    .sort();

/** The fields a file has both in front of its data and in the directory at the end. */
const fieldsOf = (name, data, packed) => {
  const fields = Buffer.alloc(26);
  fields.writeUInt16LE(VERSION, 0);
  fields.writeUInt16LE(UTF8_NAMES, 2);
  fields.writeUInt16LE(DEFLATE, 4);
  fields.writeUInt16LE(0, 6); // time
  fields.writeUInt16LE(NO_DATE, 8);
  fields.writeUInt32LE(crc32(data), 10);
  fields.writeUInt32LE(packed.length, 14);
  fields.writeUInt32LE(data.length, 18);
  fields.writeUInt16LE(name.length, 22);
  fields.writeUInt16LE(0, 24); // no extra field
  return fields;
};

const uint = (bytes, value) => {
  const buffer = Buffer.alloc(bytes);
  if (bytes === 2) {
    buffer.writeUInt16LE(value);
  } else {
    buffer.writeUInt32LE(value);
  }
  return buffer;
};

/** Write the files of `folder` to the zip at `target` - the folder itself is not a level in it. */
export const zipFolder = async (folder, target) => {
  const files = [];
  const directory = [];
  let offset = 0;
  const names = await filesIn(folder);
  for (const file of names) {
    const data = await readFile(path.join(folder, file));
    const packed = deflateRawSync(data, { level: 9 });
    const name = Buffer.from(file, 'utf8');
    const fields = fieldsOf(name, data, packed);
    const local = Buffer.concat([uint(4, LOCAL_FILE), fields, name, packed]);
    directory.push(
      Buffer.concat([
        uint(4, CENTRAL_FILE),
        uint(2, VERSION), // made by
        fields,
        uint(2, 0), // no comment
        uint(2, 0), // disk
        uint(2, 0), // internal attributes
        uint(4, 0), // external attributes
        uint(4, offset),
        name,
      ]),
    );
    files.push(local);
    offset += local.length;
  }
  const directorySize = directory.reduce((sum, entry) => sum + entry.length, 0);
  if (names.length > 0xffff || offset + directorySize > LIMIT) {
    throw new Error(`Too much for a plain zip file: ${folder}`);
  }
  const end = Buffer.concat([
    uint(4, CENTRAL_END),
    uint(2, 0), // this disk
    uint(2, 0), // the directory's disk
    uint(2, names.length),
    uint(2, names.length),
    uint(4, directorySize),
    uint(4, offset),
    uint(2, 0), // no comment
  ]);
  await writeFile(target, Buffer.concat([...files, ...directory, end]));
  return names.length;
};
