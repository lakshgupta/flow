//go:build !windows

package proc

import (
	"errors"
	"os"
	"syscall"
)

// Alive reports whether a process with pid is currently running. Signal zero
// performs error checking without delivering a signal, so it succeeds only
// while the process exists. A permission error means the process exists but is
// owned by another user, which is treated as alive so a sweep does not reap a
// file purely because liveness could not be confirmed.
func Alive(pid int) bool {
	if pid <= 0 {
		return false
	}

	process, err := os.FindProcess(pid)
	if err != nil {
		return false
	}

	err = process.Signal(syscall.Signal(0))
	if err == nil {
		return true
	}
	return errors.Is(err, syscall.EPERM)
}
