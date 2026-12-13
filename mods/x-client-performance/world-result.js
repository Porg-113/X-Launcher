'use strict';
const fs = require('node:fs');
const path = require('node:path');
const analyze = require('./analyze');
const game = path.resolve(process.argv[2]);
const start = BigInt(fs.readFileSync(path.join(game, 'world-benchmark-start-ns.txt'), 'utf8'));
const metrics = fs.readdirSync(path.join(game, 'logs')).find(name => /^x-client-performance-.*\.csv$/.test(name));
const [header, ...rows] = fs.readFileSync(path.join(game, 'logs', metrics), 'utf8').trim().split(/\r?\n/);
const selected = rows.filter(line => {
  const fields = line.split(',');
  const seconds = Number(fields[2]);
  // The fixture uses five-second phases. Reject partial transition/shutdown rows;
  // shutdown time can include saving after ticks/rendering have already stopped.
  return seconds >= 4.9 && seconds <= 5.1
    && BigInt(fields[0]) - BigInt(Math.round(seconds * 1e9)) >= start + 5_000_000_000n;
});
for (const line of selected) {
  const fields = line.split(',');
  const ticksPerSecond = Number(fields[9]) / Number(fields[2]);
  if (ticksPerSecond < 19 || ticksPerSecond > 21) throw new Error('Simulation cadence changed during the benchmark');
}
const filtered = path.join(game, 'world-comparison.csv');
fs.writeFileSync(filtered, [header, ...selected].join('\n') + '\n');
const results = analyze(filtered);
for (const group of results) {
  const baseline = group.modes.observe, enabled = group.modes.throughput;
  if (!baseline || !enabled || baseline.measuredSeconds < 15 || enabled.measuredSeconds < 15)
    throw new Error('Insufficient warmed-up A/B intervals');
  group.renderedFpsChangePercent = 100 * (enabled.renderedFramesPerSecond / baseline.renderedFramesPerSecond - 1);
}
fs.writeFileSync(path.join(game, 'world-comparison.json'), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify(results, null, 2));
