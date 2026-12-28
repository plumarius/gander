import type { ImageSymbol, Import, Platform } from "../../loaders/index.ts";

/** What GCC and clang call for exceptions. */
const CXX_NAMES = [
  "__cxa_throw", "__cxa_rethrow", "__cxa_bad_cast", "__cxa_bad_typeid", "__cxa_throw_bad_array_new_length",
  "__cxa_pure_virtual", "__cxa_call_unexpected", "__cxa_call_terminate", "_Unwind_Resume", "_ZSt9terminatev",
];

const LINUX_NAMES = new Set([
  "abort", "exit", "_exit", "_Exit", "quick_exit", "pthread_exit", "longjmp", "siglongjmp", "_longjmp", "__longjmp_chk",
  "__libc_start_main", "__stack_chk_fail", "__chk_fail", "__fortify_fail", "__assert_fail", "__assert_perror_fail",
  ...CXX_NAMES,
]);

/** For programs, and then for drivers. The ones of GCC are for MinGW. */
const WINDOWS_NAMES = new Set([
  "abort", "exit", "_exit", "_Exit", "quick_exit", "longjmp", "terminate", "?terminate@@YAXXZ", "_amsg_exit", "_purecall", "_CxxThrowException",
  "_invoke_watson", "_invalid_parameter_noinfo_noreturn", "ExitProcess", "ExitThread", "FreeLibraryAndExitThread", "RaiseFailFastException",
  "FatalExit", "RpcRaiseException", "RtlExitUserProcess", "RtlExitUserThread", "RtlRaiseStatus", "RtlFailFast",
  "KeBugCheck", "KeBugCheckEx", "ExRaiseStatus", "ExRaiseAccessViolation", "ExRaiseDatatypeMisalignment", "PsTerminateSystemThread",
  "__std_terminate", ...CXX_NAMES,
]);

/** The ones of BSD that a program can also use for its own functions. */
const BSD_NAMES = new Set(["err", "errx", "verr", "verrx"]);

/** `std::__throw_length_error` of GCC, and `std::_Xlength_error` of Microsoft. */
const THROWS = /^(?:_ZSt\d+__throw_|\?_X[a-z_]+@std@@YAX|\?_Throw_C(?:pp)?_error@std@@)/;

/** What `core` of Rust calls to panic, with both ways to write its names. `std::panicking` has functions that return. */
const PANICS = /^_(?:ZN|RN\w*_)4core(?:9panicking\d+(?:panic|assert_failed|unreachable_display)|6(?:option|result)\d+(?:unwrap|expect)_failed|(?:5slice|3str).*_fail)/;

/**
 * What ends a goroutine or the program in Go. Their code has a `ret` that never runs, so gander cannot see it. The others, such as
 * `runtime.panicdivide`, end in one of these.
 */
const GO_ENDS = /^runtime\.(?:throw|fatal|fatalthrow|fatalpanic|gopanic|dopanic|goexit1|exit|abort)(?:\.abi0)?$/;

/** The code after a call to one of these does not run. */
export function importNeverReturns({ name }: Import, system: Platform["system"]): boolean {
  if (THROWS.test(name)) return true;
  if (system !== "linux") return system === "windows" && WINDOWS_NAMES.has(name);
  return LINUX_NAMES.has(name) || BSD_NAMES.has(name);
}

/**
 * The same for a function that is in the file. A program can have its own `err` that returns, and also a local `exit`, so only the
 * names count that the program cannot use.
 */
export function nameNeverReturns({ name, kind, binding }: ImageSymbol, system: Platform["system"]): boolean {
  if (kind !== "function") return false;
  if (system === "windows" && WINDOWS_NAMES.has(name)) return true;
  if (PANICS.test(name) || THROWS.test(name) || GO_ENDS.test(name)) return true;
  return system === "linux" && LINUX_NAMES.has(name) && (name.startsWith("_") || binding !== "local");
}
