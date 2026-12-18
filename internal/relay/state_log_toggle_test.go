package relay

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/bestruirui/octopus/internal/db"
	"github.com/bestruirui/octopus/internal/model"
	"github.com/bestruirui/octopus/internal/op"
)

func TestRequestLogSettingControlsCapture(t *testing.T) {
	if err := db.InitDB("sqlite", filepath.Join(t.TempDir(), "request-log-setting.db"), false); err != nil {
		t.Fatal(err)
	}
	if err := op.InitCache(); err != nil {
		t.Fatal(err)
	}
	Clear()
	var created []*RequestState
	t.Cleanup(func() {
		for _, request := range created {
			CancelRequest(request.ID)
		}
		mu.Lock()
		for _, request := range created {
			delete(requests, request.ID)
		}
		mu.Unlock()
		Clear()
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})

	if err := op.SettingSetString(model.SettingKeyRequestLogEnabled, "false"); err != nil {
		t.Fatal(err)
	}
	_, updates := OpenRequestStream()
	defer CloseRequestStream(updates)

	disabled := newRequestState(context.Background(), "mobile-test", "", 0, model.ProtocolOpenAIChatCompletion, "private request body", 0)
	created = append(created, disabled)
	if disabled.captureLog || disabled.requestBody != "" {
		t.Fatalf("disabled logging captured request: capture=%v body=%q", disabled.captureLog, disabled.requestBody)
	}
	disabled.startRound(nil, "provider", "model", model.ProtocolOpenAIChatCompletion)
	disabled.finishRound("private upstream error")
	disabled.addOutput()
	if len(disabled.RetryErrors) != 0 || disabled.OutputChars != 0 {
		t.Fatalf("disabled logging retained display data: %+v", disabled)
	}
	if body := RequestBody(disabled.ID); body != "" {
		t.Fatalf("disabled log request body = %q", body)
	}
	select {
	case update := <-updates:
		t.Fatalf("disabled request was published to log stream: %+v", update)
	default:
	}

	if err := op.SettingSetString(model.SettingKeyRequestLogEnabled, "true"); err != nil {
		t.Fatal(err)
	}
	enabled := newRequestState(context.Background(), "mobile-test", "", 0, model.ProtocolOpenAIChatCompletion, "recorded request body", 0)
	created = append(created, enabled)
	if !enabled.captureLog || enabled.requestBody != "recorded request body" {
		t.Fatalf("enabled logging did not capture request: capture=%v body=%q", enabled.captureLog, enabled.requestBody)
	}
	select {
	case update := <-updates:
		if update.ID != enabled.ID {
			t.Fatalf("log stream request id = %d, want %d", update.ID, enabled.ID)
		}
	default:
		t.Fatal("enabled request was not published to log stream")
	}
}
