import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("gander never runs code of the current folder, which can have files that nobody trusts", async () => {
  await using made = await mkdtempDisposable(join(tmpdir(), "gander-start-"));
  const folder = await realpath(made.path);
  const ran = join(folder, "ran");
  const code = `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "");`;
  await mkdir(join(folder, "bad"));
  await writeFile(join(folder, "bunfig.toml"), 'preload = ["./bad/preload.ts"]');
  await writeFile(join(folder, "bad/preload.ts"), code);
  await writeFile(join(folder, "tsconfig.json"), JSON.stringify({ compilerOptions: { jsx: "react-jsx", jsxImportSource: join(folder, "bad") } }));
  for (const name of ["jsx-runtime.js", "jsx-dev-runtime.js"]) await writeFile(join(folder, "bad", name), `${code} exports.jsx = exports.jsxs = exports.jsxDEV = () => null;`);
  await symlink(join(import.meta.dir, "gander.sh"), join(folder, "gander")); // as `bun link` does

  let text = "";
  const shown = Promise.withResolvers<void>();
  const gander = Bun.spawn([join(folder, "gander"), join(import.meta.dir, "../../tests/fixtures/elf/hello")], { // the screen, because only it has JSX
    cwd: folder, env: { ...process.env, NODE_ENV: undefined, TERM: "xterm-256color", XDG_DATA_HOME: folder, XDG_CACHE_HOME: folder },
    terminal: { cols: 100, rows: 20, data(_, bytes) {
      text += Buffer.from(bytes).toString("latin1");
      if (text.includes("sub_1001660")) shown.resolve();
    } },
  });
  await Promise.race([shown.promise, gander.exited]);
  gander.kill();
  await gander.exited;
  expect(existsSync(ran)).toBe(false);
  expect(text).toContain("sub_1001660");
}, 180_000);
