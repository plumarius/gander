import { numberReference } from "../discovery/numberReference.ts";
import type { OpenImage } from "../openImage.ts";
import { type Node, plainValues } from "./node.ts";
import type { History, ValueFlow } from "./valueFlow.ts";

/** Which values are plain numbers. */
export class Numbers {
  constructor(private readonly open: OpenImage, private readonly flow: ValueFlow, private readonly history: History) {}

  /** The number that an instruction puts in a register, as `mov esi, 1` and `xor eax, eax` do. */
  of(node: Node): bigint | null {
    const made = this.history.madeBy.get(node);
    const { operation } = (made && this.flow.steps.get(made)!.instruction) ?? {};
    if (operation?.kind === "address" && operation.of.base === null && operation.of.index === null) {
      if (node.source.kind === "unknown") return operation.of.displacement;
      // `malloc(0x500000)`: a plain number can be inside of a large variable by chance.
      const { instruction } = this.flow.steps.get(made!)!;
      return instruction.memory === null && numberReference(instruction, this.open.code, this.open.memory) === null ? operation.of.displacement : null;
    }
    // The code can give the address of a place on the stack to other code, so what is there later can be something else.
    return made && node.source.kind === "number" ? node.source.value : null;
  }

  /** The number of an argument on the stack. The paths to the call can write the same one in different places. */
  onStack(node: Node): bigint | null {
    const [first, ...others] = (plainValues(node) ?? []).map((value) => (value.source.kind === "number" ? value.source.value : this.of(value)));
    return first !== undefined && others.every((other) => other === first) ? first : null;
  }
}
