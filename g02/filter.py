"""Build the Linux syscall filter used by bubblewrap. The worker never sees this file."""
import ctypes as c
import errno
import os
import sys

lib = c.CDLL("libseccomp.so.2")
lib.seccomp_init.argtypes = [c.c_uint32]
lib.seccomp_init.restype = c.c_void_p
lib.seccomp_syscall_resolve_name.argtypes = [c.c_char_p]
lib.seccomp_rule_add.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint]
lib.seccomp_export_bpf.argtypes = [c.c_void_p, c.c_int]
lib.seccomp_release.argtypes = [c.c_void_p]

context = lib.seccomp_init(0x7FFF0000)
if not context:
    raise RuntimeError("Cannot initialize Linux seccomp")
denial = 0x00050000 | errno.EPERM
try:
    for name in (
        "socket", "socketpair", "mount", "umount2", "setns", "unshare",
        "ptrace", "bpf", "perf_event_open", "keyctl", "add_key",
        "request_key", "userfaultfd", "open_by_handle_at", "io_uring_setup",
    ):
        number = lib.seccomp_syscall_resolve_name(name.encode())
        if number < 0 or lib.seccomp_rule_add(context, denial, number, 0) != 0:
            raise RuntimeError("Cannot deny syscall " + name)
    fd = os.open(sys.argv[1], os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        if lib.seccomp_export_bpf(context, fd) != 0:
            raise RuntimeError("Cannot export Linux seccomp")
    finally:
        os.close(fd)
finally:
    lib.seccomp_release(context)
