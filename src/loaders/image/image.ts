import type { Address, Diagnostic } from "../../shared/index.ts";
import type { Coverage } from "../coverage/coverage.ts";
import type { ElfDetails } from "../elf/details.ts";
import type { PeDetails } from "../pe/details.ts";
import type { CallingConvention } from "./callingConvention.ts";
import type { Choice } from "./choice.ts";
import type { CodeExtent, GuardedCode } from "./codeExtent.ts";
import type { Copy } from "./copy.ts";
import type { DebugSection } from "./debugSection.ts";
import type { FunctionHint } from "./functionHint.ts";
import type { Import } from "./import.ts";
import type { AddressRange, Mapping } from "./mapping.ts";
import type { Platform } from "./platform.ts";
import type { Pointer } from "./pointer.ts";
import type { Section } from "./section.ts";
import type { ImageSymbol } from "./symbol.ts";
import type { ThreadData, ThreadSlot } from "./threadData.ts";

/** What only one format has. */
export type FormatDetails = { format: "elf"; elf: ElfDetails } | { format: "pe"; pe: PeDetails };

/** null: the image is of another format. */
export const elfOf = ({ details }: Pick<Image, "details">): ElfDetails | null => (details.format === "elf" ? details.elf : null);
export const peOf = ({ details }: Pick<Image, "details">): PeDetails | null => (details.format === "pe" ? details.pe : null);

/** Nothing loads it, so it has all its libraries inside. */
export const isStatic = ({ details, type, entry, libraries, ownName }: Pick<Image, "details" | "type" | "entry" | "libraries" | "ownName">): boolean =>
  details.format === "elf" && type !== "object" && entry !== null && details.elf.interpreter === null && libraries.length === 0 && ownName === null;

/** One loaded binary, in the same shape for every format. */
export interface Image {
  platform: Platform;
  /** "object": the compiler wrote it for a linker, such as a .o or a .ko. gander gives its addresses. "core": the memory of a process that crashed. */
  type: "executable" | "shared" | "object" | "core";
  /** The name that other files use for it. */
  ownName: string | null;
  /** The names of the libraries that the system loads with it, in search order. */
  libraries: readonly string[];
  /** The same for the file and its debug information, and another one for each build. */
  buildId: string | null;
  entry: Address | null;
  /** The system never moves the image, so it can hold addresses that `pointers` does not have. */
  fixedAddress: boolean;
  mappings: readonly Mapping[];
  /** The parts that nobody can write after the system wrote the pointers there, although their mapping says so. */
  sealed: readonly AddressRange[];
  sections: readonly Section[];
  symbols: readonly ImageSymbol[];
  imports: readonly Import[];
  /** The slots of `imports` and `choices` that are variables of the program, as in `static void *(*get)(size_t) = malloc`. It can write another address there. */
  variableSlots: readonly Address[];
  functionHints: readonly FunctionHint[];
  codeExtents: readonly CodeExtent[];
  /** The functions that do not take their arguments as C does. */
  conventions: ReadonlyMap<Address, CallingConvention>;
  /** In the same function as its landing pad. */
  guardedCode: readonly GuardedCode[];
  /** The variables of the compiler that have the address of a function that handles exceptions, such as `DW.ref.__gxx_personality_v0`. */
  handlerSlots: readonly Address[];
  pointers: readonly Pointer[];
  choices: readonly Choice[];
  /** What runs before the program, or when the system loads the library, in order. */
  constructors: readonly Address[];
  copies: readonly Copy[];
  /** null: it has no thread variables. */
  threadData: ThreadData | null;
  threadSlots: readonly ThreadSlot[];
  /** What `readDebugInfo` reads. */
  debugSections: readonly DebugSection[];
  coverage: Coverage;
  diagnostics: readonly Diagnostic[];
  details: FormatDetails;
}
