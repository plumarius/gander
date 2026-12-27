import type { Image } from "../../loaders/index.ts";
import type { Address } from "../../shared/index.ts";
import type { CodeShape } from "./codeShape.ts";

/**
 * `Feature_116888888__private_IsEnabledDeviceUsageNoInline` in C, and `?__private_IsEnabled@?$FeatureImpl@U__WilFeatureTraits_Feature_116888888@@@details@wil@@QEAA_NXZ` in C++.
 * Only the library uses the descriptor alone. It goes through the table of all, which starts at the descriptor of one of them.
 */
const NAME = /^(Feature_\w+?)__private_(?!descriptor|requiresFeatures)|U__WilFeatureTraits_(Feature_\w+)@/;

/**
 * The feature flags of the programs of Microsoft. An update often has the old code next to the new one, and a flag chooses one of them, so
 * the fix can be turned off. The library that reads them (WIL) puts their names in the symbols.
 */
export class FeatureFlags {
  /** The functions and the data of each flag. */
  private readonly byAddress = new Map<Address, string>();
  /** Without its PDB, a program does not say which flags it has. */
  readonly areKnown: boolean;

  constructor({ symbols }: Pick<Image, "symbols">) {
    this.areKnown = symbols.some(({ table }) => table === "static");
    for (const { name, address } of symbols) {
      const [, inC, inCpp] = NAME.exec(name) ?? [];
      const flag = inC ?? inCpp;
      if (flag !== undefined) this.byAddress.set(address, flag);
    }
  }

  /** The flag that this function or data is for. */
  at(address: Address): string | undefined {
    return this.byAddress.get(address);
  }

  /** The flags that a function looks at. The functions that read a flag have none. */
  usedBy(start: Address, { references }: CodeShape): Set<string> {
    return new Set(this.byAddress.has(start) ? [] : references.flatMap(({ to }) => this.byAddress.get(to) ?? []));
  }
}
