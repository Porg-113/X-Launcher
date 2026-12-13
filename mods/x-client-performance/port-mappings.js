'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { root, run } = require('./build');

function parse(file) {
  const classes = [];
  let current;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const fields = line.split('\t');
    if (fields[0] === 'c') { current = { a: fields[1], b: fields[2], methods: [], fields: [] }; classes.push(current); }
    else if (current && fields[0] === '' && ['m', 'f'].includes(fields[1])) current[fields[1] === 'm' ? 'methods' : 'fields'].push({ desc: fields[2], a: fields[3], b: fields[4] });
  }
  return classes;
}
function extract(work, name) {
  const directory = path.join(work, name);
  const target = path.join(directory, 'mappings/mappings.tiny');
  if (!fs.existsSync(target)) {
    fs.mkdirSync(directory, { recursive: true });
    run('jar', ['--extract', '--file', path.join(work, `${name}.jar`), 'mappings/mappings.tiny'], { cwd: directory });
  }
  return parse(target);
}
function translate(desc, classes, from, to) {
  return desc.replace(/L([^;]+);/g, (match, name) => `L${classes.find(entry => entry[from] === name)?.[to] || name};`);
}
function mappings(version) {
  const work = path.join(root, 'build/ports', version);
  const yarn = extract(work, 'yarn');
  const intermediary = extract(work, 'intermediary');
  const mc = yarn.find(entry => entry.a === 'net/minecraft/class_310' || entry.b === 'net/minecraft/class_310');
  if (!mc) throw new Error(`MinecraftClient mapping missing: ${version}`);
  const inter = mc.a === 'net/minecraft/class_310' ? 'a' : 'b';
  const named = inter === 'a' ? 'b' : 'a';
  const ic = intermediary.find(entry => entry.a === 'net/minecraft/class_310' || entry.b === 'net/minecraft/class_310');
  const ii = ic.a === 'net/minecraft/class_310' ? 'a' : 'b';
  const official = ii === 'a' ? 'b' : 'a';
  function member(owner, kind, name) {
    const found = owner?.[kind].find(entry => entry[named] === name);
    if (!found) return null;
    const descriptor = translate(found.desc, yarn, 'a', inter);
    const obfOwner = intermediary.find(entry => entry[ii] === owner[inter]);
    const obf = obfOwner?.[kind].find(entry => entry[ii] === found[inter] && translate(entry.desc, intermediary, 'a', ii) === descriptor);
    if (!obf) throw new Error(`Official mapping missing for ${owner[named]}.${name}: ${version}`);
    return { owner: owner[inter], name: found[inter], desc: descriptor,
      officialOwner: obfOwner[official], officialName: obf[official], officialDesc: translate(obf.desc, intermediary, 'a', official) };
  }
  const renderer = yarn.find(entry => /\/GameRenderer$/.test(entry[named]));
  const profilers = yarn.find(entry => /\/Profilers$/.test(entry[named]));
  const profiler = yarn.find(entry => /\/Profiler$/.test(entry[named]));
  const options = yarn.find(entry => /\/GameOptions$/.test(entry[named]));
  const simpleOption = yarn.find(entry => /\/SimpleOption$/.test(entry[named]));
  const result = {
    version, client: mc[inter], officialClient: ic[official],
    frame: member(mc, 'methods', 'render'),
    render: member(renderer, 'methods', 'render'),
    tick: member(mc, 'methods', 'tick'),
    close: member(mc, 'methods', 'close'),
    profilerGetter: member(mc, 'methods', 'getProfiler') || member(profilers, 'methods', 'get'),
    profilerPop: member(profiler, 'methods', 'pop'),
    world: member(mc, 'fields', 'world'),
    options: member(mc, 'fields', 'options'),
    vsync: member(options, 'fields', 'enableVsync'),
    optionValue: member(simpleOption, 'methods', 'getValue'),
    clientInput: JSON.parse(fs.readFileSync(path.join(work, 'input.json'), 'utf8')),
    profilerPush: member(profiler, 'methods', 'push')
  };
  if (!result.frame || !result.render || !result.tick || !result.profilerGetter || !result.profilerPop || !result.world) throw new Error(`Incomplete mappings for ${version}`);
  fs.writeFileSync(path.join(work, 'port.json'), JSON.stringify(result, null, 2));
  return result;
}
module.exports = mappings;
if (require.main === module) {
  const ports = JSON.parse(fs.readFileSync(path.join(root, 'ports.json'))).ports;
  for (const port of ports.filter(port => port.adapter === 'glfw-classic')) {
    try { const mapped = mappings(port.minecraft); console.log(`${port.minecraft}: ${mapped.frame.name}${mapped.frame.desc} -> ${mapped.render.name}${mapped.render.desc}`); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  }
}
