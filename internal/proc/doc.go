// Package proc answers process-liveness questions for temporary files whose
// writer may have died. A sweep uses it to tell an orphan left by a killed
// process apart from a file an in-flight run still owns.
package proc
