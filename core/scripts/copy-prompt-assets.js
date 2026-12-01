'use strict';

const fs = require('node:fs');
const path = require('node:path');

const srcDir = path.join(__dirname, '..', 'src', 'constants', 'prompts');
const destDir = path.join(__dirname, '..', 'dist', 'constants', 'prompts');

fs.mkdirSync(destDir, { recursive: true });

for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.md')) {
    fs.copyFileSync(
      path.join(srcDir, entry.name),
      path.join(destDir, entry.name),
    );
  }
}
