package desktop

import "sync"

// reachabilityScheduler serializes window reachability checks. Window move and
// resize events can arrive in bursts, so one pending signal is enough: while a
// check runs, new notifications collapse into at most one follow-up run.
type reachabilityScheduler struct {
	trigger chan struct{}
	done    chan struct{}
	once    sync.Once
	wg      sync.WaitGroup
}

func newReachabilityScheduler(run func()) *reachabilityScheduler {
	scheduler := &reachabilityScheduler{
		trigger: make(chan struct{}, 1),
		done:    make(chan struct{}),
	}
	scheduler.wg.Add(1)
	go func() {
		defer scheduler.wg.Done()
		for {
			select {
			case <-scheduler.done:
				return
			case <-scheduler.trigger:
				select {
				case <-scheduler.done:
					return
				default:
				}
				run()
			}
		}
	}()
	return scheduler
}

// Notify schedules a run without blocking the event callback.
func (scheduler *reachabilityScheduler) Notify() {
	select {
	case scheduler.trigger <- struct{}{}:
	default:
	}
}

// Stop ends the worker and waits for any in-flight run to finish.
func (scheduler *reachabilityScheduler) Stop() {
	scheduler.once.Do(func() { close(scheduler.done) })
	scheduler.wg.Wait()
}
