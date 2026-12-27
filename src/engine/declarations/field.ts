import type { Member, RecordType } from "../../loaders/index.ts";
import type { Author } from "../edits/edit.ts";
import type { Edit } from "../edits/editFile.ts";
import type { OpenImage } from "../openImage.ts";
import { findTypes } from "../types/findTypes.ts";
import { sizeOf, shapeOf } from "../values/shape.ts";
import { placeOf, readSyntax, surroundingsOf, type SyntaxNode } from "./compiler.ts";
import { change, type Problem, textOf } from "./declare.ts";
import { writeTypes } from "./writeSource.ts";

/** What gander writes for bytes that nobody knows yet, with their offset: `char _8[8]`. */
const isUnknown = ({ name }: Member) => /^_[0-9a-f]+$/.test(name ?? "");
const unknown = (start: number, end: number) => (end > start ? `char _${start.toString(16)}[${end - start}]; ` : "");

/** A member, and where its text is: from the type to the end of the name, and the name alone. */
interface Field { member: Member; start: number; end: number; from: number; to: number; name: { from: number; to: number } }

const ONE_NAME = /^[A-Za-z_]\w*$/;
const PROBE = "gander_field";

/**
 * Says what a record that somebody declared in C has at an offset. `text`: a new name for the member, or a member such as `long used`
 * for bytes that nobody knows. The rest of the text of the user stays as it is.
 */
export async function setField(open: OpenImage, record: string, offset: number, text: string, author: Author): Promise<readonly Edit[] | Problem> {
  const { edits } = open;
  const known = findRecord(open, record);
  if (!known) return { problem: `no declaration has a struct ${record}` };
  const name = [...edits.types.keys()].find((each) => each.split(", ").some((part) => part.replace(/^(?:struct|union) /, "") === record));
  if (name === undefined) {
    if (known.size !== null) return { problem: `${record} is not declared in C but in ${known.declared?.file ?? "a header"}, and gander does not change it` };
    if (ONE_NAME.test(text)) return { problem: `say its type too, such as "long ${text}"` };
    return write(open, record, `${known.kind} ${record}`, `${known.kind} ${record} { ${unknown(0, offset)}${text}; }`, [], offset, author);
  }
  const { value } = edits.types.get(name)!;
  if (known.kind === "union") return { problem: `${record} is a union. Declare ${name} again` };
  const found = await readFields(open, record, name, known);
  if ("problem" in found) return found;
  const { fields, end } = found;
  const bytes = Buffer.from(value!);
  const replace = (from: number, to: number, by: string) => Buffer.concat([bytes.subarray(0, from), Buffer.from(by), bytes.subarray(to)]).toString();
  const at = fields.find((each) => each.start <= offset && offset < each.end);
  const others = fields.filter((each) => each !== at || !isUnknown(at.member)).map(({ member }) => member);

  if (at && !isUnknown(at.member)) {
    if (!ONE_NAME.test(text)) return { problem: `${record} already has ${at.member.name ?? "a member without a name"} there. Declare ${name} again to change its type` };
    if (at.member.name === null || at.member.bits) return { problem: `0x${offset.toString(16)} is in a member of ${record} without a name, or in several members of a few bits. Declare ${name} again` };
    return write(open, record, name, replace(at.name.from, at.name.to, text), others.filter((each) => each !== at.member), at.start, author);
  }
  if (ONE_NAME.test(text)) return { problem: `say its type too, such as "long ${text}"` };
  if (!at) {
    const next = fields.find(({ start }) => start > offset);
    const last = Math.max(0, ...fields.filter((each) => each.end <= offset).map((each) => each.end));
    const place = next?.from ?? end;
    return write(open, record, name, replace(place, place, `${unknown(last, offset)}${text}; `), others, offset, author);
  }
  const size = await sizeOfMember(open, text);
  if (typeof size === "object") return size;
  if (offset + size > at.end) return { problem: `${text} has ${size} bytes, and only ${at.end - offset} are free there` };
  return write(open, record, name, replace(at.from, at.to, `${unknown(at.start, offset)}${text}; ${unknown(offset + size, at.end)}`.trimEnd().replace(/;$/, "")), others, offset, author);
}

