import { cp, mkdir, writeFile } from 'node:fs/promises';

const outputDirectory = new URL('../dist/', import.meta.url);
const publicDirectory = new URL('../public/', import.meta.url);

await mkdir(outputDirectory, { recursive: true });
await cp(publicDirectory, outputDirectory, { recursive: true, force: true });
await writeFile(new URL('.nojekyll', outputDirectory), '');

console.log('Static site built in dist/.');
