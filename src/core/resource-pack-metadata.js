'use strict';

function findFirstJsonObjectEnd(text) {
  const start = text.indexOf('{');
  if (start < 0) return -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) return index + 1;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

function parseResourcePackMetadata(value) {
  const text = String(value || '').replace(/^\uFEFF/u, '');
  try {
    return { metadata: JSON.parse(text), repaired: false, normalizedText: text };
  } catch (originalError) {
    const end = findFirstJsonObjectEnd(text);
    const trailing = end >= 0 ? text.slice(end) : '';
    if (end < 0 || !/^[\s}]*$/u.test(trailing) || !trailing.includes('}')) throw originalError;
    const metadata = JSON.parse(text.slice(0, end));
    return {
      metadata,
      repaired: true,
      normalizedText: `${JSON.stringify(metadata, null, 2)}\n`
    };
  }
}

// Read the declared range, rather than assuming every structurally valid pack
// is incompatible. Integer upper bounds include every minor format version.
function isResourcePackFormatCompatible(metadata, version) {
  if (!version || !Number.isInteger(version.major)) return null;
  const pack = metadata?.pack;
  if (!pack) return null;
  const format = (value, upper = false) => {
    if (Number.isInteger(value) && value >= 0) return [value, upper ? Infinity : 0];
    if (Array.isArray(value) && value.length >= 1 && value.length <= 2
        && value.every((part) => Number.isInteger(part) && part >= 0)) {
      return [value[0], value[1] ?? (upper ? Infinity : 0)];
    }
    return null;
  };
  const compare = (left, right) => left[0] - right[0] || left[1] - right[1];
  const supported = version.major >= 18 ? pack.supported_formats : undefined;
  const lower = Array.isArray(supported) ? supported[0] : supported?.min_inclusive ?? supported ?? pack.pack_format;
  const upper = Array.isArray(supported) ? supported[supported.length - 1] : supported?.max_inclusive ?? supported ?? pack.pack_format;
  let minimum;
  let maximum;
  if (version.major > 64 && pack.min_format !== undefined && pack.max_format !== undefined) {
    minimum = format(pack.min_format);
    maximum = format(pack.max_format, true);
    if (!minimum || !maximum) return false;
    // These are the consistency checks performed by Minecraft's modern codec.
    // Invalid declarations fall back to UNKNOWN even when min/max contain the
    // current version, so they must not be treated as COMPATIBLE here.
    if (minimum[0] <= 64) {
      if (supported === undefined || lower !== minimum[0]
          || (upper !== maximum[0] && upper !== 64)
          || !Number.isInteger(pack.pack_format)) return false;
    } else if (supported !== undefined) return false;
    if (pack.pack_format !== undefined && (!Number.isInteger(pack.pack_format)
        || pack.pack_format < Math.max(15, minimum[0]) || pack.pack_format > maximum[0])) return false;
  } else {
    minimum = format(lower);
    maximum = format(upper, true);
    // Modern Minecraft falls back to UNKNOWN when a legacy declaration crosses
    // the minor-format boundary without the mandatory min/max fields.
    if (version.major > 64 && maximum?.[0] > 64) return false;
  }
  if (!minimum || !maximum || compare(minimum, maximum) > 0) return null;
  const current = [version.major, version.minor || 0];
  return compare(minimum, current) <= 0 && compare(current, maximum) <= 0;
}

module.exports = { parseResourcePackMetadata, isResourcePackFormatCompatible };
