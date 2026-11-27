import fs from 'node:fs';
import path from 'node:path';
import { catalogFingerprint } from '../src/catalog';

const catalogPath = path.join(__dirname, '..', 'catalog.md');
const text = fs.readFileSync(catalogPath, 'utf-8');
console.log(catalogFingerprint(text));
