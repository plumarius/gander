import { splitOperands } from "../../decoder/index.ts";
import type { DataLine, Engine, EngineEvent, FramePage, FrameRow, FunctionFilter, FunctionListing, FunctionRow, ListingLine, Place, Target, UnplacedEdit, UseRow, ValuePage, ValueRow } from "../../engine/index.ts";
import type { Address } from "../../shared/index.ts";
import { Editor } from "../edit/editor.ts";
import type { OmniboxStart } from "../omnibox/FindBox.tsx";
import type { FileState } from "./fileState.ts";
import type { Layout, Panel, RightPanel } from "./layout.ts";
import type { Project } from "./project.ts";
import { listingOf } from "./listingOf.ts";
import { BY_ADDRESS, BY_LINE, ScrollList } from "./scrollList.ts";

export type PlaceOf<Kind extends Place["kind"]> = Extract<Place, { kind: Kind }>;

/** The address, 16 bytes in hexadecimal and as text, and some room for names. */
const WIDTH_FOR_16 = 84;
/** The columns before the text of a value, and one after it. */
const WIDTH_BEFORE_VALUE = 16;

const FILTERS: readonly FunctionFilter[] = ["all", "unmarked", "suspicious", "reviewed"];

/** One file on the screen: a function or data in the centre, and the panel that gets the keys. */
export class Workspace {
  file: FileState = { kind: "opening" };
  panel: Panel = "main";
  functionsShown = true;
  /** Which functions the list has. */
  filter: FunctionFilter = "all";
  /** What the panel at the right has, and if it is on the screen. null: only when the screen is wide enough. */
  right: RightPanel = "uses";
  usesShown: boolean | null = null;
  /** null: it is not open. */
  omnibox: OmniboxStart | null = null;
  /** The edits of the version before that need the user, since the last comparison. */
  unplaced: readonly UnplacedEdit[] = [];
  /** The register to show in all the instructions, as `splitOperands` calls it. */
  register: string | null = null;
  readonly engine: Engine;
  readonly functions: ScrollList<FunctionRow, Address>;
  readonly listing: ScrollList<ListingLine, Address, FunctionListing>;
  readonly data: ScrollList<DataLine, Address>;
  readonly value: ScrollList<ValueRow, number, ValuePage>;
  /** What is in the centre: where the user went last. `here` also knows where the cursor moved to. */
  current: Place | null = null;
  /** What uses the thing in the centre. */
  readonly uses: ScrollList<UseRow, Address>;
  /** The places of the stack that the function in the centre uses. */
  readonly frame: ScrollList<FrameRow, number, FramePage>;
  /** Names, comments and marks. */
  readonly editor = new Editor(this);
  /** Ends when the analysis does. */
  readonly analyzed: Promise<void>;
  private readonly endAnalysis: () => void;
  /** Where to go when the engine finds it. null: nowhere, or to the start when the file opens. */
  private openAt: Address | null = null;
  private layout: Layout = { functions: 0, main: 0, uses: 0, side: 0 };
  constructor(readonly project: Project, readonly path: string, start: (onEvent: (event: EngineEvent) => void) => Engine) {
    ({ promise: this.analyzed, resolve: this.endAnalysis } = Promise.withResolvers<void>());
    this.engine = start((event) => this.handle(event));
    this.functions = new ScrollList(BY_ADDRESS, (around, margin) => this.engine.functions(this.filter, around, margin), () => this.changed());
    this.listing = listingOf(this, () => this.changed());
    this.data = new ScrollList(BY_ADDRESS, (at, margin) => this.engine.data(this.current!.at, at, margin, this.bytesPerRow), () => this.changed());
    this.value = new ScrollList(BY_LINE, async (around, margin) => {
      const { variable, opened } = this.current as PlaceOf<"value">;
      const question = { variable, opened, around, margin, columns: this.layout.main - WIDTH_BEFORE_VALUE };
      const { runner } = this.project;
      const now = runner.isStoppedIn(this) ? this.engine.runValue(question) : runner.isStoppedNear(this) ? this.engine.libraryValue(runner.stops, question) : null;
      return (await now) ?? this.engine.value(question);
    }, () => this.changed());
    this.uses = new ScrollList(BY_ADDRESS, (at, margin) => this.engine.uses(this.current!, at, margin), () => this.changed());
    this.frame = new ScrollList(BY_LINE, async () => (this.current?.kind === "code" ? this.engine.frame(this.current.function) : { first: 0, total: 0, rows: [], isTooLarge: false }), () => this.changed());
  }

  /** Changes what this object shows, and draws it. */
  update(change: Partial<Pick<Workspace, "panel" | "functionsShown" | "usesShown" | "omnibox" | "register">>): void {
    Object.assign(this, change);
    this.changed();
  }

