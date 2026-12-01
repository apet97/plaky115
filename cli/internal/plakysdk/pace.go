package plakysdk

import (
	"context"
	"sync"
	"time"
)

type pacer struct {
	mu       sync.Mutex
	interval time.Duration
	next     time.Time
}

func newPacer(requestsPerMinute int) *pacer {
	if requestsPerMinute == 0 {
		return nil
	}
	return &pacer{interval: time.Minute / time.Duration(requestsPerMinute)}
}

func (p *pacer) wait(ctx context.Context) error {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	now := time.Now()
	turn := p.next
	if turn.Before(now) {
		turn = now
	}
	p.next = turn.Add(p.interval)
	p.mu.Unlock()
	if turn.Equal(now) {
		return nil
	}
	return sleep(ctx, turn.Sub(now))
}

func sleep(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
