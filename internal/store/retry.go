package store

import (
	"strings"
	"sync"
	"time"
)

// Bounded retry parameters for SQLite write contention.
//
// In WAL mode SQLite returns SQLITE_BUSY to a second writer as soon as another
// connection holds the write lock, rather than waiting out busy_timeout. A
// transient overlap (another process saving, a WAL checkpoint, a migration) is
// therefore the caller's problem, so every store write retries with backoff
// before surfacing an error.
const (
	writeRetryAttempts  = 12
	writeRetryBaseDelay = 15 * time.Millisecond
	writeRetryMaxDelay  = 250 * time.Millisecond
)

type writeLockEntry struct {
	mu   sync.Mutex
	refs int
}

// writeLocks serializes writers per database path inside this process, so two
// concurrent saves in one process queue behind each other instead of racing for
// the WAL write lock. Cross-process overlap is handled by retryWrite. Entries
// are reference-counted and removed after the last writer unlocks, so switching
// workspaces does not grow the map without bound.
var (
	writeLocksMu sync.Mutex
	writeLocks   = map[string]*writeLockEntry{}
)

func lockWrite(path string) func() {
	writeLocksMu.Lock()
	entry := writeLocks[path]
	if entry == nil {
		entry = &writeLockEntry{}
		writeLocks[path] = entry
	}
	entry.refs++
	writeLocksMu.Unlock()

	entry.mu.Lock()
	return func() {
		entry.mu.Unlock()
		writeLocksMu.Lock()
		entry.refs--
		if entry.refs == 0 && writeLocks[path] == entry {
			delete(writeLocks, path)
		}
		writeLocksMu.Unlock()
	}
}

// retryWrite runs a transactional write, retrying while SQLite reports the
// database is busy or locked. Each attempt re-runs fn from scratch, so a failed
// attempt's rolled-back transaction is never reused.
func retryWrite[T any](fn func() (T, error)) (T, error) {
	var zero T

	delay := writeRetryBaseDelay
	var lastErr error
	for attempt := 0; attempt < writeRetryAttempts; attempt++ {
		value, err := fn()
		if err == nil {
			return value, nil
		}
		if !isRetryableWriteError(err) {
			return zero, err
		}

		lastErr = err
		time.Sleep(delay)
		delay *= 2
		if delay > writeRetryMaxDelay {
			delay = writeRetryMaxDelay
		}
	}

	return zero, lastErr
}

// retryWriteError is retryWrite for writes that return only an error.
func retryWriteError(fn func() error) error {
	_, err := retryWrite(func() (struct{}, error) {
		return struct{}{}, fn()
	})
	return err
}

// isRetryableWriteError reports whether err is a transient SQLite lock
// contention error that is worth retrying.
func isRetryableWriteError(err error) bool {
	if err == nil {
		return false
	}

	message := strings.ToUpper(err.Error())
	return strings.Contains(message, "SQLITE_BUSY") ||
		strings.Contains(message, "SQLITE_LOCKED") ||
		strings.Contains(message, "DATABASE IS LOCKED") ||
		strings.Contains(message, "DATABASE TABLE IS LOCKED")
}
