import { type Author, libraryPlaces, LinkScope, loadDeclarations, loadFile, type OpenFile, openFile, type Project, readEdits, shortPath, spreadDeclarations, userFolders } from "../engine/index.ts";
import type { Diagnostic } from "../shared/index.ts";
import type { Values } from "./cli/arguments.ts";
import { type Command, type Problem, USUAL_SECONDS } from "./commands/command.ts";
import type { Report, Rows } from "./output.ts";

/** Opens a file with its functions and what the user declared. */
async function openCode(path: string, project: Project | null, diagnostics: Diagnostic[]): Promise<OpenFile | Problem> {
  const file = await openFile(path, userFolders(), project);
  if ("problem" in file) return { problem: file.problem };
  for (const _ of file.image.functions.discover());
  const problem = await file.saveAnalysis();
  const undeclared = await loadDeclarations(file.image);
  for (const _ of spreadDeclarations(file.image));
  const { refusal } = file.image.edits;
  diagnostics.push(...(refusal === null ? [] : [{ part: path, problem: refusal }]), ...file.diagnostics, ...(problem ? [{ part: "cache", problem }] : []), ...(undeclared ? [{ part: "declarations", ...undeclared }] : []));
  return file;
}

const imageOf = (path: string, file: OpenFile | Problem) => ("problem" in file ? { problem: `${path}: ${file.problem}` } : file.image);

/** Reads what a command needs of a file, and runs it. */
export async function ask(command: Command, path: string, args: readonly string[], values: Values, project: Project | null, diagnostics: Diagnostic[]): Promise<Rows | Report | Problem> {
  const author: Author = { by: values.agent ? "agent" : "user", reason: values.reason ?? null };
  const libraries = [...(values.libraries ?? []), ...(project ? libraryPlaces(project) : [])];
  const seconds = values.seconds === undefined ? null : Number(values.seconds);
  if (command.needs === "edits") {
    const edits = await readEdits(path, userFolders(), project);
    if (edits.refusal !== null) diagnostics.push({ part: path, problem: edits.refusal });
    return command.run(edits, author);
  }
  if (command.needs === "image" || command.needs === "libraries") {
    const result = await loadFile(path, await Bun.file(path).bytes());
    if (result.kind === "unsupported") return { problem: result.reason };
    diagnostics.push(...result.image.diagnostics);
    if (command.needs === "image") return command.run(result.image, args);
    const scope = await LinkScope.open(path, libraries);
    return "problem" in scope ? scope : command.run(result.image, scope, (path) => (project ? shortPath(project.folder, path) : path));
  }
  const file = await openCode(path, project, diagnostics);
  if ("problem" in file) return file;
  const openOther = async (path: string) => imageOf(path, await openCode(path, project, diagnostics));
  switch (command.needs) {
    case "process": return command.run(file.image, args, path, libraries, {
      at: values.at ?? [], condition: values.if ?? null, reads: values.read ?? [], stops: Number(values.stops ?? 10), seconds: seconds ?? USUAL_SECONDS, input: values.stdin ?? null, variables: values.env ?? [],
      serve: values.serve ?? [], send: values.send ?? [], isRoot: values.root ?? false, server: values.debug ?? null, record: values.record ?? null, gets: values.get ?? [], output: values.output ?? null,
    });
    case "emulator": return command.run(file.image, args, {
      path, libraries, chosenLibraries: values.libraries ?? [], openOther, openLibrary: async (path) => imageOf(path, await openFile(path, userFolders(), project)), seconds, input: values.stdin ?? null, files: values.file ?? [], gets: values.get ?? [], seeds: values.seed ?? [], results: values.returns ?? [], settings: values.set ?? [],
    });
    case "code": {
      const analyzeAgain = async () => {
        const again = file.openAgain();
        for (const _ of again.image.functions.discover());
        const problem = await again.saveAnalysis();
        if (problem) diagnostics.push({ part: "cache", problem });
        return again.image;
      };
      const answer = await command.run(file.image, args, author, { path, analyzeAgain, openOther, remove: values.remove ?? false, libraries, own: values.own ?? false, output: values.output ?? null, headers: { folders: [...(values.headers ?? []), ...(project?.headers ?? [])], macros: [...(project?.macros ?? []), ...(values.define ?? [])] } });
      const problem = await file.saveTexts();
      if (problem) diagnostics.push({ part: "cache", problem });
      return answer;
    }
  }
}
