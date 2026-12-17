package cmd

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bestruirui/octopus/internal/conf"
	"github.com/bestruirui/octopus/internal/db"
	"github.com/spf13/cobra"
	"github.com/spf13/viper"
)

func TestStartRejectsMalformedConfigBeforeRun(t *testing.T) {
	previousFile, previousConfig := cfgFile, conf.AppConfig
	t.Cleanup(func() {
		cfgFile, conf.AppConfig = previousFile, previousConfig
		viper.Reset()
	})
	viper.Reset()
	path := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(path, []byte("{invalid json"), 0600); err != nil {
		t.Fatal(err)
	}
	root := &cobra.Command{Use: "test", SilenceUsage: true, SilenceErrors: true}
	command := *startCmd
	runCalled := false
	command.RunE = func(cmd *cobra.Command, args []string) error {
		runCalled = true
		return nil
	}
	root.AddCommand(&command)
	root.SetArgs([]string{"start", "--config", path})
	if err := root.Execute(); err == nil || !strings.Contains(err.Error(), "load config") {
		t.Fatalf("configuration error was not propagated: %v", err)
	}
	if runCalled {
		t.Fatal("runtime started after configuration failed")
	}
}

func TestStartFailureClosesDatabase(t *testing.T) {
	previous := conf.AppConfig
	t.Cleanup(func() { conf.AppConfig = previous })
	for _, failure := range []string{"user init", "server start"} {
		t.Run(failure, func(t *testing.T) {
			dir := t.TempDir()
			conf.AppConfig.Database = conf.Database{Type: "sqlite", Path: filepath.Join(dir, "data.db")}
			conf.AppConfig.Server = conf.Server{Host: "127.0.0.1", Port: 0}
			passwordFile := filepath.Join(dir, "initial-password")
			if failure == "server start" {
				if err := os.WriteFile(passwordFile, []byte("module-test-password"), 0600); err != nil {
					t.Fatal(err)
				}
				occupied, err := net.Listen("tcp", "127.0.0.1:0")
				if err != nil {
					t.Fatal(err)
				}
				defer occupied.Close()
				conf.AppConfig.Server.Port = occupied.Addr().(*net.TCPAddr).Port
			}
			t.Setenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE", passwordFile)
			if err := runStart(); err == nil || !strings.Contains(err.Error(), failure) {
				t.Fatalf("startup did not propagate %s failure: %v", failure, err)
			}
			if db.GetDB() == nil {
				t.Fatal("test never opened the database")
			}
			sqlDB, err := db.GetDB().DB()
			if err != nil {
				t.Fatal(err)
			}
			if err := sqlDB.Ping(); err == nil {
				_ = db.Close()
				t.Fatal("failed startup left database connections open")
			}
		})
	}
}
