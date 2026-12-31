package desktop

import (
	"sync/atomic"
	"testing"
	"time"
)

func TestReachabilitySchedulerCoalescesBursts(t *testing.T) {
	started := make(chan struct{}, 1)
	release := make(chan struct{})
	secondRun := make(chan struct{}, 1)
	var runs atomic.Int32

	scheduler := newReachabilityScheduler(func() {
		count := runs.Add(1)
		if count == 1 {
			started <- struct{}{}
			<-release
			return
		}
		if count == 2 {
			secondRun <- struct{}{}
		}
	})

	scheduler.Notify()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("first reachability run did not start")
	}
	for index := 0; index < 20; index++ {
		scheduler.Notify()
	}
	close(release)
	select {
	case <-secondRun:
	case <-time.After(time.Second):
		t.Fatal("coalesced follow-up run did not happen")
	}
	time.Sleep(20 * time.Millisecond)
	if got := runs.Load(); got != 2 {
		t.Fatalf("runs = %d, want 2 (one active plus one coalesced pending run)", got)
	}
	scheduler.Stop()
	scheduler.Stop()
}

func TestKeepWindowReachablePullsHeaderBelowTopPanel(t *testing.T) {
	area := windowRect{X: 1920, Y: 32, Width: 2560, Height: 1408}
	window := windowRect{X: 2200, Y: -80, Width: 1280, Height: 800}

	x, y, moved := keepWindowReachable(window, area)
	if !moved {
		t.Fatal("expected the window to move")
	}
	if x != 2200 || y != 32 {
		t.Fatalf("got (%d,%d), want (2200,32)", x, y)
	}
}

func TestKeepWindowReachablePullsHeaderAboveBottomEdge(t *testing.T) {
	area := windowRect{X: 0, Y: 0, Width: 1920, Height: 1040}
	window := windowRect{X: 100, Y: 1020, Width: 800, Height: 600}

	_, y, moved := keepWindowReachable(window, area)
	if !moved {
		t.Fatal("expected the window to move")
	}
	if y != 1040-visibleTitlebarHeight {
		t.Fatalf("y = %d, want %d", y, 1040-visibleTitlebarHeight)
	}
}

func TestKeepWindowReachablePullsHeaderBackFromSideEdges(t *testing.T) {
	area := windowRect{X: 1920, Y: 0, Width: 2560, Height: 1440}

	x, _, moved := keepWindowReachable(windowRect{X: 1700, Y: 100, Width: 800, Height: 600}, area)
	if !moved || x != 1920 {
		t.Fatalf("left edge: x = %d moved = %v, want 1920 true", x, moved)
	}

	x, _, moved = keepWindowReachable(windowRect{X: 1920 + 2560 - 10, Y: 100, Width: 800, Height: 600}, area)
	if !moved || x != 1920+2560-visibleTitlebarWidth {
		t.Fatalf("right edge: x = %d moved = %v, want %d true", x, moved, 1920+2560-visibleTitlebarWidth)
	}
}

func TestKeepWindowReachableLeavesReachableWindowAlone(t *testing.T) {
	area := windowRect{X: 0, Y: 32, Width: 1920, Height: 1048}
	window := windowRect{X: 100, Y: 120, Width: 1280, Height: 800}

	x, y, moved := keepWindowReachable(window, area)
	if moved || x != 100 || y != 120 {
		t.Fatalf("got (%d,%d,%v), want (100,120,false)", x, y, moved)
	}
}

func TestPickWindowWorkAreaChoosesBestOverlapAndNearestFallback(t *testing.T) {
	laptop := windowRect{X: 0, Y: 0, Width: 1920, Height: 1080}
	external := windowRect{X: 1920, Y: 0, Width: 2560, Height: 1440}
	areas := []windowRect{laptop, external}

	got, ok := pickWindowWorkArea(windowRect{X: 2000, Y: 100, Width: 1280, Height: 800}, areas)
	if !ok || got != external {
		t.Fatalf("overlap: got %+v ok=%v, want external", got, ok)
	}

	// Fully off-screen: nearest monitor by center still wins.
	got, ok = pickWindowWorkArea(windowRect{X: -3000, Y: 100, Width: 800, Height: 600}, areas)
	if !ok || got != laptop {
		t.Fatalf("fallback: got %+v ok=%v, want laptop", got, ok)
	}
}
