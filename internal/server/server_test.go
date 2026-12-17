package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/bestruirui/octopus/internal/conf"
)

func TestStartRejectsOccupiedPortSynchronously(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	previous := conf.AppConfig
	t.Cleanup(func() { conf.AppConfig = previous })
	conf.AppConfig.Server = conf.Server{Host: "127.0.0.1", Port: listener.Addr().(*net.TCPAddr).Port}
	if err := Start(); err == nil {
		_ = Close()
		t.Fatal("startup succeeded despite an occupied port")
	}
}

func TestStartHealthEndpoint(t *testing.T) {
	previous := conf.AppConfig
	previousVersion := conf.Version
	t.Cleanup(func() {
		conf.AppConfig = previous
		conf.Version = previousVersion
	})
	conf.AppConfig.Server = conf.Server{Host: "127.0.0.1", Port: 0}
	conf.Version = "test-module-version"
	if err := Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = Close() })
	client := &http.Client{Timeout: 2 * time.Second}
	response, err := client.Get("http://" + httpSrv.Addr + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("health returned status %d", response.StatusCode)
	}
	var body map[string]string
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if len(body) != 2 || body["status"] != "ok" || body["version"] != conf.Version {
		t.Fatalf("unexpected health payload: %v", body)
	}
}

func TestShutdownWaitsForInflightRequest(t *testing.T) {
	entered := make(chan struct{})
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		select {
		case <-release:
			_, _ = io.WriteString(w, "finished")
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	requestDone := make(chan error, 1)
	go func() {
		resp, err := srv.Client().Get(srv.URL)
		if err == nil {
			var data []byte
			data, err = io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if err == nil && string(data) != "finished" {
				err = errors.New("inflight response was interrupted")
			}
		}
		requestDone <- err
	}()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("request did not enter handler")
	}
	stopping := make(chan struct{})
	srv.Config.RegisterOnShutdown(func() { close(stopping) })
	shutdownDone := make(chan error, 1)
	go func() { shutdownDone <- shutdownServer(srv.Config, 2*time.Second) }()
	select {
	case <-stopping:
	case <-time.After(3 * time.Second):
		t.Fatal("shutdown did not start")
	}
	select {
	case err := <-shutdownDone:
		t.Fatalf("shutdown returned with an active request: %v", err)
	case <-time.After(30 * time.Millisecond):
	}
	close(release)
	select {
	case err := <-requestDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("request did not complete")
	}
	select {
	case err := <-shutdownDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("shutdown did not finish after the request completed")
	}
}

func TestShutdownForcesCloseAtDeadline(t *testing.T) {
	entered := make(chan struct{})
	canceled := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-r.Context().Done()
		close(canceled)
	}))
	defer srv.Close()
	requestDone := make(chan struct{})
	go func() {
		defer close(requestDone)
		resp, err := srv.Client().Get(srv.URL)
		if err == nil {
			_ = resp.Body.Close()
		}
	}()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("request did not enter handler")
	}
	if err := shutdownServer(srv.Config, 50*time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected shutdown deadline, got %v", err)
	}
	select {
	case <-canceled:
	case <-time.After(3 * time.Second):
		t.Fatal("deadline did not cancel the active connection")
	}
	select {
	case <-requestDone:
	case <-time.After(3 * time.Second):
		t.Fatal("deadline left the client request hanging")
	}
}
