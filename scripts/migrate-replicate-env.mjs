#!/usr/bin/env node
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { resolve } from 'node:path';

const envPath = resolve(process.argv[2] ?? '.env');
let original;
try {
  original = await readFile(envPath, 'utf8');
} catch (error) {
  throw new Error(
    'Could not read ' + envPath + '. Run this script from the project root or pass the .env path.',
    { cause: error },
  );
}

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = envPath + '.backup-' + timestamp;
await copyFile(envPath, backupPath, fsConstants.COPYFILE_EXCL);

const obsoleteKeys = new Set([
  'TEXT_PROVIDER',
  'IMAGE_PROVIDER',
  'QWEN_API_KEY',
  'QWEN_TEXT_BASE_URL',
  'QWEN_TEXT_MODEL',
  'QWEN_IMAGE_ENDPOINT',
  'QWEN_IMAGE_TASKS_ENDPOINT',
  'QWEN_IMAGE_MODEL',
]);
const defaults = new Map([
  ['REPLICATE_API_TOKEN', ''],
  ['REPLICATE_TEXT_MODEL', 'ibm-granite/granite-3.1-8b-instruct'],
  ['REPLICATE_IMAGE_MODEL', 'kwaivgi/kling-v4-image'],
  ['REPLICATE_IMAGE_RESOLUTION', '2k'],
  ['REPLICATE_IMAGE_ASPECT_RATIO', 'auto'],
]);

const lines = original.split(/\r?\n/);
const seen = new Set();
const kept = [];
for (const line of lines) {
  const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
  const key = match?.[1];
  if (key && obsoleteKeys.has(key)) continue;
  if (key && defaults.has(key)) {
    if (seen.has(key)) continue;
    seen.add(key);
  }
  kept.push(line);
}

const missing = [...defaults].filter(([key]) => !seen.has(key));
if (missing.length > 0) {
  while (kept.length && kept[kept.length - 1] === '') kept.pop();
  kept.push('', '# Replicate comic generation settings');
  for (const [key, value] of missing) kept.push(key + '=' + value);
}
await writeFile(envPath, kept.join('\n'), 'utf8');

console.log('Updated ' + envPath);
console.log('Backup: ' + backupPath);
console.log('QWEN_API_KEY was intentionally not copied: add a fresh value to REPLICATE_API_TOKEN.');
