import { type Decoder, openDecoder } from "../../../decoder/index.ts";
import { CallFrames, type CoreModule, type Image, type ImageSymbol, loadImage, type Module, readLoadedFile, type UnwindInfo } from "../../../loaders/index.ts";
import { type Address, address } from "../../../shared/index.ts";
import { choicesOf } from "../../choicesOf.ts";
import { Memory } from "../../memory.ts";
import type { Location } from "../../project/linkScope.ts";
import type { MemorySource } from "../../run/pageMemory.ts";

/** Second names of functions of C that have a better known one, such as `sinf64` for `sin`. */
const OTHER_NAME = /^_|_l$|f\d+x?$|^(?:bcmp|index|rindex)$/;
let decoder: Promise<Decoder> | undefined;

/** The file of a module, with what the calls in it need. */
export class ModuleFile {
  private loaded: Memory | undefined;
  private chosen: ReadonlyMap<Address, readonly string[]> | undefined;

  private constructor(private readonly decoder: Decoder, readonly path: string, readonly unwindInfo: UnwindInfo, private readonly image: Image, readonly start: Address, private readonly bytes: Uint8Array) {}

  /** null: gander cannot read the file. */
  static async read(path: string): Promise<ModuleFile | null> {
    const bytes = await Bun.file(path).bytes();
    const loaded = loadImage(bytes);
    const first = loaded.kind === "loaded" ? loaded.image.mappings[0] : undefined;
    return loaded.kind === "loaded" && first ? new ModuleFile(await (decoder ??= openDecoder()), path, CallFrames.read(bytes), loaded.image, first.address, bytes) : null;
  }

  /** The bytes of a page of the memory that has the file, with zeros after its end. null: the file ends before. */
  page(offset: bigint, size: number): Uint8Array | null {
    if (offset >= this.bytes.length) return null;
    const page = new Uint8Array(size);
    page.set(this.bytes.subarray(Number(offset), Number(offset) + size));
    return page;
  }

  /** The code and the variables that it has when the system loads it. */
  private get memory(): Memory {
    return (this.loaded ??= new Memory(this.image, this.bytes));
  }

  get symbols(): readonly ImageSymbol[] {
    return this.image.symbols;
  }

  /** The variables that other files can use. */
  get sharedVariables(): ImageSymbol[] {
    return sharedVariablesOf(this.image);
  }

  /** The function that other files get for a name. `wanted`: the version that the other file asks for, such as `GLIBC_2.2.5`. null: the one that new programs get. */
  functionNamed(name: string, wanted: string | null = null): ImageSymbol | null {
    const found = this.image.symbols.filter((symbol) => (symbol.name === name || symbol.sourceName === name) && symbol.address !== 0n && (symbol.kind === "function" || symbol.kind === "resolver"));
    return found.find(({ version }) => wanted !== null && version?.name === wanted) ?? found.find(({ version }) => version?.isDefault) ?? found.find(({ table }) => table === "dynamic") ?? found[0] ?? null;
  }

  /** All the places where the code of a function can start: one of IFUNC has many. */
  startsOf({ kind, address: at }: ImageSymbol): Address[] {
    return kind === "resolver" ? choicesOf(this.decoder, this.memory, at) : [at];
  }

  /** The function that has an address of the file. */
  symbolAt(at: bigint): Pick<ImageSymbol, "sourceName" | "address"> | null {
    const symbol = this.image.symbols.find(({ kind, address, size }) => kind !== "data" && at >= address && at < address + size);
    if (symbol) return symbol;
    const start = this.unwindInfo.entryAt(at)?.start;
    const sourceName = start === undefined ? undefined : this.usersOf(start)?.join("/");
    return start === undefined || sourceName === undefined ? null : { sourceName, address: start };
  }

  /** The functions that run with the code of a version that a resolver can choose, as `memcpy` and `memmove`. null: no resolver chooses it. */
  usersOf(version: Address): readonly string[] | null {
    return (this.chosen ??= this.nameChosen()).get(version) ?? null;
  }

