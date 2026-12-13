'use strict';

const fs = require('node:fs');
const zlib = require('node:zlib');

function readRange(fd, offset, size, fileSize) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > fileSize) {
    throw new Error('Invalid ZIP range');
  }
  const buffer = Buffer.allocUnsafe(size);
  let read = 0;
  while (read < size) {
    const count = fs.readSync(fd, buffer, read, size - read, offset + read);
    if (!count) throw new Error('Incomplete ZIP entry');
    read += count;
  }
  return buffer;
}

// Read the ZIP index and selected payload, leaving unrelated archive data on disk.
// null means missing; undefined requests the existing reader for unsupported ZIPs.
function readZipEntry(filePath, name) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < 22) return undefined;
    const tailSize = Math.min(size, 0xffff + 22);
    const tail = readRange(fd, size - tailSize, tailSize, size);
    let end = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
        end = i;
        break;
      }
    }
    if (end < 0 || tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0) return undefined;
    const count = tail.readUInt16LE(end + 10);
    const directorySize = tail.readUInt32LE(end + 12);
    const directoryOffset = tail.readUInt32LE(end + 16);
    if (count === 0xffff || directoryOffset === 0xffffffff || directorySize > 32 * 1024 * 1024) return undefined;
    const directory = readRange(fd, directoryOffset, directorySize, size);
    const target = String(name || '').replace(/\\/g, '/');
    let cursor = 0;
    for (let i = 0; i < count; i++) {
      if (cursor + 46 > directory.length || directory.readUInt32LE(cursor) !== 0x02014b50) return undefined;
      const length = directory.readUInt16LE(cursor + 28);
      const next = cursor + 46 + length + directory.readUInt16LE(cursor + 30) + directory.readUInt16LE(cursor + 32);
      if (next > directory.length) return undefined;
      const entryName = directory.toString('utf8', cursor + 46, cursor + 46 + length).replace(/\\/g, '/');
      if (entryName === target) {
        const method = directory.readUInt16LE(cursor + 10);
        const compressedSize = directory.readUInt32LE(cursor + 20);
        const outputSize = directory.readUInt32LE(cursor + 24);
        const offset = directory.readUInt32LE(cursor + 42);
        if ((directory.readUInt16LE(cursor + 8) & 1) || (method !== 0 && method !== 8)
            || compressedSize > 128 * 1024 * 1024 || outputSize > 128 * 1024 * 1024) return undefined;
        const header = readRange(fd, offset, 30, size);
        if (header.readUInt32LE(0) !== 0x04034b50) return undefined;
        const payloadOffset = offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
        const payload = readRange(fd, payloadOffset, compressedSize, size);
        const data = method === 0 ? payload : zlib.inflateRawSync(payload, { maxOutputLength: 128 * 1024 * 1024 });
        return data.length === outputSize ? data : undefined;
      }
      cursor = next;
    }
    return null;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function hasZipEntries(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    if (size < 22) return false;
    const tailSize = Math.min(size, 0xffff + 22);
    const tail = readRange(fd, size - tailSize, tailSize, size);
    let end = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50
          && i + 22 + tail.readUInt16LE(i + 20) === tail.length) {
        end = i;
        break;
      }
    }
    if (end < 0 || tail.readUInt16LE(end + 4) !== 0 || tail.readUInt16LE(end + 6) !== 0) return false;
    const count = tail.readUInt16LE(end + 10);
    const directorySize = tail.readUInt32LE(end + 12);
    const directoryOffset = tail.readUInt32LE(end + 16);
    if (count === 0) return false;
    // ZIP64 uses sentinel values in the classic end record. A nonzero count
    // and a valid classic EOCD is sufficient for this launch-time emptiness check.
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) return true;
    if (directorySize < 46 || directoryOffset + directorySize > size) return false;
    return readRange(fd, directoryOffset, 4, size).readUInt32LE(0) === 0x02014b50;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { hasZipEntries, readZipEntry };
