'use strict';
const fs = require('node:fs');
const path = require('node:path');
function analyze(file) {
  const [heading, ...lines] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const fields = heading.split(',');
  const rows = lines.map(line => Object.fromEntries(line.split(',').map((value, index) => [fields[index], value])));
  const groups = new Map();
  for (const row of rows) {
    // Ignore partial transitions and shutdown intervals. Compare only the same monitor/rate.
    if (Number(row.interval_s) < 4) continue;
    const key = `${row.monitor_id}/${row.monitor_hz}`;
    if (!groups.has(key)) groups.set(key, {});
    const group = groups.get(key);
    const mode = group[row.mode] ||= { seconds: 0, frames: 0, presents: 0, skipped: 0, swaps: 0, swapsSkipped: 0, boundsHits: 0, boundsMisses: 0, attempts: 0, ticks: 0, cpuMs: 0, cpuKnown: true, processCpu: 0, cpuSeconds: 0 };
    const seconds = Number(row.interval_s), frames = Number(row.render_calls);
    mode.seconds += seconds;
    mode.frames += frames;
    mode.presents += Number(row.present_calls);
    mode.skipped += Number(row.skipped_not_due);
    mode.swaps += Number(row.native_swap_calls || 0);
    mode.swapsSkipped += Number(row.skipped_native_swaps || 0);
    mode.boundsHits += Number(row.item_bounds_cache_hits || 0);
    mode.boundsMisses += Number(row.item_bounds_cache_misses || 0);
    mode.attempts += Number(row.render_attempts);
    mode.ticks += Number(row.client_ticks);
    if (row.render_thread_cpu_ms_per_frame !== 'unavailable') mode.cpuMs += Number(row.render_thread_cpu_ms_per_frame) * frames;
    else mode.cpuKnown = false;
    if (row.render_thread_cpu_percent !== 'unavailable') {
      mode.processCpu += Number(row.render_thread_cpu_percent) * seconds;
      mode.cpuSeconds += seconds;
    }
  }
  return [...groups.entries()].map(([monitor, modes]) => ({ monitor,
    modes: Object.fromEntries(Object.entries(modes).map(([name, value]) => [name, {
      measuredSeconds: value.seconds, renderedFramesPerSecond: value.frames / value.seconds,
      presentCallsPerSecond: value.presents / value.seconds, clientTicksPerSecond: value.ticks / value.seconds,
      skippedRenderAttempts: value.skipped,
      nativeSwapsPerSecond: value.swaps / value.seconds,
      skippedNativeSwaps: value.swapsSkipped,
      itemBoundsCacheHits: value.boundsHits, itemBoundsCacheMisses: value.boundsMisses,
      renderCpuMillisecondsPerSecond: value.cpuKnown ? value.cpuMs / value.seconds : null,
      renderThreadCpuPercent: value.cpuSeconds ? value.processCpu / value.cpuSeconds : null
    }])),
    caution: 'A/B phases are sequential. Match scene, movement, shaders, monitor, VSync and warmup before drawing conclusions. Present calls are not physical scanout.'
  }));
}
module.exports = analyze;
if (require.main === module) {
  if (!process.argv[2]) { console.error(`Usage: node ${path.basename(__filename)} path/to/x-client-performance-....csv`); process.exitCode = 1; }
  else console.log(JSON.stringify(analyze(process.argv[2]), null, 2));
}
