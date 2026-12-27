// Keep the installed plugin independent of the source tree, with no logs or machine-specific paths.
import { mkdir, copyFile } from 'node:fs/promises';
const source = new URL('../',import.meta.url);
const dest = new URL('marketplace/plugins/codex-trace/app/',source);
const files = ['start.mjs','server.mjs','lib/session.mjs','lib/store.mjs','lib/trace.mjs',
  'lib/tracestore.mjs','lib/mcp.mjs','public/index.html','public/app.js','public/app.css','public/bridge.js',
  'public/trajectory.js','public/trajectory.css','public/overview.js','public/overview.css'];
for (const file of files) {
  const target=new URL(file,dest);
  await mkdir(new URL('.',target),{recursive:true});
  await copyFile(new URL(file,source),target);
}
console.log('已打包 Codex Trace 本地插件。');
