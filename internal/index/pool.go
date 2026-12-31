package index

import (
	"database/sql"
	"os"
	"sync"
	"time"
)

const (
	// maxPooledIndexHandles bounds how many index files keep a live connection
	// pool at once. Read paths are called per HTTP request, so opening a fresh
	// SQLite handle for every query spent its time on file open, schema load, and
	// teardown instead of the query. One handle per open workspace is all the
	// GUI needs; the cap keeps a long-lived process from accumulating file
	// descriptors when it is pointed at many workspaces (CLI commands, tests).
	maxPooledIndexHandles = 4

	// maxPooledIndexIdle evicts a handle nobody has used recently, so an idle
	// process does not keep the index file open forever.
	maxPooledIndexIdle = 2 * time.Minute

	// maxIndexHandleConnections caps the connections one pooled handle may open.
	// SQLite serializes writers anyway and these queries are short, so a small
	// pool keeps parallelism bounded instead of fanning out one connection per
	// concurrent request.
	maxIndexHandleConnections = 4
)

// indexFileStamp identifies one version of the index file. A rebuild replaces
// the file by rename and an in-place refresh rewrites it, so both change the
// stamp; a pooled handle whose stamp no longer matches is discarded rather than
// left serving the previous projection.
type indexFileStamp struct {
	modTime time.Time
	size    int64
}

// pooledIndexHandle is one cached connection pool for one index file.
type pooledIndexHandle struct {
	path     string
	database *sql.DB
	stamp    indexFileStamp
	// refs counts the acquisitions still using the handle. A handle is only
	// closed once nothing holds it, so a refresh or eviction can never close a
	// connection out from under an in-flight query.
	refs     int
	lastUsed time.Time
	// retired marks a handle that has already left the pool; the last release
	// closes it.
	retired bool
	// idleTimer closes the handle after maxPooledIndexIdle with no users, so an
	// idle process does not keep the index file open forever. The generation
	// makes a stale timer callback a no-op after reuse or rescheduling.
	idleTimer      *time.Timer
	idleGeneration uint64
}

var (
	indexPoolMu sync.Mutex
	indexPool   = map[string]*pooledIndexHandle{}
)

func statIndexFile(path string) (indexFileStamp, error) {
	info, err := os.Stat(path)
	if err != nil {
		return indexFileStamp{}, err
	}
	return indexFileStamp{modTime: info.ModTime(), size: info.Size()}, nil
}

// acquireIndexDB returns a SQLite handle for the derived index at path plus the
// release function that must be called when the caller is done with it.
//
// Readers used to open (and close) a connection per query. Reusing one handle
// per index file keeps the read paths — workspace tree, graph nodes, search,
// node views — from paying connection setup on every request, which is where
// most of their CPU went for small queries.
//
// The handle is only reused while the index file still looks the same as it did
// when the handle was opened, so a rebuild that swapped the file or a refresh
// that rewrote it is never served from a stale connection.
func acquireIndexDB(path string) (*sql.DB, func(), error) {
	stamp, err := statIndexFile(path)
	if err != nil {
		if !os.IsNotExist(err) {
			return nil, nil, err
		}
		// A missing index is not an error here: callers either rebuild it first
		// or let the query report nothing. Open unpooled so this path can never
		// cache a handle to a file that does not exist yet.
		database, openErr := openIndexDB(path)
		if openErr != nil {
			return nil, nil, openErr
		}
		return database, func() { _ = database.Close() }, nil
	}

	now := time.Now()

	indexPoolMu.Lock()
	entry, found := indexPool[path]
	if found && !entry.retired && entry.stamp == stamp {
		stopIdleTimerLocked(entry)
		entry.refs++
		entry.lastUsed = now
		indexPoolMu.Unlock()
		return entry.database, entry.release, nil
	}
	cachedToClose := retireLocked(path)
	indexPoolMu.Unlock()
	closePooledHandle(cachedToClose)

	database, err := openIndexDB(path)
	if err != nil {
		return nil, nil, err
	}
	database.SetMaxOpenConns(maxIndexHandleConnections)
	database.SetMaxIdleConns(maxIndexHandleConnections)

	entry = &pooledIndexHandle{path: path, database: database, stamp: stamp, refs: 1, lastUsed: now}

	indexPoolMu.Lock()
	// Another goroutine may have opened the same file while this one was opening
	// it; keep the first handle and close this one so only one pool exists per
	// file.
	if existing, ok := indexPool[path]; ok && !existing.retired && existing.stamp == stamp {
		stopIdleTimerLocked(existing)
		existing.refs++
		existing.lastUsed = now
		indexPoolMu.Unlock()
		_ = database.Close()
		return existing.database, existing.release, nil
	}
	displaced := retireLocked(path)
	indexPool[path] = entry
	evicted := evictIdleLocked(now)
	indexPoolMu.Unlock()

	closePooledHandle(displaced)
	for _, handle := range evicted {
		closePooledHandle(handle)
	}

	return entry.database, entry.release, nil
}