  /** Loads all the rows again, after an edit. */
  reload(): void {
    void this.functions.refresh();
    if (this.current) void this.mainList.refresh();
    if (this.current && this.layout.uses > 0) void this[this.right].refresh();
    void this.project.stacks.refresh(this);
    void this.project.runner.refresh(this);
  }

  /** The code of the file runs, stopped or ended, so the variable on the screen can have another value. */
  refreshValue(): void {
    if (this.current?.kind === "value") void this.value.refresh();
  }

  /** The list that gets the keys. */
  get activeList() {
    return { functions: this.functions, main: this.mainList, memory: this.project.runner.memory.list, uses: this.uses, frame: this.frame }[this.panel];
  }

  private get mainList() {
    return { code: this.listing, value: this.value, data: this.data }[this.current?.kind ?? "code"];
  }

  /** The place that is selected now. */
  get here(): Place | null {
    const { current } = this;
    if (!current || this.mainList.moving) return current;
    if (current.kind === "code") return { ...current, at: this.listing.cursor };
    if (current.kind === "value") return { ...current, line: this.value.cursor, at: this.value.selected?.address ?? current.at };
    const rowOf = (at: Address) => at / BigInt(this.bytesPerRow);
    // The place is in the selected row, unless the user moved to another one.
    return rowOf(current.at) === rowOf(this.data.cursor) ? current : { kind: "data", at: this.data.cursor, size: 1 };
  }

  /** For the data. */
  get bytesPerRow(): number {
    return this.layout.main >= WIDTH_FOR_16 ? 16 : 8;
  }

  setLayout(layout: Layout): void {
    const { here, layout: before } = this;
    this.layout = layout;
    // The width changes what is in each row of data and of a value.
    if (here && here.kind !== "code" && layout.main !== before.main) this.load(here);
    if (before.uses === 0) this.loadRight();
  }

  /** Shows the uses or the stack and goes there, or hides them when the user is already there. */
  toggleRight(right: RightPanel): void {
    const usesShown = this.layout.uses === 0 || this.panel !== right;
    this.right = right;
    this.update({ usesShown, panel: usesShown ? right : "main" });
    this.loadRight();
  }

  nextFilter(): void {
    this.filter = FILTERS[(FILTERS.indexOf(this.filter) + 1) % FILTERS.length]!;
    this.update({ functionsShown: true });
    void this.functions.show(this.functions.cursor);
  }

  /** Goes to the next panel that is on the screen. */
  nextPanel(): void {
    const panels = (["functions", "main", "memory", this.right] as const).filter((panel) => (panel === "memory" ? this.project.runner.memory.at !== null : this.layout[panel === "frame" ? "uses" : panel] > 0));
    this.update({ panel: panels[(panels.indexOf(this.panel) + 1) % panels.length] });
  }

  /** Goes to a place, and remembers this one for `back`. An import can be in another file. */
  open(target: Target): void {
    if (target.kind === "import") return void this.project.libraries.followImport(this, target.import);
    this.project.leave();
    this.show(target);
  }

  /** Shows an address: now, when the file opens, or when the analysis finds its function. */
  goTo(at: Address): void {
    this.openAt = at;
    if (this.file.kind === "open") void this.arrive(at);
  }

  /** Follows a function that runs. Its steps are not places to go back to. */
  async showRunning(at: Address): Promise<void> {
    const place = this.file.kind === "open" ? await this.engine.locate(at) : null;
    if (place?.kind !== "code") return this.goTo(at); // the analysis has not found the function yet
    if (this.current?.kind === "code" && this.current.function === place.function) await this.listing.show(at);
    else this.show(place);
  }

  openStart(): void {
    if (this.file.kind === "open" && this.file.start) this.open(this.file.start);
  }

  /** Opens or closes the selected value when it has parts. In another row, goes to what it refers to. */
  follow(): void {
    if (this.panel === "memory") return this.project.runner.memory.followRow();
    if (this.panel === "frame") return this.showNextUse();
    const parts = this.panel === "main" && this.current?.kind === "value" ? this.value.selected?.parts : null;
    if (parts) return this.toggle(parts);
    const target = this.selectedTarget();
    if (target) return this.open(target);
    const inRun = this.panel === "main" && this.current?.kind === "value" ? this.value.selected?.text.find(({ inRun }) => inRun)?.inRun : null;
    if (inRun) void this.project.runner.memory.follow(inRun);
  }

  /** To the next instruction with the selected place of the stack, and then to the first one again. */
  private showNextUse(): void {
    const uses = this.frame.selected?.uses ?? [];
    if (uses.length > 0) void this.listing.show(uses.find((at) => at > this.listing.cursor) ?? uses[0]!);
  }

