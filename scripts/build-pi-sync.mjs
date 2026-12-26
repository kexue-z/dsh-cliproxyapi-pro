// Stage a separate, unpacked Pi extension. Nothing is installed or activated.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = resolve(process.argv[2] ?? join(root, "_staging", "pi-cpa-sync"));
mkdirSync(dirname(output), { recursive: true });
mkdirSync(output); // Never overwrite an existing extension.
for (const file of [
  "scripts/pi-cpa-sync.js", "lib/host/discovery.js", "lib/host/config.js",
  "lib/host/routes.js", "lib/host/models.js", "lib/media/classify.js", "LICENSE",
]) {
  mkdirSync(dirname(join(output, file)), { recursive: true });
  copyFileSync(join(root, file), join(output, file));
}
// Catalog discovery needs only the classifier from the media barrel.
writeFileSync(join(output, "lib/media/index.js"), 'export { detectMediaKind } from "./classify.js";\n');
writeFileSync(join(output, "index.js"), 'export { default } from "./scripts/pi-cpa-sync.js";\n');
writeFileSync(join(output, "package.json"), JSON.stringify({
  name: "pi-cpa-sync", private: true, type: "module", pi: { extensions: ["./index.js"] },
}, null, 2) + "\n");
for (const lang of ["zh", "en"]) {
  const guide = readFileSync(join(root, "docs", lang, "pi-sync.md"), "utf8");
  const link = lang === "zh" ? "中文 | [English](./README.en.md)" : "[中文](./README.md) | English";
  writeFileSync(join(output, lang === "zh" ? "README.md" : "README.en.md"), guide.replace(/^.+/, link));
}
console.log(`Staged Pi extension in ${output}`);
