/* The functions of the C library of Windows, from the headers of MinGW-w64 that zig has. */
#include <assert.h>
#include <complex.h>
#include <conio.h>
#include <corecrt_startup.h>
#include <ctype.h>
#include <direct.h>
#include <dos.h>
#include <errno.h>
#include <fcntl.h>
#include <fenv.h>
#include <float.h>
#include <inttypes.h>
#include <io.h>
#include <locale.h>
#include <malloc.h>
#include <math.h>
#include <mbctype.h>
#include <mbstring.h>
#include <process.h>
#include <search.h>
#include <setjmp.h>
#include <share.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/locking.h>
#include <sys/stat.h>
#include <sys/timeb.h>
#include <sys/utime.h>
#include <tchar.h>
#include <time.h>
#include <uchar.h>
#include <wchar.h>
#include <wctype.h>

/* The headers give them the size of the text, and the functions that the libraries export have none. The real name comes back later: see renamed.ts. */
int gander_renamed_0_swprintf(wchar_t *Dest, const wchar_t *Format, ...);
int gander_renamed_0_vswprintf(wchar_t *Dest, const wchar_t *Format, va_list Args);

/* What the compiler of Microsoft calls, and that no header announces. */
struct _EXCEPTION_RECORD; struct _EXCEPTION_POINTERS; struct _CONTEXT; struct _DISPATCHER_CONTEXT;
int __C_specific_handler(struct _EXCEPTION_RECORD *ExceptionRecord, void *EstablisherFrame, struct _CONTEXT *ContextRecord, struct _DISPATCHER_CONTEXT *DispatcherContext);
int __CxxFrameHandler(struct _EXCEPTION_RECORD *ExceptionRecord, void *EstablisherFrame, struct _CONTEXT *ContextRecord, struct _DISPATCHER_CONTEXT *DispatcherContext);
int __CxxFrameHandler2(struct _EXCEPTION_RECORD *ExceptionRecord, void *EstablisherFrame, struct _CONTEXT *ContextRecord, struct _DISPATCHER_CONTEXT *DispatcherContext);
int __CxxFrameHandler3(struct _EXCEPTION_RECORD *ExceptionRecord, void *EstablisherFrame, struct _CONTEXT *ContextRecord, struct _DISPATCHER_CONTEXT *DispatcherContext);
int __CxxFrameHandler4(struct _EXCEPTION_RECORD *ExceptionRecord, void *EstablisherFrame, struct _CONTEXT *ContextRecord, struct _DISPATCHER_CONTEXT *DispatcherContext);
void _CxxThrowException(void *pExceptionObject, void *pThrowInfo);
struct __std_exception_data { const char *What; _Bool DoFree; };
void __std_exception_copy(const struct __std_exception_data *from, struct __std_exception_data *to);
void __std_exception_destroy(struct __std_exception_data *data);
void __std_type_info_destroy_list(void *root_node);
int __std_type_info_compare(const void *lhs, const void *rhs);
void **__current_exception(void);
void **__current_exception_context(void);
void __std_terminate(void);
int _seh_filter_exe(unsigned long ExceptionNum, struct _EXCEPTION_POINTERS *ExceptionPtr);
int _seh_filter_dll(unsigned long ExceptionNum, struct _EXCEPTION_POINTERS *ExceptionPtr);
int _XcptFilter(unsigned long ExceptionNum, struct _EXCEPTION_POINTERS *ExceptionPtr);
int _set_new_mode(int NewMode);
int *__p__commode(void);
void _local_unwind(void *EstablisherFrame, void *TargetIp);
