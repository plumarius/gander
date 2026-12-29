/** Makes the names of the functions that programs import by their number: `bun tools/windows-types/numbers.ts src/loaders/pe/numberedNames.json`. They come from pefile. */
export {};
const COMMIT = "0ff41fabc7b774e7747fc79b4db3e933a9bda782";
/** pefile has two tables of a library, from different versions of Windows. A number with another name in the other one can change again. */
const LIBRARIES = [["oleaut32", "imphash_oleaut32"], ["ws2_32", "imphash_ws2_32"], ["wsock32", "imphash_ws2_32"]] as const;

const all = await Promise.all(LIBRARIES.map(async (tables) => {
  const [names, others] = await Promise.all(tables.map(read));
  return [`${tables[0]}.dll`, Object.fromEntries([...names!].filter(([number, name]) => others!.get(number) === name))];
}));
await Bun.write(process.argv[2]!, `${JSON.stringify(Object.fromEntries(all), null, 1)}\n`);

async function read(library: string): Promise<Map<string, string>> {
  const response = await fetch(`https://raw.githubusercontent.com/erocarrera/pefile/${COMMIT}/ordlookup/${library}.py`);
  if (!response.ok) throw new Error(`${library}: ${response.status}`);
  return new Map([...(await response.text()).matchAll(/^\s*(\d+): b"(\w+)",$/gm)].map(([, number, name]) => [number!, name!]));
}
