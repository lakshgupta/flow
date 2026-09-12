//go:build !windows

package main

import "syscall"

// desktopSysProcAttr returns the OS-specific process attributes that detach
// the desktop child from the launching terminal: its own process group, so
// closing the terminal (SIGHUP to the foreground group) does not reach it.
func desktopSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Setpgid: true}
}
