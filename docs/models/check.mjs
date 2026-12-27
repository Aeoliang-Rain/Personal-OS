// Read-only checks for the documented module boundaries and preload channel list.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

const base = import.meta.dirname;
const read = file => readFileSync(resolve(base, file), 'utf8');
const files = readdirSync(base, { recursive: true }).map(name => name.split(sep).join('/'));
const index = read('README.md');
const host = read('host/README.md');
const registry = read('../../application/module-registry.ts');
const modules = readdirSync(resolve(base, '../../modules'), { withFileTypes: true })
  .filter(entry => entry.isDirectory()).map(entry => entry.name);
const errors = [];
const check = (value, message) => { if (!value) errors.push(message); };

for (const id of modules) {
  check(registry.includes(`modules/${id}/manifest`), `Check registration for ${id}`);
  const manifest = read(`../../modules/${id}/manifest.ts`);
  for (const [, name] of manifest.matchAll(/\bid:\s*['"]([^'"]+)['"]/g)) {
    check(host.includes(name) || read(`${id}/README.md`).includes(name), `Undocumented entry: ${name}`);
  }
}

for (const id of [...modules, 'host', 'storage', 'workflows', 'runtime']) {
  check(index.includes(`(${id}/README.md)`), `Missing index link for ${id}`);
  for (const name of ['README.md', 'flow.mmd', 'domain.puml']) {
    check(files.includes(`${id}/${name}`), `Missing ${id}/${name}`);
  }
}
const referenced = new Set();
let inline = 0;
let links = 0;
for (const file of files.filter(name => name.endsWith('.md'))) {
  const content = read(file);
  const count = [...content.matchAll(/^```mermaid\s*$/gm)].length;
  if (file.endsWith('README.md')) check(count, `No inline diagram in ${file}`);
  inline += count;
  for (const [, href] of content.matchAll(/\]\(([^)]+)\)/g)) {
    if (/^(?:https?:|#)/.test(href)) continue;
    const target = resolve(base, dirname(file), decodeURIComponent(href.split('#')[0]));
    check(statSync(target, { throwIfNoEntry: false })?.isFile(), `${file} -> ${href}`);
    referenced.add(target);
    links++;
  }
}
const sources = files.filter(name => /\.(?:mmd|puml)$/.test(name));
for (const file of sources) {
  check(referenced.has(join(base, file)), `Unlinked model: ${file}`);
  if (file.endsWith('.puml')) check(/^@startuml[\s\S]+@enduml\s*$/.test(read(file)), file);
}

const preload = read('../../desktop/preload.cjs');
const sections = read('runtime/ipc.md').split(/^## /m);
const totals = [];
for (const [i, method] of ['invoke', 'on'].entries()) {
  const calls = [...preload.matchAll(/ipcRenderer\.(invoke|on)\(\s*['"]([^'"]+)['"]/g)]
    .filter(([, kind]) => kind === method).map(([, , channel]) => channel);
  const rows = [...(sections[i + 1] ?? '').matchAll(/^\| (qishi[^ ]*) \| ([^|]+) \|/gm)];
  const listed = rows.flatMap(([, prefix, names]) => names.split(',').map(name => prefix + ':' + name.trim()));
  if (!calls.length || calls.sort().join('\n') !== listed.sort().join('\n')) {
    errors.push(`Review ${method} channel names and counts in runtime/ipc.md (${listed.length} listed, ${calls.length} in preload)`);
    for (const channel of new Set([...calls, ...listed])) {
      const actual = calls.filter(name => name === channel).length;
      const documented = listed.filter(name => name === channel).length;
      if (actual !== documented) errors.push(`  ${channel}: ${documented} listed, ${actual} in preload`);
    }
  }
  totals.push(`${calls.length} ${method}`);
}
if (errors.length) throw Error(errors.join('\n'));
console.log(`${modules.length} modules, ${sources.length} diagram files, ${inline} inline diagrams, ${links} local links, ${totals.join(', ')}`);
