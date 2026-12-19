package service

import (
	"os"
	"testing"
	"time"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func TestSessionIPHistory(t *testing.T) {
	// 1. Setup temp DB in memory (or temporary file) to keep it isolated
	dbFile := "./test_sso_ip.db"
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("Failed to open test DB: %v", err)
	}
	defer func() {
		// Close underlying connection and clean up file
		sqlDB, _ := db.DB()
		if sqlDB != nil {
			sqlDB.Close()
		}
		os.Remove(dbFile)
	}()

	// Run migrations
	err = db.AutoMigrate(&database.User{}, &database.Session{}, &database.SessionIPHistory{})
	if err != nil {
		t.Fatalf("Failed to automigrate: %v", err)
	}

	// 2. Setup Services
	ipService := NewIPService("", "") // Localhost lookup returns "本地内网"
	authService := NewAuthService(db, 24*time.Hour, ipService)
	sessionService := NewSessionService(db, 24*time.Hour)

	// 3. Create dummy user
	testUser := &database.User{
		ID:       uuid.New().String(),
		Username: "test_ip_user",
		Email:    "test_ip@example.com",
		IsActive: true,
	}
	if err := db.Create(testUser).Error; err != nil {
		t.Fatalf("Failed to create test user: %v", err)
	}

	// 4. Test session creation (Initial IP: 1.1.1.1)
	session, err := authService.CreateSession(testUser.ID, "1.1.1.1", "Mozilla/Test", "")
	if err != nil {
		t.Fatalf("Failed to create session: %v", err)
	}

	// Get history count
	var count int64
	db.Model(&database.SessionIPHistory{}).Where("session_id = ?", session.ID).Count(&count)
	if count != 1 {
		t.Errorf("Expected 1 history record initially, got %d", count)
	}

	// Check content of first record
	var hist database.SessionIPHistory
	db.Where("session_id = ?", session.ID).First(&hist)
	if hist.IPAddress != "1.1.1.1" {
		t.Errorf("Expected initial IP to be 1.1.1.1, got %s", hist.IPAddress)
	}

	// 5. Test ValidateSession with SAME IP (1.1.1.1)
	rawToken := session.TokenHash
	_, _, _, err = authService.ValidateSession(rawToken, "1.1.1.1", "")
	if err != nil {
		t.Fatalf("Failed to validate session: %v", err)
	}

	db.Model(&database.SessionIPHistory{}).Where("session_id = ?", session.ID).Count(&count)
	if count != 1 {
		t.Errorf("Expected 1 history record after validating same IP, got %d", count)
	}

	// 6. Test ValidateSession with DIFFERENT IP (2.2.2.2)
	_, _, _, err = authService.ValidateSession(rawToken, "2.2.2.2", "")
	if err != nil {
		t.Fatalf("Failed to validate session with new IP: %v", err)
	}

	db.Model(&database.SessionIPHistory{}).Where("session_id = ?", session.ID).Count(&count)
	if count != 2 {
		t.Errorf("Expected 2 history records after validating new IP, got %d", count)
	}

	// 7. Verify timeline endpoint logic
	historyList, err := sessionService.GetSessionIPHistory(session.ID)
	if err != nil {
		t.Fatalf("Failed to query IP history: %v", err)
	}

	if len(historyList) != 2 {
		t.Fatalf("Expected history length 2, got %d", len(historyList))
	}
	if historyList[0].IPAddress != "2.2.2.2" {
		t.Errorf("Expected latest record IP to be 2.2.2.2, got %s", historyList[0].IPAddress)
	}
	if historyList[1].IPAddress != "1.1.1.1" {
		t.Errorf("Expected original record IP to be 1.1.1.1, got %s", historyList[1].IPAddress)
	}
}