const findRecord = ({ declarations: { types } }: OpenImage, record: string): RecordType | undefined => (types ? findTypes(types, record) : []).flatMap((type) => {
  const shape = type.kind === "alias" ? shapeOf(types!, type.of) : type;
  return shape?.kind === "struct" || shape?.kind === "union" ? [shape] : [];
})[0];

/** Keeps the new text of a record when its members did not move. */
function write(open: OpenImage, record: string, name: string, value: string, others: readonly Member[], offset: number, author: Author): Promise<readonly Edit[] | Problem> {
  return change(open, [{ ...author, kind: "type", name, value }], ({ types }) => {
    const members = findTypes(types, record).flatMap((type) => {
      const shape = type.kind === "alias" ? shapeOf(types, type.of) : type;
      return shape && "members" in shape ? shape.members : [];
    });
    const moved = others.find((other) => !members.some((each) => each.name === other.name && each.offset === other.offset));
    if (moved) return `${moved.name} would not stay at 0x${moved.offset.toString(16)}`;
    return members.some((each) => Number(each.offset) === offset && !isUnknown(each)) ? null : `it would not be at 0x${offset.toString(16)}, because of its alignment`;
  });
}

/** The members of a record, with their places in the text of its declaration. `end`: the last bracket. */
async function readFields(open: OpenImage, record: string, name: string, { members }: RecordType): Promise<{ fields: Field[]; end: number } | Problem> {
  const { edits, declarations } = open;
  const source = writeTypes(textOf(edits).types);
  const read = await readSyntax(source, surroundingsOf(open));
  if ("problem" in read) return read;
  const mark = `#line 1 "${name}"\n`;
  const start = Buffer.from(source).indexOf(mark) + Buffer.byteLength(mark);
  const isOwn = ({ loc, range }: SyntaxNode) => !placeOf(loc).includedFrom && (placeOf(range.begin).offset ?? -1) >= start;
  // `typedef struct { ... } conn` has a record without a name before the name.
  const node = read.nodes.find((each) => each.kind === "RecordDecl" && each.completeDefinition && isOwn(each) && (each.name ?? record) === record)!;
  const nodes = (node.inner ?? []).filter(({ kind }) => kind === "FieldDecl");
  if (nodes.length !== members.length) return { problem: `${record} has members that gander cannot find in its text. Declare ${name} again` };
  const offsetOf = (place: SyntaxNode["loc"]) => placeOf(place).offset! - start;
  const fields = nodes.map(({ loc, range }, i) => {
    const member = members[i]!;
    const from = offsetOf(loc);
    const first = Number(member.offset);
    const size = member.type === null ? 0 : sizeOf(declarations.types!, shapeOf(declarations.types!, member.type)) ?? 0;
    return { member, start: first, end: first + size, from: offsetOf(range.begin), to: offsetOf(range.end) + placeOf(range.end).tokLen!, name: { from, to: from + placeOf(loc).tokLen! } };
  });
  return { fields, end: offsetOf(node.range.end) };
}

/** The compiler knows the size of any member, such as `struct server *owner` or `char name[16]`. */
async function sizeOfMember(open: OpenImage, text: string): Promise<number | Problem> {
  const read = await readSyntax(`${writeTypes(textOf(open.edits).types)}\n#line 1 "member"\nenum { ${PROBE} = sizeof(struct { ${text}; }) };`, surroundingsOf(open));
  if ("problem" in read) return read;
  if (read.errors !== "") return { problem: read.errors };
  const valueIn = ({ value, inner = [] }: SyntaxNode): string | undefined => value ?? inner.map(valueIn).find((each) => each !== undefined);
  return Number(valueIn(read.nodes.at(-1)!));
}
