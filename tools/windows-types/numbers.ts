/** Makes the names of the functions that programs import by their number: `bun tools/windows-types/numbers.ts src/loaders/pe/numberedNames.json`. They come from pefile. */
export {};
const COMMIT = "0ff41fabc7b774e7747fc79b4db3e933a9bda782";
const LIBRARIES = ["oleaut32", "ws2_32", "wsock32"];

const all = await Promise.all(LIBRARIES.map(async (library) => {
  const response = await fetch(`https://raw.githubusercontent.com/erocarrera/pefile/${COMMIT}/ordlookup/${library}.py`);
  if (!response.ok) throw new Error(`${library}: ${response.status}`);
  const names = [...(await response.text()).matchAll(/^\s*(\d+): b"(\w+)",$/gm)].map(([, number, name]) => [number, name]);
  return [`${library}.dll`, Object.fromEntries(names)];
}));
await Bun.write(process.argv[2]!, `${JSON.stringify(Object.fromEntries(all), null, 1)}\n`);
