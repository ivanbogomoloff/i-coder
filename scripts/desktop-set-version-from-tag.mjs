#!/usr/bin/env node
// Пишет версию desktop-сборки в src-tauri из тега desktop-v*.
//
// Теги: desktop-v1.2.3 или desktop-v1.2.3a … desktop-v1.2.3z.
// Буква в конце → semver prerelease (1.2.3a → 1.2.3-a) для Cargo и Tauri.
//
//   DESKTOP_TAG=desktop-v1.2.3a node scripts/desktop-set-version-from-tag.mjs
//
// Меняет src-tauri/tauri.conf.json и src-tauri/Cargo.toml.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raw = process.env.DESKTOP_TAG;
if (!raw) {
  console.error('DESKTOP_TAG is required');
  process.exit(1);
}

const tag = raw.replace(/^desktop-v/, '');
const m = tag.match(/^(\d+\.\d+\.\d+)([a-z])?(?:([-].*)|([+].*))?$/);
if (!m) {
  console.error('tag must look like desktop-v1.2.3 or desktop-v1.2.3a');
  process.exit(1);
}

const [, base, letter, pre, build] = m;
const version = letter
  ? `${base}-${letter}${pre ?? ''}${build ?? ''}`
  : `${base}${pre ?? ''}${build ?? ''}`;
console.log(`tag=${raw} → version=${version}`);

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const confPath = join(root, 'src-tauri/tauri.conf.json');
const conf = JSON.parse(readFileSync(confPath, 'utf8'));
conf.version = version;
writeFileSync(confPath, JSON.stringify(conf, null, 2) + '\n');

const cargoPath = join(root, 'src-tauri/Cargo.toml');
const cargo = readFileSync(cargoPath, 'utf8').replace(
  /^version = ".*"/m,
  `version = "${version}"`,
);
writeFileSync(cargoPath, cargo);
