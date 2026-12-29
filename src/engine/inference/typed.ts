import type { Member, RecordType, TypeId, TypeTable } from "../../loaders/index.ts";
import { typeText } from "../types/typeText.ts";
import { shapeOf, sizeOf, type Shape } from "../values/shape.ts";

/** A type, and the table that it is in: the one of the program or the one of libc. */
export interface Typed { types: TypeTable; id: TypeId }

/** Real types are made of a few others. A damaged file can have one that is made of itself. */
export const MAX_DEPTH = 20;

export const shapeOfTyped = ({ types, id }: Typed): Shape => shapeOf(types, id);
export const isRecord = (shape: Shape): shape is RecordType => shape?.kind === "struct" || shape?.kind === "class" || shape?.kind === "union";
export const textOf = ({ types, id }: Typed): string => typeText(types, id);

/** Without `const` and the other names of the type. */
export function nameOfType(typed: Typed): string {
  const shape = shapeOfTyped(typed);
  return (shape && "name" in shape ? shape.name : null) ?? textOf(typed);
}

/** What a pointer points to. null: it is not a pointer, or it does not say to what, as in `void *` and `Shape *` in a name, which only has the name of the class. */
export function pointedBy(pointer: Typed): Typed | null {
  const shape = shapeOfTyped(pointer);
  if (shape?.kind !== "pointer" || shape.of === null) return null;
  const target: Typed = { types: pointer.types, id: shape.of };
  const { kind = "other" } = shapeOfTyped(target) ?? {};
  return kind === "other" ? null : target;
}

export const sizeOfTyped = (typed: Typed): number | null => sizeOf(typed.types, shapeOfTyped(typed));

export interface Part {
  /** From the start of the type, as in `.next` or `[2].name`. "" is all of it. */
  path: string;
  type: Typed;
  /** The record that has it directly. null: it is in none. */
  field: Field | null;
  /** A union has other types at the same place, and nothing says which one it is now. */
  isOneOfSeveral?: true;
}

/** `offset`: from the start of the record, as the code uses it. `name`: null when the record says nothing about it. */
export interface Field { record: Typed; offset: number; name: string | null }

/** What code uses at an offset: a number of bytes, or the address of something, which is the largest thing that starts there. */
export type Width = number | "address";

/** The part of a type that code uses at an offset. null: the type has nothing there. */
export function partAt(type: Typed, offset: number, width: Width, depth = 0): Part | null {
  const shape = shapeOfTyped(type);
  const size = sizeOfTyped(type);
  if (offset === 0 && width === "address") return { path: "", type, field: null };
  if (size === null || offset < 0 || offset + (width === "address" ? 1 : width) > size || depth > MAX_DEPTH) return null;
  const { types } = type;
  const inside = (path: string, id: TypeId | null, start: number): Part | null => {
    const part = id === null ? null : partAt({ types, id }, offset - start, width, depth + 1);
    return part && { ...part, path: path + part.path };
  };
  if (isRecord(shape)) {
    const parts = shape.members.flatMap((member) => {
      if (member.kind === "virtualBase" || member.bits || Number(member.offset) > offset) return [];
      const part = inside(nameOf(member), member.type, Number(member.offset));
      return part ? { ...part, field: part.field ?? { record: type, offset, name: member.name } } : [];
    });
    // In a union, the member with the size that the code uses is the best one.
    const best = parts.filter((part) => sizeOfTyped(part.type) === width);
    const [first, ...others] = best.length > 0 ? best : parts;
    if (first && shape.kind === "union" && others.some((other) => textOf(other.type) !== textOf(first.type))) return { ...first, isOneOfSeveral: true };
    return first ?? { path: "", type, field: { record: type, offset, name: null } };
  }
  if (shape?.kind === "array" && shape.counts.length === 1) {
    const elementSize = shape.of === null ? null : sizeOf(types, shapeOf(types, shape.of));
    if (!elementSize) return null;
    const index = Math.floor(offset / elementSize);
    return inside(`[${index}]`, shape.of, index * elementSize) ?? { path: "", type, field: null };
  }
  return offset === 0 ? { path: "", type, field: null } : null;
}

/** The type has another one at an offset, also deep inside, as the third `queue` of `struct vm { long pc; queue queues[4]; }`. */
export function hasTypeAt(type: Typed, offset: number, name: string, depth = 0): boolean {
  if (offset === 0 && depth > 0 && nameOfType(type) === name) return true;
  const shape = shapeOfTyped(type);
  const size = sizeOfTyped(type);
  if (size === null || offset < 0 || offset >= size || depth > MAX_DEPTH) return false;
  const isIn = (id: TypeId | null, start: number) => id !== null && hasTypeAt({ types: type.types, id }, offset - start, name, depth + 1);
  if (isRecord(shape)) return shape.members.some((member) => member.kind !== "virtualBase" && !member.bits && isIn(member.type, Number(member.offset)));
  if (shape?.kind !== "array" || shape.counts.length !== 1 || shape.of === null) return false;
  const elementSize = sizeOf(type.types, shapeOf(type.types, shape.of));
  return Boolean(elementSize) && isIn(shape.of, Math.floor(offset / elementSize!) * elementSize!);
}

/** C++ uses the members of a base without its name, and C those of a member without one. */
const nameOf = ({ kind, name }: Member) => (kind === "base" || name === null ? "" : `.${name}`);
