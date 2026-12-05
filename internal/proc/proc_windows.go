//go:build windows

package proc

// Alive cannot check liveness on Windows: os.Process.Signal has no nil signal
// there. It conservatively reports every process as alive, so stale temporary
// files are reclaimed by age alone.
func Alive(pid int) bool {
	return true
}
