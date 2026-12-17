package op

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/bestruirui/octopus/internal/db"
	"github.com/bestruirui/octopus/internal/model"
)

func writeInitialPassword(t *testing.T, content string, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "initial-password")
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestInitialAdminPasswordValidation(t *testing.T) {
	for _, tc := range []struct {
		name    string
		content string
		mode    os.FileMode
		want    string
		wantErr bool
	}{
		{name: "minimum", content: "abcdefghijkl", mode: 0600, want: "abcdefghijkl"},
		{name: "newline", content: "abcdefghijkl\r\n", mode: 0600, want: "abcdefghijkl"},
		{name: "read only", content: "abcdefghijkl", mode: 0400, want: "abcdefghijkl"},
		{name: "maximum", content: strings.Repeat("a", 72), mode: 0600, want: strings.Repeat("a", 72)},
		{name: "empty", content: "", mode: 0600, wantErr: true},
		{name: "whitespace", content: " \r\n\t", mode: 0600, wantErr: true},
		{name: "too short", content: "abcdefghijk", mode: 0600, wantErr: true},
		{name: "too long", content: strings.Repeat("a", 73), mode: 0600, wantErr: true},
		{name: "byte limit", content: strings.Repeat("界", 25), mode: 0600, wantErr: true},
		{name: "oversized file", content: strings.Repeat(" ", 4097) + "abcdefghijkl", mode: 0600, wantErr: true},
		{name: "group readable", content: "abcdefghijkl", mode: 0640, wantErr: true},
		{name: "world readable", content: "abcdefghijkl", mode: 0644, wantErr: true},
		{name: "owner executable", content: "abcdefghijkl", mode: 0700, wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if runtime.GOOS == "windows" && tc.wantErr && tc.mode != 0600 {
				t.Skip("POSIX file permission semantics")
			}
			t.Setenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE", writeInitialPassword(t, tc.content, tc.mode))
			got, err := initialAdminPassword()
			if (err != nil) != tc.wantErr {
				t.Fatalf("unexpected validation result: %v", err)
			}
			if !tc.wantErr && got != tc.want {
				t.Fatal("loaded password does not match the provisioned value")
			}
		})
	}
	t.Run("unset retains upstream default", func(t *testing.T) {
		t.Setenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE", "")
		got, err := initialAdminPassword()
		if err != nil || got != "admin" {
			t.Fatalf("default provisioning failed: %v", err)
		}
	})
	t.Run("directory", func(t *testing.T) {
		t.Setenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE", t.TempDir())
		if _, err := initialAdminPassword(); err == nil {
			t.Fatal("directory accepted as a password file")
		}
	})
	t.Run("symlink", func(t *testing.T) {
		target := writeInitialPassword(t, "abcdefghijkl", 0600)
		link := filepath.Join(t.TempDir(), "link")
		if err := os.Symlink(target, link); err != nil {
			t.Skipf("symlinks unavailable: %v", err)
		}
		t.Setenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE", link)
		if _, err := initialAdminPassword(); err == nil {
			t.Fatal("symlink accepted as a password file")
		}
	})
}

func setupInitialUserDB(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "users.db")
	if err := db.InitDB("sqlite", path, false); err != nil {
		t.Fatal(err)
	}
	previous := userCache
	userCache = model.User{}
	t.Cleanup(func() {
		_ = db.Close()
		userCache = previous
	})
	return path
}

func TestUserInitProvisioningFailureDoesNotCreateUser(t *testing.T) {
	setupInitialUserDB(t)
	for _, tc := range []struct {
		name string
		path string
	}{
		{name: "missing", path: filepath.Join(t.TempDir(), "missing")},
		{name: "empty", path: writeInitialPassword(t, "", 0600)},
		{name: "short", path: writeInitialPassword(t, "short", 0600)},
		{name: "wide permissions", path: writeInitialPassword(t, "abcdefghijkl", 0644)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if runtime.GOOS == "windows" && tc.name == "wide permissions" {
				t.Skip("POSIX file permission semantics")
			}
			t.Setenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE", tc.path)
			if err := UserInit(); err == nil {
				t.Fatal("invalid initial password did not fail startup")
			}
			var count int64
			if err := db.GetDB().Model(&model.User{}).Count(&count).Error; err != nil || count != 0 {
				t.Fatalf("failed provisioning changed users: count=%d err=%v", count, err)
			}
		})
	}
}

func TestUserInitRestartDoesNotResetExistingPassword(t *testing.T) {
	dbPath := setupInitialUserDB(t)
	t.Setenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE", writeInitialPassword(t, "first-password-value\n", 0600))
	if err := UserInit(); err != nil {
		t.Fatal(err)
	}
	first := userCache
	if err := first.ComparePassword("first-password-value"); err != nil {
		t.Fatal("provisioned password was not hashed correctly")
	}
	if err := UserChangePassword("first-password-value", "changed-password-value"); err != nil {
		t.Fatal(err)
	}
	changedHash := userCache.Password
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if err := db.InitDB("sqlite", dbPath, false); err != nil {
		t.Fatal(err)
	}
	userCache = model.User{}
	// The bootstrap file is allowed to be removed after the first successful start.
	t.Setenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE", filepath.Join(t.TempDir(), "removed"))
	if err := UserInit(); err != nil {
		t.Fatalf("existing user unexpectedly required bootstrap file: %v", err)
	}
	if userCache.ID != first.ID || userCache.Password != changedHash {
		t.Fatal("restart reset an existing user")
	}
	if err := UserVerify("admin", "changed-password-value"); err != nil {
		t.Fatal("changed password was not preserved after reopening database")
	}
	var count int64
	if err := db.GetDB().Model(&model.User{}).Count(&count).Error; err != nil || count != 1 {
		t.Fatalf("restart duplicated users: count=%d err=%v", count, err)
	}
}

func TestUserInitDatabaseErrorDoesNotProvision(t *testing.T) {
	setupInitialUserDB(t)
	if err := db.GetDB().Migrator().DropTable(&model.User{}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE", filepath.Join(t.TempDir(), "missing"))
	if err := UserInit(); err == nil || !strings.Contains(err.Error(), "failed to load user") {
		t.Fatalf("database error was mistaken for a missing user: %v", err)
	}
}
