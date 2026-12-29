import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SRC_DIR = path.join(__dirname, 'src');
const DIST_DIR = path.join(__dirname, 'dist');

fs.mkdirSync(DIST_DIR, { recursive: true });

const jsResult = await esbuild.build({
  entryPoints: [path.join(SRC_DIR, 'app.mjs')],
  bundle: true,
  write: false,
  format: 'iife',
  target: ['es2022'],
  minify: true,
});

const bundledJs = jsResult.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');
const css = fs.readFileSync(path.join(SRC_DIR, 'styles.css'), 'utf8');
const template = fs.readFileSync(path.join(SRC_DIR, 'panel.html'), 'utf8');

const finalHtml = template
  .replace('/*__INLINE_CSS__*/', () => css)
  .replace('/*__INLINE_JS__*/', () => bundledJs);

const outFile = path.join(DIST_DIR, 'panel.html');
fs.writeFileSync(outFile, finalHtml, 'utf8');
console.log(`Built ${outFile} (${(Buffer.byteLength(finalHtml, 'utf8') / 1024).toFixed(1)} KB)`);
