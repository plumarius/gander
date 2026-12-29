import { changesText } from "../corrections/compareAnalyses.ts";
import { keyOfCorrections } from "../corrections/corrections.ts";
import { loadDeclarations } from "../declarations/declare.ts";
import type { OpenImage } from "../openImage.ts";
import { spreadDeclarations } from "../spread/spread.ts";
import { type Analysis, type OpenFile, openFile } from "../storage/openFile.ts";
import { Links } from "./links.ts";
import type { Question, Start, Topic, WorkerMessage } from "./protocol.ts";
import { Running } from "./running.ts";
import { Session } from "./session.ts";

/** How long the analysis works before it looks for questions. A key must have its answer in 16 ms. */
const STEP_MS = 6;
const PROGRESS_MS = 200;
/** How often to look for the edits of other ganders. */
const EDITS_MS = 500;

/** After these, the types can be other ones. */
const CHANGE_DECLARATIONS: readonly Topic[] = ["declare", "include", "field", "rename", "undo", "redo"];

declare const self: Worker;
const send = (message: WorkerMessage) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<Start>) => {
  const early: MessageEvent<Question>[] = []; // the user can type before the file is open
  self.onmessage = (event: MessageEvent<Question>) => void early.push(event);
  const opened = await open(data);
  if ("problem" in opened) return send({ kind: "failed", problem: opened.problem });
  const { edits } = opened.image;
  const corrections = () => keyOfCorrections(edits.corrections);
  let analysis: Analysis = opened;
  let used = corrections();
  let isAnalyzing = true;
  const links = new Links(data.path);
  const session = new Session(opened.image, data.path, links);
  const running = new Running(opened.image, data.path, links, data.folders.cache, (id, question) => send({ kind: "asksRun", id, question }), (text) => send({ kind: "preparesRun", text }));
  const answerTo = async ({ data: { id, topic, ask } }: MessageEvent<Question>) => {
    const owner = (topic in running ? running : session) as unknown as Record<Topic, (...ask: unknown[]) => unknown>;
    const answer = await owner[topic](...ask);
    send({ kind: "answer", id, answer });
    if (CHANGE_DECLARATIONS.includes(topic)) await useDeclarations(analysis.image, session);
    await useCorrections();
  };
  /** Analyzes again until the answers are for the corrections of now. */
  const useCorrections = async () => {
    if (isAnalyzing) return;
    isAnalyzing = true;
    for (let wanted = corrections(); wanted !== used; wanted = corrections()) {
      send({ kind: "analyzesAgain" });
      const next = opened.openAgain();
      if (!(await doInSteps(next.image.functions.discover(), () => corrections() === wanted))) continue;
      const text = changesText(analysis.image, next.image);
      analysis = next;
      used = wanted;
      session.use(next.image);
      running.use(next.image);
      send({ kind: "corrected", functions: next.image.functions.count, text });
      await useDeclarations(next.image, session);
      await next.saveAnalysis();
    }
    isAnalyzing = false;
  };
  self.onmessage = answerTo;
  for (const event of early) void answerTo(event);
  send({ kind: "opened", hash: opened.hash, refusal: opened.image.edits.refusal, start: session.start(), diagnostics: opened.diagnostics });
  setInterval(() => {
    if (!edits.refresh()) return;
    session.refresh();
    send({ kind: "edited" });
    void useDeclarations(analysis.image, session).then(useCorrections);
  }, EDITS_MS);
  await useDeclarations(opened.image, session);
  await analyze(opened.image, session);
  await useDeclarations(opened.image, session); // now all the callers are known
  await opened.saveAnalysis(); // without it, the next time only takes longer
  isAnalyzing = false;
  await useCorrections(); // somebody can correct something before the first analysis ends
};

async function open({ path, folders, project }: Start): Promise<OpenFile | { problem: string }> {
  try {
    return await openFile(path, folders, project);
  } catch (error) {
    // The file cannot be read. Anything else is a bug and keeps its trace.
    if (!(error instanceof Error && "code" in error)) throw error;
    return { problem: error.message };
  }
}

/** Reads the declarations when they changed, and takes their types to the other functions when all of these are known. */
async function useDeclarations(image: OpenImage, session: Session): Promise<void> {
  const { declarations, functions } = image;
  const { source } = declarations;
  const failed = await loadDeclarations(image);
  if (failed) send({ kind: "declarationsFailed", ...failed });
  const canSpread = functions.result !== null && declarations.types !== null && declarations.spread === null;
  if (canSpread) await doInSteps(spreadDeclarations(image));
  if (!canSpread && declarations.source === source) return;
  session.refresh();
  send({ kind: "edited" });
}

/** Lets the questions in between the steps. Gives false when it stopped before the end, because nobody wants the result. */
async function doInSteps(work: Generator<void, void>, isWanted = () => true): Promise<boolean> {
  for (let done = false; !done;) {
    if (!isWanted()) return false;
    const start = performance.now();
    while (!done && performance.now() - start < STEP_MS) done = work.next().done ?? false;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return true;
}

async function analyze({ functions }: OpenImage, session: Session): Promise<void> {
  const discovery = functions.discover();
  let reported = performance.now();
  for (let done = false; !done;) {
    const start = performance.now();
    while (!done && performance.now() - start < STEP_MS) done = discovery.next().done ?? false;
    if (done || performance.now() - reported > PROGRESS_MS) {
      session.refresh();
      send({ kind: "progress", progress: { functions: functions.count, done } });
      reported = performance.now();
    }
    await new Promise((resolve) => setImmediate(resolve)); // lets the questions in
  }
}
