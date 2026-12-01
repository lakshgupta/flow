package core

import (
	"runtime"
	"sync"
)

// parallelForWorkerLimit caps the worker pool used by ParallelFor. The work it
// parallelizes is dominated by independent per-document block-JSON decoding,
// which fans out over the available cores; the measured curve for the project's
// ~550-document workspace is ~95 ms serial, ~43 ms at 4 workers, ~30 ms at 16,
// and it flattens well before very large core counts. Bounding the pool keeps a
// wide machine from paying scheduling overhead it cannot use.
const parallelForWorkerLimit = 16

// ParallelFor runs fn for every index in [0,count) across a bounded worker pool
// and returns when every call has finished. fn must only write state owned by
// its own index — callers collect results in a pre-sized slice at index i — so
// the output never depends on which goroutine finished first.
//
// It is the shared fan-out for the per-document decode that dominates a full
// workspace read, used by both the store read path
// (workspace.loadStoreDocuments, which decodes every record) and the derived
// index rebuild (RebuildIndex, which does the same decode to project the
// canonical store). A count of 1 runs inline, so small workspaces never start a
// goroutine.
func ParallelFor(count int, fn func(i int)) {
	if count <= 0 {
		return
	}

	workers := runtime.GOMAXPROCS(0)
	if workers < 1 {
		workers = 1
	}
	if workers > parallelForWorkerLimit {
		workers = parallelForWorkerLimit
	}
	if workers > count {
		workers = count
	}
	if workers == 1 {
		for i := 0; i < count; i++ {
			fn(i)
		}
		return
	}

	indexes := make(chan int, count)
	for i := 0; i < count; i++ {
		indexes <- i
	}
	close(indexes)

	var waitGroup sync.WaitGroup
	waitGroup.Add(workers)
	for worker := 0; worker < workers; worker++ {
		go func() {
			defer waitGroup.Done()
			for i := range indexes {
				fn(i)
			}
		}()
	}
	waitGroup.Wait()
}
