package model

import "testing"

func TestDefaultRequestLogSettingKeepsExistingBehavior(t *testing.T) {
	for _, setting := range DefaultSettings() {
		if setting.Key == SettingKeyRequestLogEnabled {
			if setting.Value != "true" {
				t.Fatalf("request log default = %q, want true", setting.Value)
			}
			return
		}
	}
	t.Fatal("request log setting is missing from defaults")
}

func TestRequestLogSettingValidation(t *testing.T) {
	for _, tc := range []struct {
		value string
		valid bool
	}{
		{value: "true", valid: true},
		{value: "false", valid: true},
		{value: "not-a-bool", valid: false},
	} {
		err := (&Setting{Key: SettingKeyRequestLogEnabled, Value: tc.value}).Validate()
		if (err == nil) != tc.valid {
			t.Errorf("Validate(%q) error = %v, want valid=%v", tc.value, err, tc.valid)
		}
	}
}
