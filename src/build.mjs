// Builds lib/client.js from src/factory.js by wrapping the factory body in
// the `window.__ModuleLoader__.load({ id, factory })` registration the client
// module system expects (see @deepseek-ai/dsh-client-modules). Run: npm run build
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

let factory = await readFile(join(root, "src", "factory.js"), "utf8");

const indented = factory
  .split("\n")
  .map((line) => (line.length === 0 ? line : `\t\t${line}`))
  .join("\n");

const bundle = `window.__ModuleLoader__.load({
\tid: "dsh-task-voice",
\tfactory: (require) => {
\t\tvar module = { exports: {} };
\t\tvar exports = module.exports;
\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
${indented}
\t\treturn module.exports;
\t}
});
`;

await mkdir(join(root, "lib"), { recursive: true });
await writeFile(join(root, "lib", "client.js"), bundle);
console.log(`lib/client.js written (${(bundle.length / 1024).toFixed(0)} KB)`);
