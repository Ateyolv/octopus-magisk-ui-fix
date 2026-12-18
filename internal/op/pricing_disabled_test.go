package op

import (
	"context"
	"path/filepath"
	"testing"

	"github.com/bestruirui/octopus/internal/db"
	"github.com/bestruirui/octopus/internal/model"
)

func TestPricingDisabledPreservesLegacyDataAndBackupRoundTrip(t *testing.T) {
	ctx := context.Background()

	// These package-level caches are shared with other op tests. Keep this test
	// serial and restore their previous contents so its temporary database does
	// not leak API keys into later tests.
	previousKeys := apiKeyCache.GetAll()
	previousKeyIDs := apiKeyIDMap.GetAll()
	apiKeyCache.Clear()
	apiKeyIDMap.Clear()
	dbOpen := false
	t.Cleanup(func() {
		if dbOpen {
			if err := db.Close(); err != nil {
				t.Errorf("close test database: %v", err)
			}
		}
		apiKeyCache.Clear()
		apiKeyIDMap.Clear()
		for id, key := range previousKeys {
			apiKeyCache.Set(id, key)
		}
		for value, id := range previousKeyIDs {
			apiKeyIDMap.Set(value, id)
		}
	})

	firstDB := filepath.Join(t.TempDir(), "pricing-source.db")
	if err := db.InitDB("sqlite", firstDB, false); err != nil {
		t.Fatal(err)
	}
	dbOpen = true

	legacyKey := model.APIKey{
		Name: "legacy-key", APIKey: "sk-legacy-pricing-test", Enabled: true,
		MaxCost: 31.25,
	}
	if err := db.GetDB().Create(&legacyKey).Error; err != nil {
		t.Fatal(err)
	}
	legacyLLM := model.LLMInfo{
		Name:     "legacy-model",
		LLMPrice: model.LLMPrice{Input: 1.25, Output: 2.5, CacheRead: 0.25, CacheWrite: 0.5},
	}
	if err := db.GetDB().Create(&legacyLLM).Error; err != nil {
		t.Fatal(err)
	}
	legacyTotal := model.StatsTotal{
		ID: 1,
		StatsMetrics: model.StatsMetrics{
			InputToken: 100, CachedToken: 20, CacheWriteToken: 5, OutputToken: 40,
			InputCost: 3.125, OutputCost: 6.25,
		},
	}
	if err := db.GetDB().Create(&legacyTotal).Error; err != nil {
		t.Fatal(err)
	}
	legacyDaily := model.StatsDaily{
		Date:         "20261218",
		StatsMetrics: model.StatsMetrics{InputCost: 0.75, OutputCost: 1.5},
	}
	if err := db.GetDB().Create(&legacyDaily).Error; err != nil {
		t.Fatal(err)
	}
	legacyKeyStats := model.StatsAPIKey{
		APIKeyID:     legacyKey.ID,
		StatsMetrics: model.StatsMetrics{InputCost: 2.25, OutputCost: 4.5},
	}
	if err := db.GetDB().Create(&legacyKeyStats).Error; err != nil {
		t.Fatal(err)
	}

	if err := apiKeyRefreshCache(ctx); err != nil {
		t.Fatal(err)
	}
	// An older client may still send max_cost while editing. The stored legacy
	// value must win; new keys must not accept a cost quota.
	updatedKey := model.APIKey{ID: legacyKey.ID, Name: "legacy-key-updated", MaxCost: 999}
	if err := APIKeyUpdate(&updatedKey, ctx); err != nil {
		t.Fatal(err)
	}
	if updatedKey.MaxCost != legacyKey.MaxCost {
		t.Fatalf("APIKeyUpdate max_cost = %v, want preserved legacy value %v", updatedKey.MaxCost, legacyKey.MaxCost)
	}
	var storedUpdatedKey model.APIKey
	if err := db.GetDB().First(&storedUpdatedKey, legacyKey.ID).Error; err != nil {
		t.Fatal(err)
	}
	if storedUpdatedKey.MaxCost != legacyKey.MaxCost {
		t.Fatalf("stored API key max_cost = %v, want %v", storedUpdatedKey.MaxCost, legacyKey.MaxCost)
	}

	newKey := model.APIKey{Name: "new-key", APIKey: "sk-new-pricing-test", Enabled: true, MaxCost: 999}
	if err := APIKeyCreate(&newKey, ctx); err != nil {
		t.Fatal(err)
	}
	if newKey.MaxCost != 0 {
		t.Fatalf("new API key max_cost = %v, want 0", newKey.MaxCost)
	}
	var storedNewKey model.APIKey
	if err := db.GetDB().First(&storedNewKey, newKey.ID).Error; err != nil {
		t.Fatal(err)
	}
	if storedNewKey.MaxCost != 0 {
		t.Fatalf("stored new API key max_cost = %v, want 0", storedNewKey.MaxCost)
	}

	dump, err := DBExportAll(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(dump.LLMInfos) != 1 || dump.LLMInfos[0].Name != legacyLLM.Name || dump.LLMInfos[0].LLMPrice != legacyLLM.LLMPrice {
		t.Fatalf("legacy model pricing missing or changed in backup: %+v", dump.LLMInfos)
	}
	if len(dump.APIKeys) != 2 {
		t.Fatalf("API keys in backup = %d, want 2", len(dump.APIKeys))
	}
	if got := backupAPIKeyCost(t, dump.APIKeys, legacyKey.APIKey); got != legacyKey.MaxCost {
		t.Fatalf("legacy API key max_cost in backup = %v, want %v", got, legacyKey.MaxCost)
	}
	if got := backupAPIKeyCost(t, dump.APIKeys, newKey.APIKey); got != 0 {
		t.Fatalf("new API key max_cost in backup = %v, want 0", got)
	}
	if len(dump.StatsTotal) != 1 || dump.StatsTotal[0].InputCost != legacyTotal.InputCost || dump.StatsTotal[0].OutputCost != legacyTotal.OutputCost {
		t.Fatalf("legacy total costs missing or changed in backup: %+v", dump.StatsTotal)
	}
	if len(dump.StatsDaily) != 1 || dump.StatsDaily[0].InputCost != legacyDaily.InputCost || dump.StatsDaily[0].OutputCost != legacyDaily.OutputCost {
		t.Fatalf("legacy daily costs missing or changed in backup: %+v", dump.StatsDaily)
	}
	if len(dump.StatsAPIKey) != 1 || dump.StatsAPIKey[0].InputCost != legacyKeyStats.InputCost || dump.StatsAPIKey[0].OutputCost != legacyKeyStats.OutputCost {
		t.Fatalf("legacy API key costs missing or changed in backup: %+v", dump.StatsAPIKey)
	}

	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	dbOpen = false
	secondDB := filepath.Join(t.TempDir(), "pricing-restore.db")
	if err := db.InitDB("sqlite", secondDB, false); err != nil {
		t.Fatal(err)
	}
	dbOpen = true
	if _, err := DBImportIncremental(ctx, dump); err != nil {
		t.Fatal(err)
	}

	var importedLLM model.LLMInfo
	if err := db.GetDB().First(&importedLLM, "name = ?", legacyLLM.Name).Error; err != nil {
		t.Fatal(err)
	}
	if importedLLM.LLMPrice != legacyLLM.LLMPrice {
		t.Fatalf("restored model pricing = %+v, want %+v", importedLLM.LLMPrice, legacyLLM.LLMPrice)
	}
	var importedLegacyKey, importedNewKey model.APIKey
	if err := db.GetDB().First(&importedLegacyKey, "api_key = ?", legacyKey.APIKey).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.GetDB().First(&importedNewKey, "api_key = ?", newKey.APIKey).Error; err != nil {
		t.Fatal(err)
	}
	if importedLegacyKey.MaxCost != legacyKey.MaxCost || importedNewKey.MaxCost != 0 {
		t.Fatalf("restored API key max_cost values = %v, %v; want %v, 0", importedLegacyKey.MaxCost, importedNewKey.MaxCost, legacyKey.MaxCost)
	}

	var importedTotal model.StatsTotal
	if err := db.GetDB().First(&importedTotal, "id = ?", legacyTotal.ID).Error; err != nil {
		t.Fatal(err)
	}
	assertBackupCosts(t, "total", importedTotal.StatsMetrics, legacyTotal.StatsMetrics)
	var importedDaily model.StatsDaily
	if err := db.GetDB().First(&importedDaily, "date = ?", legacyDaily.Date).Error; err != nil {
		t.Fatal(err)
	}
	assertBackupCosts(t, "daily", importedDaily.StatsMetrics, legacyDaily.StatsMetrics)
	var importedKeyStats model.StatsAPIKey
	if err := db.GetDB().First(&importedKeyStats, "api_key_id = ?", legacyKeyStats.APIKeyID).Error; err != nil {
		t.Fatal(err)
	}
	assertBackupCosts(t, "API key", importedKeyStats.StatsMetrics, legacyKeyStats.StatsMetrics)
}

func backupAPIKeyCost(t *testing.T, keys []model.APIKey, value string) float64 {
	t.Helper()
	for _, key := range keys {
		if key.APIKey == value {
			return key.MaxCost
		}
	}
	t.Fatalf("API key %q missing from backup", value)
	return 0
}

func assertBackupCosts(t *testing.T, label string, got, want model.StatsMetrics) {
	t.Helper()
	if got.InputCost != want.InputCost || got.OutputCost != want.OutputCost {
		t.Fatalf("restored %s costs = (%v, %v), want (%v, %v)", label, got.InputCost, got.OutputCost, want.InputCost, want.OutputCost)
	}
}
