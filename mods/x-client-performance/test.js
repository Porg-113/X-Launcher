'use strict';
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { root, minecraft, supported, modern, files, classpath, run, argfile, build } = require('./build');
const toolsDirectory = path.join(root, 'build/test-tools');
fs.mkdirSync(toolsDirectory, { recursive: true });
const toolClasspath = classpath('26.2').join(path.delimiter);
run('javac', [argfile(path.join(toolsDirectory, 'compile.args'), ['-proc:none', '-encoding', 'UTF-8', '-cp', toolClasspath, '-d', toolsDirectory,
  ...files(path.join(root, 'src/test/java')), path.join(root, 'src/main/java/dev/xclient/performance/FrameSchedule.java'),
  path.join(root, 'src/main/java/dev/xclient/performance/MonitorGeometry.java')])]);
const runtime = [toolsDirectory, toolClasspath].join(path.delimiter);
for (const version of process.argv.slice(2).length ? process.argv.slice(2) : supported) {
  assert(supported.includes(version), 'Unsupported test version');
  const result = build(version);
  if (modern.includes(version)) {
    run('java', ['-ea', '-cp', runtime, 'dev.xclient.performance.PerformanceCoreTest']);
    const local = path.join(minecraft, 'versions', version, `${version}.jar`);
    run('java', ['-ea', '-cp', runtime, 'dev.xclient.performance.BytecodeTest', fs.existsSync(local) ? local : path.join(root, 'build/ports', version, 'client.jar'), version]);
  } else {
    run('java', ['-ea', '-cp', runtime, 'dev.xclient.performance.PortableBytecodeTest', path.join(root, 'build/ports', version, 'port.json'), result.output]);
  }
  const listing = run('jar', ['--list', '--file', result.output], { stdio: 'pipe', encoding: 'utf8' }).stdout;
  assert(!/^net\/|^org\/|^com\//m.test(listing), 'JAR must not contain third-party classes');
  assert(!/Test\.class|\.args/m.test(listing), 'JAR must not contain test code or build argfiles');
  require('./validation-proof')(result.output, version, { bytecode: true });
}
