# Types come from constraints that only add information

Types are part of the model from the start. A call to `strlen(rbx)` adds the
constraint "`rbx` points to `char`". Our own solver keeps limits for each value,
and those limits only become more precise. It does not try alternatives and go
back. The result does not depend on the order of the work.

Each function is solved alone, or with its **Call group**, and publishes a
**Signature**. A generic function such as `memcpy` is applied anew at each call, so
that its callers do not mix their types.

## Considered options

- **Backtracking, as in Swift's solver**: can take very long on a large binary.
- **One solution for the whole binary**: a change anywhere affects everything.
- **angr's `typehoon`**, based on *Polymorphic Type Inference for Machine Code*:
  the closest existing work. We use it as a reference.

## Consequences

- Binaries contradict themselves, for example with casts and unions. A conflict is
  a normal result that the user can see. It is never an error.
- When sources disagree, the order is: user, debug information, type library or header,
  agent, inference. An observed run is evidence, but it does not prove the general case.
- Recursive types need a depth limit so that solving always ends.

## Between functions

A type that the user, an agent or a header of a library declared goes from one function to another, in `src/engine/spread/`. It goes in both
directions: a function learns from its callers, and a caller learns from what it calls.

```c
int parse(struct conn *c);          // declared
void loop(p) { fill(p); parse(p); } // p is a conn, because parse needs one
void fill(q) { ... }                // q is a conn too, because loop gives one
```

- **What the code needs** and **what the callers give** are two limits, as in *Polymorphic Type Inference for Machine
  Code*. A value that needs to be an `object` and a `client`, where a `client` starts with an `object`, is a `client`. A
  function that gets a `client` and an `other`, which both start with an `object`, gets an `object`.
- **When they cannot all be true, the value has no type**, and gander shows who disagrees: `first` gets a `conn` from `run`
  and a `server` from `main`. Nothing goes on from there. No type is better than a wrong one.
- **What one caller says is not true for the others.** The type of a result only goes to the callers when the function
  itself knows it. A function that gives back its parameter, as `memcpy` does, is applied anew at each call.
- **Only pointers to records go on.** Many functions take any `char *`, and it says little.
- **A register is an argument only when the function reads it.** The others have what was there before.
- **A name of C++ says the types of its function.** `Shape::grow(Text *)` takes a `Shape` in `rdi` and a `Text` in `rsi`, so declaring
  `struct Shape` is enough for all its methods. The name does not say if a method is static, or if `rdi` has the place for a
  result. The code must prove both: a method is a constructor, is `const`, is in the table of virtual functions of its class, or
  reads itself one register more than its parameters. A function with a place for its result gives it back. When nothing proves it, the name is not used.
  A symbol that is local without the mark of a hidden one is left out too, unless it is virtual: the compiler knows all its callers, so
  clang can give it `shape->width` in the place of `shape` and keep the name. For the parameter, the name goes before what one branch does with it.
  A name that does not prove where the parameters are can still refuse a type: `WeldJoint::WeldJoint(WeldDef const *)` never takes the `WheelDef` of
  a caller. The first part of a class can go there, because it is at the same address.
- **A name of Microsoft is the signature of its function.** `?copyTo@Shape@@QEAA?AULarge@@PEAUPoint@@@Z` is `Large Shape::copyTo(Shape *this, Point *)`: it also says what the function
  returns, and if it has an object. Names of GCC and clang on Linux do not say these two, so they are no signature. The name is the last source, after what an agent
  declared, because the agent could read it too. A class in it is only a name, so `Shape *` says as little as `void *`, and the types that somebody declared still go
  between these functions. A function that returns a `Point` and has no object gets its place from the caller only when a `Point` is large, and the name does not say that. The same is true when the source says `auto`. The constructor of a class with a virtual base gets one more number.
  gander shows such a signature and does not use it for the places of the arguments. In five files of Windows, 98.4% of 19,739 functions
  read no register that their signature does not have. In the others that we looked at, the function gives a register that nobody wrote to another one, which does not use it.
- **Only one member of a union is there at a time.** When its members have other types at one place, the listing shows a name and the type does not go on.
- The type of a variable on the stack goes to the functions that get its address only in a program of C. C++ and Rust make objects that live for one
  line, and the compiler puts several at one place, so the type of the first would go to the second. In 115 packages of Debian, the type that another
  call gave was true for about 60% of the calls in C++ and for 87% in C. It does not help to ask that two callers agree: that brings back 900 right
  members and 100 wrong ones. The rule takes away 9% of the right members of C++ without names, and more than nine of ten wrong ones.
- **A place on the stack is a part of the largest record that fits.** When one call takes `&vm` and another one `&vm.queues[1]`, `[rsp + 0x48]`
  is `vm.queues[1].len` and not `queue.len`. The larger record must have the type of the smaller one at that offset. When it does not, the
  compiler uses the place for two variables, and the closest record gives the name.
- Only functions that a declared type can get to are looked at. In a program with 68,114 functions, one declaration takes 19 ms in the
  middle of 40 random ones, and 0.7 seconds in the worst one.

Ghidra also spreads types only inside a function, and a person can ask it to commit what it found. angr's `typehoon` solves call
groups from the callees to the callers.

## What is done

Types spread inside one function, in `src/engine/inference/`. A copy of a value is the same value, so what a call
says about it also counts for the code before the call. Each round of the solver only uses the types of the round
before, so the order does not matter. Declared types also spread between functions. Still missing: the types that only
the debug information or libc knows do not go to other functions, and structs that no source describes.
