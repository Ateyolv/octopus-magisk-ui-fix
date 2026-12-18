package cmd

import (
	"errors"
	"fmt"

	"github.com/bestruirui/octopus/internal/conf"
	"github.com/bestruirui/octopus/internal/db"
	"github.com/bestruirui/octopus/internal/op"
	"github.com/bestruirui/octopus/internal/server"
	"github.com/bestruirui/octopus/internal/task"
	"github.com/bestruirui/octopus/internal/utils/shutdown"
	"github.com/charmbracelet/log"
	"github.com/spf13/cobra"
)

var cfgFile string

var startCmd = &cobra.Command{
	Use:   "start",
	Short: "Start " + conf.APP_NAME,
	PreRunE: func(cmd *cobra.Command, args []string) error {
		conf.PrintBanner()
		if err := conf.Load(cfgFile); err != nil {
			return fmt.Errorf("load config: %w", err)
		}
		if level, err := log.ParseLevel(conf.AppConfig.Log.Level); err == nil {
			log.SetLevel(level)
		}
		return nil
	},
	RunE: func(cmd *cobra.Command, args []string) error {
		return runStart()
	},
}

func runStart() (err error) {
	shutdown.Init(log.Default())
	var cleanups []func() error
	registerCleanup := func(fn func() error) {
		cleanups = append(cleanups, fn)
		shutdown.Register(fn)
	}
	// Listen handles the normal signal path. On startup errors, unwind resources
	// here and return the error to Cobra so the process exits with status 1.
	defer func() {
		if err != nil {
			for i := len(cleanups) - 1; i >= 0; i-- {
				if cleanupErr := cleanups[i](); cleanupErr != nil {
					err = errors.Join(err, fmt.Errorf("startup cleanup: %w", cleanupErr))
				}
			}
		}
	}()
	// InitDB can fail after opening a connection (for example during migration).
	registerCleanup(func() error {
		if db.GetDB() == nil {
			return nil
		}
		return db.Close()
	})
	if err := db.InitDB(conf.AppConfig.Database.Type, conf.AppConfig.Database.Path, conf.IsDebug()); err != nil {
		return fmt.Errorf("database init: %w", err)
	}
	if err := op.InitCache(); err != nil {
		return fmt.Errorf("cache init: %w", err)
	}
	registerCleanup(op.SaveCache)
	if err := op.UserInit(); err != nil {
		return fmt.Errorf("user init: %w", err)
	}
	if err := server.Start(); err != nil {
		return fmt.Errorf("server start: %w", err)
	}
	registerCleanup(server.Close)
	task.Init()
	go task.RUN()
	shutdown.Listen()
	return nil
}

func init() {
	startCmd.PersistentFlags().StringVar(&cfgFile, "config", "", "config file (default is ./data/config.json)")
	rootCmd.AddCommand(startCmd)
}
