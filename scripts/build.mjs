import { cp, mkdir } from 'node:fs/promises';

const outputDirectory = new URL('../dist/', import.meta.url);
const publicDirectory = new URL('../public/', import.meta.url);

await mkdir(outputDirectory, { recursive: true });
await cp(publicDirectory, outputDirectory, { recursive: true, force: true });

console.log('Static site built in dist/.');
