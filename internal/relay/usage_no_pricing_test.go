package relay

import (
	"testing"

	"github.com/bestruirui/octopus/internal/model"
	"github.com/looplj/axonhub/llm"
)

func TestUsageMetricsKeepsTokensWithoutPricing(t *testing.T) {
	usage := &llm.Usage{
		PromptTokens:     120,
		CompletionTokens: 35,
		PromptTokensDetails: &llm.PromptTokensDetails{
			CachedTokens:      28,
			WriteCachedTokens: 7,
		},
	}

	got := usageMetrics(usage)
	want := model.StatsMetrics{
		InputToken:      120,
		CachedToken:     28,
		CacheWriteToken: 7,
		OutputToken:     35,
	}
	if got != want {
		t.Fatalf("usageMetrics() = %+v, want token/cache metrics without pricing %+v", got, want)
	}
	if got.InputCost != 0 || got.OutputCost != 0 {
		t.Fatalf("usageMetrics() calculated pricing: input=%v output=%v", got.InputCost, got.OutputCost)
	}
}

func TestUsageMetricsWithoutUsageReturnsZero(t *testing.T) {
	if got := usageMetrics(nil); got != (model.StatsMetrics{}) {
		t.Fatalf("usageMetrics(nil) = %+v, want zero metrics", got)
	}
}
