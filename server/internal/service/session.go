package service

import (
	"errors"
	"fmt"
	"time"

	"sso-server/internal/database"

	"gorm.io/gorm"
)

// SessionService manages user sessions.
type SessionService struct {
	db            *gorm.DB
	sessionExpiry time.Duration
}

// NewSessionService creates a new SessionService.
func NewSessionService(db *gorm.DB, sessionExpiry time.Duration) *SessionService {
	return &SessionService{
		db:            db,
		sessionExpiry: sessionExpiry,
	}
}

// GetUserSessions returns all active sessions for a user.
func (s *SessionService) GetUserSessions(userID string) ([]database.Session, error) {
	var sessions []database.Session
	err := s.db.Where("user_id = ? AND expires_at > ?", userID, time.Now()).
		Order("last_active_at DESC").
		Find(&sessions).Error
	if err != nil {
		return nil, fmt.Errorf("find sessions: %w", err)
	}
	return sessions, nil
}

// RevokeSession deletes a specific session belonging to a user.
func (s *SessionService) RevokeSession(userID, sessionID string) error {
	result := s.db.Where("id = ? AND user_id = ?", sessionID, userID).Delete(&database.Session{})
	if result.Error != nil {
		return fmt.Errorf("delete session: %w", result.Error)
	}
	if result.RowsAffected == 0 {
		return errors.New("session not found")
	}
	return nil
}

// RevokeAllSessions deletes all sessions for a user except the current one.
func (s *SessionService) RevokeAllSessions(userID, exceptSessionID string) error {
	result := s.db.Where("user_id = ? AND id != ?", userID, exceptSessionID).Delete(&database.Session{})
	if result.Error != nil {
		return fmt.Errorf("delete sessions: %w", result.Error)
	}
	return nil
}

// CleanExpiredSessions removes sessions past their expiry time.
func (s *SessionService) CleanExpiredSessions() error {
	result := s.db.Where("expires_at < ?", time.Now()).Delete(&database.Session{})
	if result.Error != nil {
		return fmt.Errorf("clean expired sessions: %w", result.Error)
	}
	return nil
}

// RevokeAllUserSessions deletes all sessions for a user.
func (s *SessionService) RevokeAllUserSessions(userID string) error {
	result := s.db.Where("user_id = ?", userID).Delete(&database.Session{})
	if result.Error != nil {
		return fmt.Errorf("delete all user sessions: %w", result.Error)
	}
	return nil
}

// GetSessionIPHistory returns the IP history for a specific session.
func (s *SessionService) GetSessionIPHistory(sessionID string) ([]database.SessionIPHistory, error) {
	var history []database.SessionIPHistory
	err := s.db.Where("session_id = ?", sessionID).Order("created_at DESC").Find(&history).Error
	if err != nil {
		return nil, fmt.Errorf("find session ip history: %w", err)
	}
	return history, nil
}

