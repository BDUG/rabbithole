'use strict';

function parsePart(value) {
  if (typeof value !== 'string') throw Error('Factory policy part must use the N/TOTAL form.');
  const match = /^(\d+)\/(\d+)$/.exec(value);
  if (!match) throw Error('Factory policy part must use the N/TOTAL form.');
  const part = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(part) || !Number.isSafeInteger(total) || total < 1 || part < 1 || part > total) {
    throw Error('Factory policy part must be within 1/TOTAL through TOTAL/TOTAL.');
  }
  return { part, total };
}

function partition(items, part, total) {
  if (!Array.isArray(items) || items.length === 0) throw Error('Suite checks must be a nonempty array.');
  if (!Number.isSafeInteger(part) || !Number.isSafeInteger(total) || total < 1 || part < 1 || part > total || total > items.length) {
    throw Error('Suite partition must be a valid nonempty part of the check list.');
  }
  const baseSize = Math.floor(items.length / total);
  const remainder = items.length % total;
  const start = (part - 1) * baseSize + Math.min(part - 1, remainder);
  const size = baseSize + (part <= remainder ? 1 : 0);
  return items.slice(start, start + size);
}

module.exports = { parsePart, partition };
