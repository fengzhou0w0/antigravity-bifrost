#!/usr/bin/env node
/**
 * Install or uninstall the AGY Bifrost standard Antigravity plugin via directory junction (Windows)
 * or symlink (POSIX) pointing at this repository checkout.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const PLUGIN_DIR_NAME = 'antigravity-bifrost';
const PLUGINS_ROOT = path.join(os.homedir(), '.gemini', 'config', 'plugins');
const TARGET_PATH = path.join(PLUGINS_ROOT, PLUGIN_DIR_NAME);

const uninstall = process.argv.includes('--uninstall');

function sameResolvedPath(a, b) {
  try {
    return fs.realpathSync(a).toLowerCase() === fs.realpathSync(b).toLowerCase();
  } catch {
    return false;
  }
}

if (uninstall) {
  if (!fs.existsSync(TARGET_PATH) && !isSymlink(TARGET_PATH)) {
    console.log(`Not installed: ${TARGET_PATH}`);
    process.exit(0);
  }
  const stat = fs.lstatSync(TARGET_PATH);
  if (!stat.isSymbolicLink()) {
    console.error(`Refusing to delete non-symlink directory: ${TARGET_PATH}`);
    process.exit(1);
  }
  fs.unlinkSync(TARGET_PATH);
  console.log(`Unlinked AGY Bifrost plugin: ${TARGET_PATH}`);
  process.exit(0);
}

function isSymlink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

fs.mkdirSync(PLUGINS_ROOT, { recursive: true });

if (fs.existsSync(TARGET_PATH) || isSymlink(TARGET_PATH)) {
  if (sameResolvedPath(TARGET_PATH, REPO_ROOT)) {
    console.log(`AGY Bifrost plugin is already linked: ${TARGET_PATH} -> ${REPO_ROOT}`);
    process.exit(0);
  }
  console.error(`Target already exists and points elsewhere: ${TARGET_PATH}`);
  console.error('Remove it manually or pass --uninstall first if it is an old link.');
  process.exit(1);
}

const linkType = process.platform === 'win32' ? 'junction' : 'dir';
fs.symlinkSync(REPO_ROOT, TARGET_PATH, linkType);
console.log(`Installed AGY Bifrost plugin (${linkType}): ${TARGET_PATH} -> ${REPO_ROOT}`);