// invalidateIndexDB drops the pooled handle for path after the index file was
// replaced, so the next read opens the new file. A handle still in use is
// retired instead of closed: its current reader finishes against the file it
// opened, which is the same snapshot the switch guarantees everywhere else.
func invalidateIndexDB(path string) {
	indexPoolMu.Lock()
	handle := retireLocked(path)
	indexPoolMu.Unlock()
	closePooledHandle(handle)
}

// refreshIndexDBStamp records the index file's current version on the pooled
// handle. It is used after an in-place write, which changes the file without
// replacing it, so keeping the connection open is correct and avoids reopening
// the index after every save.
func refreshIndexDBStamp(path string) {
	stamp, err := statIndexFile(path)
	if err != nil {
		invalidateIndexDB(path)
		return
	}

	indexPoolMu.Lock()
	if entry, ok := indexPool[path]; ok {
		entry.stamp = stamp
	}
	indexPoolMu.Unlock()
}

// release returns the handle to the pool. Only the last holder of a retired
// handle closes its connections.
func (handle *pooledIndexHandle) release() {
	indexPoolMu.Lock()
	if handle.refs > 0 {
		handle.refs--
	}
	handle.lastUsed = time.Now()
	closing := handle.retired && handle.refs == 0
	if closing {
		stopIdleTimerLocked(handle)
	} else if !handle.retired && handle.refs == 0 {
		scheduleIdleTimerLocked(handle)
	}
	indexPoolMu.Unlock()

	if closing {
		_ = handle.database.Close()
	}
}

// stopIdleTimerLocked cancels any pending idle eviction and advances the
// generation so a callback that already fired cannot evict a reused handle.
// The caller must hold indexPoolMu.
func stopIdleTimerLocked(entry *pooledIndexHandle) {
	if entry.idleTimer != nil {
		entry.idleTimer.Stop()
		entry.idleTimer = nil
	}
	entry.idleGeneration++
}

// scheduleIdleTimerLocked arms idle eviction for a handle with no users.
// The caller must hold indexPoolMu.
func scheduleIdleTimerLocked(entry *pooledIndexHandle) {
	stopIdleTimerLocked(entry)
	generation := entry.idleGeneration
	entry.idleTimer = time.AfterFunc(maxPooledIndexIdle, func() {
		evictIdleIndexHandle(entry.path, entry, generation)
	})
}

func evictIdleIndexHandle(path string, entry *pooledIndexHandle, generation uint64) {
	indexPoolMu.Lock()
	current, ok := indexPool[path]
	if !ok || current != entry || entry.retired || entry.refs > 0 || entry.idleGeneration != generation {
		indexPoolMu.Unlock()
		return
	}
	delete(indexPool, path)
	entry.retired = true
	if entry.idleTimer != nil {
		entry.idleTimer.Stop()
		entry.idleTimer = nil
	}
	indexPoolMu.Unlock()

	_ = entry.database.Close()
}

// retireLocked removes path's handle from the pool and returns it for closing
// when nothing else references it. The caller must hold indexPoolMu.
func retireLocked(path string) *pooledIndexHandle {
	entry, ok := indexPool[path]
	if !ok {
		return nil
	}
	delete(indexPool, path)
	stopIdleTimerLocked(entry)
	entry.retired = true
	if entry.refs > 0 {
		return nil
	}
	return entry
}

// evictIdleLocked drops unused handles that went idle or that exceed the pool
// cap, least recently used first, and returns them for closing. The caller must
// hold indexPoolMu.
func evictIdleLocked(now time.Time) []*pooledIndexHandle {
	var closing []*pooledIndexHandle

	for path, entry := range indexPool {
		if entry.refs > 0 || now.Sub(entry.lastUsed) < maxPooledIndexIdle {
			continue
		}
		delete(indexPool, path)
		stopIdleTimerLocked(entry)
		entry.retired = true
		closing = append(closing, entry)
	}

	for len(indexPool) > maxPooledIndexHandles {
		var oldestPath string
		var oldest *pooledIndexHandle
		for path, entry := range indexPool {
			if entry.refs > 0 {
				continue
			}
			if oldest == nil || entry.lastUsed.Before(oldest.lastUsed) {
				oldestPath, oldest = path, entry
			}
		}
		if oldest == nil {
			break
		}
		delete(indexPool, oldestPath)
		stopIdleTimerLocked(oldest)
		oldest.retired = true
		closing = append(closing, oldest)
	}

	return closing
}

func closePooledHandle(handle *pooledIndexHandle) {
	if handle == nil {
		return
	}
	_ = handle.database.Close()
}
