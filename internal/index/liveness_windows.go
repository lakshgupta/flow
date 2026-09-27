//go:build windows

package index

// processAlive cannot check liveness on Windows: os.Process.Signal has no nil
// signal there. It conservatively reports every process as alive, so stale temps
// are reclaimed by age alone.
func processAlive(pid int) bool {
	return true
}
