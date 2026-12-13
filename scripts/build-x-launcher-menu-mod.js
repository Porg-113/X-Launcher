'use strict';

const fs = require('fs');
const path = require('path');
const sourceParts = ["part-01.jsfrag","part-02.jsfrag","part-03.jsfrag","part-04.jsfrag","part-05.jsfrag","part-06.jsfrag","part-07.jsfrag"];
const source = sourceParts
  .map((name) => fs.readFileSync(path.join(__dirname, 'build-x-launcher-menu-mod.parts', name), 'utf8'))
  .join('')
  .replace(/\r\n/gu, '\n')
  .replace(/\r/gu, '\n');
module._compile(source, __filename);
