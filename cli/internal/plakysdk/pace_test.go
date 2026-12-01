package plakysdk

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

type arrivals struct {
	mu    sync.Mutex
	times []time.Time
}

func (a *arrivals) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.mu.Lock()
	a.times = append(a.times, time.Now())
	first := len(a.times) == 1
	a.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	if first && r.URL.Path == "/retry" {
		w.Header().Set("Retry-After", "0")
		w.WriteHeader(http.StatusServiceUnavailable)
	}
	_, _ = w.Write([]byte(`{}`))
}

func (a *arrivals) assertTurns(t *testing.T, started time.Time, count int, interval time.Duration) {
	t.Helper()
	if len(a.times) != count {
		t.Fatalf("%d request(s), want %d", len(a.times), count)
	}
	for turn, at := range a.times {
		if at.Sub(started) < time.Duration(turn)*interval {
			t.Fatalf("request %d after %v", turn, at.Sub(started))
		}
	}
}

func pacedClient(t *testing.T, requestsPerMinute int) (*Client, *arrivals) {
	t.Helper()
	log := &arrivals{}
	server := httptest.NewServer(log)
	t.Cleanup(server.Close)
	client, err := New(ClientOptions{APIKey: "pacing-fixture-key", ServerURL: server.URL, RequestsPerMinute: requestsPerMinute})
	if err != nil {
		t.Fatal(err)
	}
	return client, log
}

func TestRequestsPerMinuteSpacesConcurrentRequestsAndRetries(t *testing.T) {
	client, log := pacedClient(t, 1500)
	started := time.Now()
	var group sync.WaitGroup
	for index := range 5 {
		group.Add(1)
		go func() {
			defer group.Done()
			use := client
			if index%2 == 1 {
				use = client.WithWriteDispatchObserver(func() {})
			}
			if err := use.Do(context.Background(), Request{Method: http.MethodGet, Path: "/x", ExpectedStatuses: []int{200}}, nil); err != nil {
				t.Error(err)
			}
		}()
	}
	group.Wait()
	log.assertTurns(t, started, 5, 40*time.Millisecond)

	retrying, log := pacedClient(t, 1500)
	started = time.Now()
	if err := retrying.Do(context.Background(), Request{Method: http.MethodGet, Path: "/retry", ExpectedStatuses: []int{200}}, nil); err != nil {
		t.Fatal(err)
	}
	log.assertTurns(t, started, 2, 40*time.Millisecond)
}

func TestAWriteThatIsCancelledWhileItWaitsIsNotSent(t *testing.T) {
	client, log := pacedClient(t, 1)
	sent := 0
	client = client.WithWriteDispatchObserver(func() { sent++ })
	write := Request{Method: http.MethodPatch, Path: "/x", ExpectedStatuses: []int{200}}
	if err := client.Do(context.Background(), write, nil); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	started := time.Now()
	if err := client.Do(ctx, write, nil); !errors.Is(err, context.DeadlineExceeded) || time.Since(started) > 30*time.Second {
		t.Fatalf("error %v, after %v", err, time.Since(started))
	}
	if sent != 1 || len(log.times) != 1 {
		t.Fatalf("%d dispatch(es), %d request(s)", sent, len(log.times))
	}
}

func TestTurnsThatNoRequestTookAreNotSavedUp(t *testing.T) {
	client, log := pacedClient(t, 1500)
	get := Request{Method: http.MethodGet, Path: "/x", ExpectedStatuses: []int{200}}
	if err := client.Do(context.Background(), get, nil); err != nil {
		t.Fatal(err)
	}
	time.Sleep(200 * time.Millisecond)
	log.times = nil
	started := time.Now()
	for range 4 {
		if err := client.Do(context.Background(), get, nil); err != nil {
			t.Fatal(err)
		}
	}
	log.assertTurns(t, started, 4, 40*time.Millisecond)
}

func TestRequestsPerMinuteOutsideItsRangeIsRefused(t *testing.T) {
	for _, value := range []int{-1, MaxRequestsPerMinute + 1} {
		if _, err := New(ClientOptions{APIKey: "pacing-fixture-key", RequestsPerMinute: value}); err == nil {
			t.Fatalf("%d is accepted", value)
		}
	}
}