  /** The names of the functions that only a resolver has, as the fast `memcpy` of a libc without symbols. */
  private nameChosen(): Map<Address, readonly string[]> {
    const names = new Map<Address, Set<string>>();
    for (const symbol of this.image.symbols) {
      if (symbol.kind !== "resolver" || symbol.address === 0n || OTHER_NAME.test(symbol.name.replace(/@.*/, ""))) continue;
      for (const at of this.startsOf(symbol)) names.set(at, (names.get(at) ?? new Set()).add(symbol.sourceName.replace(/@.*/, "")));
    }
    return new Map([...names].map(([at, found]) => [at, [...found].sort()]));
  }
}

export const sharedVariablesOf = ({ symbols }: Image): ImageSymbol[] => symbols.filter(({ kind, table, size }) => kind === "data" && table === "dynamic" && size > 0n);

/** The rules of a module, and the address of its start in them. */
interface Rules { unwindInfo: UnwindInfo; start: bigint }

const PAGE = 0x1000;
/** Libc has 160 KB of rules, and OpenSSL 600 KB. With more, a slow network would make the user wait for too long. */
const MAX_RULES = 4n * 2n ** 20n;

/** Finds the file of a module, or gives null when it is not there. */
export type FindFile = (module: Module) => Promise<string | null>;

/** The files of the modules of a process. It reads each one only once. */
export class ModuleFiles {
  private readonly files = new Map<string, Promise<ModuleFile | null>>();
  private readonly known = new Map<CoreModule, ModuleFile | null>();
  /** Those that came from the memory of the process, because there is no file. */
  private readonly loaded = new Map<CoreModule, Rules | null>();
  private readonly missing = new Set<CoreModule>();

  constructor(private readonly findFile: FindFile) {}

  /** Looks for the files of all the modules, because only the rules of one say which one is next in a stack. */
  async load(modules: readonly CoreModule[]): Promise<void> {
    await Promise.all(modules.map(async (module) => {
      const key = keyOf(module);
      if (!this.files.has(key)) this.files.set(key, this.read(module));
      this.known.set(module, await this.files.get(key)!);
    }));
  }

  /** Looks again for the file of a module, because now there is one. */
  async loadAgain(module: CoreModule): Promise<void> {
    this.files.delete(keyOf(module));
    await this.load([module]);
  }

  /** null: it is not there, or `load` did not look for it. */
  of(module: CoreModule): ModuleFile | null {
    return this.known.get(module) ?? null;
  }

  /** The rules to go up the stack from the code of a module. */
  rulesOf(module: CoreModule): Rules | null {
    const file = this.of(module) ?? this.loaded.get(module) ?? null;
    if (!file && !this.loaded.has(module)) this.missing.add(module);
    return file;
  }

  /** Gets the rules that `rulesOf` did not have from the memory of the process. false: nobody asked for others. */
  async loadMissing(source: MemorySource): Promise<boolean> {
    const modules = [...this.missing];
    this.missing.clear();
    await Promise.all(modules.map(async (module) => this.loaded.set(module, await readRules(source, module))));
    return modules.length > 0;
  }

  /** The place in the file of an address in the memory of the process. */
  locate(module: CoreModule, at: bigint): Location | null {
    const file = this.of(module);
    return file && { path: file.path, address: address(at - module.start + file.start) };
  }

  private async read({ path, buildId }: CoreModule): Promise<ModuleFile | null> {
    const found = await this.findFile({ path, buildId, offset: null });
    return found === null ? null : ModuleFile.read(found);
  }
}

const keyOf = ({ path, buildId }: CoreModule) => `${path} ${buildId}`;

async function readRules(source: MemorySource, { start }: CoreModule): Promise<Rules | null> {
  const page = await source.read(address(start), PAGE);
  const place = page && readLoadedFile(page)?.callFrames;
  if (!place || place.size > MAX_RULES) return null;
  const part = await source.read(address(start + place.from), Number(place.size));
  return part && { unwindInfo: CallFrames.readLoaded(page, place.offset, part), start: 0n };
}
