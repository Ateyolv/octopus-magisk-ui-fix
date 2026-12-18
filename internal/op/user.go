package op

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/bestruirui/octopus/internal/db"
	"github.com/bestruirui/octopus/internal/model"
	"github.com/charmbracelet/log"
	"gorm.io/gorm"
)

var userCache model.User

func UserInit() error {
	var user model.User
	if err := db.GetDB().First(&user).Error; err == nil {
		userCache = user
		return nil
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return fmt.Errorf("failed to load user: %w", err)
	}

	password, err := initialAdminPassword()
	if err != nil {
		return err
	}
	user = model.User{Username: "admin", Password: password}
	if err := user.HashPassword(); err != nil {
		return err
	}
	if err := db.GetDB().Create(&user).Error; err != nil {
		return err
	}
	userCache = user
	log.Info("initial user admin created")
	return nil
}

// initialAdminPassword is only consulted when no user exists. Keep the upstream
// default for deployments that have not opted into password-file provisioning.
func initialAdminPassword() (string, error) {
	path := os.Getenv("OCTOPUS_INITIAL_ADMIN_PASSWORD_FILE")
	if path == "" {
		return "admin", nil
	}
	before, err := os.Lstat(path)
	if err != nil {
		return "", fmt.Errorf("failed to inspect initial admin password file: %w", err)
	}
	if err := validatePasswordFile(before); err != nil {
		return "", err
	}
	file, err := os.Open(path)
	if err != nil {
		return "", fmt.Errorf("failed to open initial admin password file: %w", err)
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil {
		return "", fmt.Errorf("failed to inspect opened password file: %w", err)
	}
	// Check the opened inode and the path again so replacing the file or swapping
	// the final path component for a symlink during open is also rejected.
	after, err := os.Lstat(path)
	if err != nil || !os.SameFile(before, opened) || !os.SameFile(opened, after) {
		return "", fmt.Errorf("initial admin password file changed while opening")
	}
	if err := validatePasswordFile(opened); err != nil {
		return "", err
	}
	if err := validatePasswordFile(after); err != nil {
		return "", err
	}
	// Bound reads even when a misconfigured file contains much more than a password.
	content, err := io.ReadAll(io.LimitReader(file, 4097))
	if err != nil {
		return "", fmt.Errorf("failed to read initial admin password file: %w", err)
	}
	if len(content) > 4096 {
		return "", fmt.Errorf("initial admin password file is too large")
	}
	password := strings.TrimSpace(string(content))
	if len(password) < 12 || len(password) > 72 {
		return "", fmt.Errorf("initial admin password must contain 12 to 72 bytes after trimming whitespace")
	}
	return password, nil
}

func validatePasswordFile(info os.FileInfo) error {
	if !info.Mode().IsRegular() {
		return fmt.Errorf("initial admin password file must be a regular file, not a symlink")
	}
	if info.Mode().Perm() & ^os.FileMode(0600) != 0 || info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) != 0 {
		return fmt.Errorf("initial admin password file permissions must not exceed 0600")
	}
	return nil
}

func UserChangePassword(oldPassword, newPassword string) error {
	if err := userCache.ComparePassword(oldPassword); err != nil {
		return fmt.Errorf("incorrect old password: %w", err)
	}

	userCache.Password = newPassword
	if err := userCache.HashPassword(); err != nil {
		return fmt.Errorf("failed to hash new password: %w", err)
	}

	if err := db.GetDB().Model(&userCache).Update("password", userCache.Password).Error; err != nil {
		return fmt.Errorf("failed to update password: %w", err)
	}

	return nil
}

func UserChangeUsername(newUsername string) error {
	if userCache.Username == newUsername {
		return fmt.Errorf("new username is the same as the old username")
	}
	userCache.Username = newUsername
	if err := db.GetDB().Model(&userCache).Update("username", userCache.Username).Error; err != nil {
		return fmt.Errorf("failed to update username: %w", err)
	}
	return nil
}

func UserVerify(username, password string) error {
	if username != userCache.Username {
		return fmt.Errorf("incorrect username")
	}
	if err := userCache.ComparePassword(password); err != nil {
		return fmt.Errorf("incorrect password")
	}
	return nil
}

func UserGet() model.User {
	return userCache
}
