'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');

function buildRenderer() {
  const loader = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const parts = JSON.parse(loader.match(/const parts = (\[[^;]+\])/s)[1]);
  const source = parts.map((name) => fs.readFileSync(path.join(root, 'app.parts', name), 'utf8')).join('');
  const target = path.join(root, 'app.bundle.js');
  if (fs.existsSync(target) && fs.readFileSync(target, 'utf8') === source) return;
  new vm.Script(source, { filename: 'app.bundle.js' });
  fs.writeFileSync(target, source);
  console.log(`Renderer bundled: ${parts.length} fragments, ${Buffer.byteLength(source)} bytes`);
}

module.exports = buildRenderer;
if (require.main === module) buildRenderer();
