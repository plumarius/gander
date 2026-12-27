# 010: an index without a limit in `wldap32.dll`

| | |
|---|---|
| Bug | CVE-2024-49113, "LDAPNightmare": the answer of a server can crash the process that asked, also in a domain controller |
| Builds | 10.0.22621.4541 (KB5046732, November 2024) -> 10.0.22621.4601 (KB5048685, December 2024) |
| Changed functions | 2, and 1 has new flags |
| The fix is in | `LdapChaseReferral`, place 1 |

## The list

```sh
gander changes old/wldap32.dll new/wldap32.dll
```

This one is a DLL that programs load, and not a driver. 2 functions changed, and 44 are new. Most of the new ones are the library that reads the flags: the old file had no flags.

```
changed  function  0x1800306bc LdapChaseReferral  0x180031c9c LdapChaseReferral  New flag: Feature_2379326776, Feature_1764336953. New check: cmp r14w, word ptr [r12 + 0xb0] (jbe), ... Now uses: "HandleReferral referral number 0x%x is o..."
```

`Now uses` has the start of a new message, and the message says what the fix checks.

## The fix

```sh
gander changes old/wldap32.dll new/wldap32.dll LdapChaseReferral
```

```
  + 0x18003208d  call 0x18000b988        ; ...Feature_2379326776>::__private_IsEnabled
  + 0x180032092  test al, al
  + 0x180032094  je 0x1800320da
  + 0x180032096  cmp r14w, word ptr [r12 + 0xb0]
  + 0x18003209f  jbe 0x1800320da
  ...
  + 0x1800320ce  lea rdx, [rip + 0x164fb]    ; "HandleReferral referral number 0x%x is outside of the referralTableSize rang
```

The server sends the number of a referral, and the function uses it as an index of a table. The old code only asked if it was 0. The new one compares it with the size of the table.

## Sources

- [SafeBreach Labs](https://www.safebreach.com/blog/ldapnightmare-safebreach-labs-publishes-first-proof-of-concept-exploit-for-cve-2024-49113/)
- [0patch](https://blog.0patch.com/2025/01/micropatches-released-for-windows.html)

Next: [011, the kernel](011-changed-while-read-in-ntoskrnl.md)
