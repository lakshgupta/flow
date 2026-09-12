//go:build windows

package main

import (
	"syscall"

	"golang.org/x/sys/windows"
)

// desktopSysProcAttr returns the Windows process attributes that detach the
// desktop child from the launching console: no console inherited and its own
// process group, so closing the terminal does not reach it.
func desktopSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{
		CreationFlags: windows.CREATE_NEW_PROCESS_GROUP | windows.DETACHED_PROCESS,
		HideWindow:    true,
	}
}
