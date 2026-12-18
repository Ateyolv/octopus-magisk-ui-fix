package relay

import (
	"bytes"
	"context"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bestruirui/octopus/internal/model"
)

func TestRewriteImageMultipartModelPreservesImageAndBoundary(t *testing.T) {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if err := writer.WriteField("model", "group-name"); err != nil {
		t.Fatal(err)
	}
	file, err := writer.CreateFormFile("image", "input.png")
	if err != nil {
		t.Fatal(err)
	}
	const imageBytes = "fake-png-payload"
	if _, err := io.WriteString(file, imageBytes); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	contentType := writer.FormDataContentType()

	rewritten, rewrittenContentType, err := rewriteImageMultipartModel(body.Bytes(), contentType, "upstream-model")
	if err != nil {
		t.Fatal(err)
	}
	_, originalParams, err := mime.ParseMediaType(contentType)
	if err != nil {
		t.Fatal(err)
	}
	_, rewrittenParams, err := mime.ParseMediaType(rewrittenContentType)
	if err != nil {
		t.Fatal(err)
	}
	if rewrittenParams["boundary"] != originalParams["boundary"] {
		t.Fatalf("multipart boundary changed: got %q want %q", rewrittenParams["boundary"], originalParams["boundary"])
	}
	form, err := multipart.NewReader(bytes.NewReader(rewritten), rewrittenParams["boundary"]).ReadForm(1 << 20)
	if err != nil {
		t.Fatal(err)
	}
	defer form.RemoveAll()
	if got := form.Value["model"]; len(got) != 1 || got[0] != "upstream-model" {
		t.Fatalf("rewritten model = %v", got)
	}
	image, err := form.File["image"][0].Open()
	if err != nil {
		t.Fatal(err)
	}
	defer image.Close()
	actual, err := io.ReadAll(image)
	if err != nil {
		t.Fatal(err)
	}
	if string(actual) != imageBytes {
		t.Fatalf("image payload changed: %q", actual)
	}
}

func TestRewriteImageMultipartModelRequiresModelField(t *testing.T) {
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	if err := writer.WriteField("prompt", "draw"); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	if _, _, err := rewriteImageMultipartModel(body.Bytes(), writer.FormDataContentType(), "upstream-model"); err == nil {
		t.Fatal("expected missing model field error")
	}
}

func TestSendImageUpstreamUsesChannelPathQueryAuthAndClientHeader(t *testing.T) {
	const requestBody = `{"model":"upstream-model","prompt":"draw"}`
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/custom/images/create" || r.URL.RawQuery != "quality=high" {
			t.Errorf("upstream request target = %s %s?%s", r.Method, r.URL.Path, r.URL.RawQuery)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer secret-key" {
			t.Errorf("Authorization = %q", got)
		}
		if got := r.Header.Get("X-Client-Trace"); got != "trace-123" {
			t.Errorf("X-Client-Trace = %q", got)
		}
		if got := r.Header.Get("Content-Type"); got != "application/json" {
			t.Errorf("Content-Type = %q", got)
		}
		got, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("read request body: %v", err)
		}
		if string(got) != requestBody {
			t.Errorf("request body = %q", got)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"data":[]}`)
	}))
	defer server.Close()

	response, err := sendImageUpstream(
		context.Background(), server.Client(),
		model.Channel{
			ChannelConfig: model.ChannelConfig{
				BaseURL:                   server.URL,
				OpenAIImageGenerationPath: "/custom/images/create",
				CustomHeader:              []model.CustomHeader{{HeaderKey: "X-Client-Trace", HeaderValue: "{client_header:x-trace}"}},
			},
		},
		model.ChannelKey{ChannelKeyConfig: model.ChannelKeyConfig{Key: "secret-key"}},
		"application/json", "application/json", "quality=high",
		http.Header{"X-Trace": []string{"trace-123"}}, []byte(requestBody), "generations",
	)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", response.StatusCode)
	}
}

func TestImageUpstreamPathUsesConfiguredGenerationAndEditPaths(t *testing.T) {
	channel := model.Channel{ChannelConfig: model.ChannelConfig{
		OpenAIImageGenerationPath: "/vendor/generate",
		OpenAIImageEditPath:       "/vendor/edit",
	}}
	if got := imageUpstreamPath(channel, "generations"); got != "/vendor/generate" {
		t.Fatalf("generation path = %q", got)
	}
	if got := imageUpstreamPath(channel, "edits"); got != "/vendor/edit" {
		t.Fatalf("edit path = %q", got)
	}
	if strings.Contains(imageUpstreamPath(channel, "edits"), "generations") {
		t.Fatal("edit endpoint resolved to generation path")
	}
}
