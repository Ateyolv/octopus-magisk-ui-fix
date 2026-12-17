package server

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/bestruirui/octopus/internal/conf"
	_ "github.com/bestruirui/octopus/internal/server/handlers"
	"github.com/bestruirui/octopus/internal/server/middleware"
	"github.com/bestruirui/octopus/internal/server/resp"
	"github.com/bestruirui/octopus/internal/server/router"
	"github.com/bestruirui/octopus/static"
	"github.com/charmbracelet/log"
	"github.com/gin-gonic/gin"
)

var httpSrv *http.Server

const shutdownTimeout = 10 * time.Second

func Start() error {
	addr := net.JoinHostPort(conf.AppConfig.Server.Host, strconv.Itoa(conf.AppConfig.Server.Port))
	// Bind synchronously: a port conflict must fail startup rather than leaving a
	// process alive without an HTTP listener. Do this before consuming the routes.
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("listen on %s: %w", addr, err)
	}
	if conf.IsDebug() {
		gin.SetMode(gin.DebugMode)
	} else {
		gin.SetMode(gin.ReleaseMode)
	}

	r := gin.New()
	r.Use(gin.CustomRecovery(func(c *gin.Context, _ any) {
		resp.Error(c, http.StatusInternalServerError, resp.ErrInternalServer)
		c.Abort()
	}))

	if conf.IsDebug() {
		r.Use(middleware.Logger())
	}
	r.Use(middleware.Cors())
	// Register before the static middleware so readiness never depends on assets.
	r.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok", "version": conf.Version})
	})
	r.Use(middleware.StaticEmbed("/", static.StaticFS))

	if err := router.RegisterAll(r); err != nil {
		_ = listener.Close()
		return err
	}

	srv := &http.Server{Addr: listener.Addr().String(), Handler: r}
	httpSrv = srv
	go func() {
		if err := srv.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Errorf("http server serve error: %v", err)
		}
	}()
	return nil
}

func Close() error {
	return shutdownServer(httpSrv, shutdownTimeout)
}

func shutdownServer(srv *http.Server, timeout time.Duration) error {
	if srv == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		// A stalled or long-running stream must not block service termination forever.
		return errors.Join(err, srv.Close())
	}
	return nil
}
