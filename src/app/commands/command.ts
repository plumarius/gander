import type { Author, Edits, HeaderOptions, LinkScope, OpenImage } from "../../engine/index.ts";
import type { Image } from "../../loaders/index.ts";
import type { OptionName } from "../cli/options.ts";
import type { Report, Row, Rows } from "../output.ts";

/** How long something can run when the user does not say it. */
export const USUAL_SECONDS = 5;

/** A command that cannot answer, for example because a name does not exist. */
export interface Problem { problem: string }

interface Help {
  summary: string;
  /** What comes after the file, such as `<address> [name]` or `[text ...]`. gander checks how many words there are before it runs the command. */
  args?: string;
  /** The ones that only some commands have. Any other one is an error. */
  options?: readonly OptionName[];
  /** What it does with a folder of a project. "eachFile": the rows of all the files there. "uses": also what goes from one file to another. Without this, it is only about one file. */
  inProject?: "eachFile" | "uses";
}

/** A command that only needs what the loader reads, so it is fast on a large file. */
export interface ImageCommand extends Help { needs: "image"; run(image: Image, args: readonly string[]): Rows | Report }

/** `remove`: the user takes something away and does not write it. `libraries`: the files and folders where they can be. `headers`: how to read one. `own`: without what comes from known libraries. `analyzeAgain`: the file with the corrections of now. `openOther`: opens one more file. `output`: the file for the answer. */
export interface FileOptions { path: string; remove: boolean; libraries: readonly string[]; headers: HeaderOptions; own: boolean; output: string | null; analyzeAgain(): Promise<OpenImage>; openOther(path: string): Promise<OpenImage | Problem> }

/** A command that needs the functions of the file and its debug information. */
export interface CodeCommand extends Help { needs: "code"; run(opened: OpenImage, args: readonly string[], author: Author, options: FileOptions): Rows | Report | Problem | Promise<Rows | Report | Problem> }

/** `path`: the file as the user wrote it. `libraries`: the files and folders where they can be, and `chosenLibraries`, only those that the user wrote. `openLibrary`: opens one for its names, and `openOther`, one more file with all its functions. `seconds`: null when the user did not say it. `input`: the file for stdin. `files`: such as `notes.txt=./notes.txt`, for those that the function opens, and `gets`, such as `out.png=./out.png`, for those that it writes. `seeds`: files and folders with inputs. `results`: such as `getppid=5`, for functions and system calls that do not run. `settings`: such as `count=3`, for what is in the image. */
export interface RunOptions { path: string; libraries: readonly string[]; chosenLibraries: readonly string[]; openLibrary(path: string): Promise<OpenImage | Problem>; openOther(path: string): Promise<OpenImage | Problem>; seconds: number | null; input: string | null; files: readonly string[]; gets: readonly string[]; seeds: readonly string[]; results: readonly string[]; settings: readonly string[] }

/** A command that runs code of the file, in the emulator. */
export interface RunCommand extends Help { needs: "emulator"; run(opened: OpenImage, args: readonly string[], options: RunOptions): Promise<Report | Problem> }

/** `at`: where to stop. `condition`: such as `rdi=5`, for those stops. `reads`: such as `rsi:32`. `input`: the file for stdin. `variables`: such as `A=1`, for the environment of the program. `serve` and `send`: such as `80=answer.txt`. `isRoot`: the program is root in its container. `server`: another one than QEMU. `record`: the file for what the program did. `gets`: such as `/tmp/out=out.bin`, for the files that it writes. `output`: the file for all that it writes to its terminal. */
export interface ProcessOptions { at: readonly string[]; condition: string | null; reads: readonly string[]; stops: number; seconds: number; input: string | null; variables: readonly string[]; serve: readonly string[]; send: readonly string[]; isRoot: boolean; server: string | null; record: string | null; gets: readonly string[]; output: string | null }

/** A command that runs the whole program. */
export interface ProcessCommand extends Help { needs: "process"; run(opened: OpenImage, args: readonly string[], path: string, places: readonly string[], options: ProcessOptions): Promise<Row[] | Problem> }

/** A command that needs the libraries of the file. `short`: a path as the answers of a project write it. */
export interface LinkCommand extends Help { needs: "libraries"; run(image: Image, scope: LinkScope, short: (path: string) => string): Row[] }

/** A command that only needs what the user and agents wrote. */
export interface EditCommand extends Help { needs: "edits"; run(edits: Edits, author: Author): Row[] | Problem }

export type Command = ImageCommand | CodeCommand | RunCommand | ProcessCommand | LinkCommand | EditCommand;
