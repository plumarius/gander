/* What the headers of phnt expect of the ones of Microsoft, and MinGW-w64 does not have. */
#define EXTERN_C_START
#define EXTERN_C_END
#define _NTINTSAFE_H_INCLUDED_
#define _NTSTRSAFE_H_INCLUDED_
#define _Analysis_noreturn_
#define _Enum_is_bitflag_
#define _Deref_post_count_(x)
#define _Deref_post_opt_count_(x)
#define DECLSPEC_ALLOCATOR
#define DECLSPEC_RESTRICT
#define __callback
#define UFIELD_OFFSET(type, field) ((unsigned)__builtin_offsetof(type, field))
#include <phnt_windows.h>
typedef enum _STORAGE_RESERVE_ID { StorageReserveIdNone, StorageReserveIdHard, StorageReserveIdSoft, StorageReserveIdUpdateScratch, StorageReserveIdMax } STORAGE_RESERVE_ID;
typedef enum _MTA_HOST_USAGE_FLAGS *PMTA_HOST_USAGE_FLAGS;
/* They are used before they are complete, which only the compiler of Microsoft takes. */
#define _INTERFACE_TYPE _INTERFACE_TYPE : int
#define _BUS_DATA_TYPE _BUS_DATA_TYPE : int
#define _EVENT_INFO_CLASS _EVENT_INFO_CLASS : int
#define _USERTHREADINFOCLASS _USERTHREADINFOCLASS : int
struct _DOCONNECTDATA; struct _DONOTIFYDATA; struct CACHE_STATISTICS;
typedef enum _RTL_SYSTEM_GLOBAL_DATA_ID RTL_SYSTEM_GLOBAL_DATA_ID;
#define RtlSetHeapInformation hidden_RtlSetHeapInformation
#include <phnt.h>