  /** Goes from code or a value to its bytes, which are the ones in memory while it runs, or from bytes to the code or the value that has them. */
  async switchView(): Promise<void> {
    if (!this.here) return;
    const { kind, at } = this.here;
    if (kind !== "data" && (await this.project.runner.memory.openPlace({ path: this.path, address: at }))) return;
    if (kind === "code") {
      const row = this.listing.selected;
      return this.open({ kind: "data", at, size: row?.kind === "instruction" ? row.bytes.length : row?.kind === "gap" ? row.size : 1 });
    }
    if (kind === "value") return this.open({ kind: "data", at, size: this.value.selected?.size ?? 1 });
    const place = await this.engine.locate(at);
    if (place && place.kind !== "data") this.open(place);
  }

  /** Opens or closes the parts of a value. */
  toggle({ path, firstLine }: NonNullable<ValueRow["parts"]>): void {
    if (this.current?.kind !== "value") return;
    const { opened } = this.current;
    this.current = { ...this.current, opened: opened.includes(path) ? opened.filter((other) => other !== path) : [...opened, path] };
    this.panel = "main";
    void this.value.show(firstLine);
  }

  /** Selects one byte of the data. */
  selectByte(at: Address): void {
    this.current = { kind: "data", at, size: 1 };
    this.panel = "main";
    this.data.select(at);
    this.loadRight();
  }

  /** Highlights each register of the selected instruction in turn, and then none. */
  highlightNextRegister(): void {
    const { selected } = this.listing;
    if (selected?.kind !== "instruction") return;
    const registers = splitOperands(selected.text.operands).flatMap((part) => (part.kind === "register" ? part.register : []));
    const next = registers.lastIndexOf(this.register ?? "") + 1;
    this.update({ register: registers[next] ?? null });
  }

  private selectedTarget(): Target | null {
    if (this.panel === "functions") {
      const start = this.functions.selected?.address;
      return start === undefined ? null : { kind: "code", function: start, at: start };
    }
    if (this.panel === "uses") return this.uses.selected?.goesTo ?? null;
    if (this.current?.kind === "value") return this.value.selected?.text.find(({ goesTo }) => goesTo)?.goesTo ?? null;
    if (this.current?.kind === "data") return this.data.selected?.pointers.find(({ goesTo }) => goesTo)?.goesTo ?? null;
    return this.listing.selected?.goesTo ?? null;
  }

  show(place: Place): void {
    this.openAt = null;
    this.panel = "main";
    this.load(place);
    this.loadRight();
    if (place.kind === "code") void this.functions.show(place.function);
  }

  private async arrive(at: Address): Promise<void> {
    const { place, canChange } = await this.engine.findPlace(at);
    if (place && !canChange && this.openAt === at) this.show(place);
  }

  private loadRight(): void {
    if (this.current && this.layout.uses > 0) void this[this.right].toStart();
  }

  private load(place: Place): void {
    this.current = place;
    if (place.kind === "code") void this.listing.show(place.at);
    if (place.kind === "value") void this.value.show(place.line);
    if (place.kind === "data") void this.data.show(place.at);
  }

  private handle(event: EngineEvent): void {
    switch (event.kind) {
      case "failed": this.file = event; break;
      case "opened":
        this.file = { ...event, kind: "open", progress: { functions: 0, done: false } };
        if (this.openAt !== null) void this.arrive(this.openAt);
        else if (event.start) this.show(event.start);
        this.project.fileOpened(this, event);
        void this.project.runner.variables.refresh(); // the selected call can be in this file
        break;
      case "edited": return this.reload();
      case "analyzesAgain": return this.editor.say("Analyzing again, with the corrections of now");
      case "corrected": return void this.editor.showCorrected(event);
      case "declarationsFailed": return this.editor.say(`The declarations do not compile: ${event.problem}`);
      case "asksRun": return void this.project.runner.askFor(this, event.id, event.question);
      case "preparesRun": this.project.runner.preparing = event.text; break;
      case "progress":
        if (this.file.kind === "open") this.file.progress = event.progress;
        if (this.openAt !== null) void this.arrive(this.openAt);
        void this.functions.refresh();
        if (this.current) void this.mainList.refresh();
        // Only at the end, because in a large program it takes the time of many steps of the analysis.
        if (this.current && this.layout.uses > 0 && event.progress.done) void this[this.right].refresh();
        if (event.progress.done) {
          this.endAnalysis();
          this.project.stacks.analysisEnded(this);
        }
        break;
    }
    this.changed();
  }

  private changed(): void {
    if (this.project.active === this) this.project.changed();
  }
}
