package service

import (
	"context"
	"log"
	"time"

	"sso-server/internal/database"

	"gorm.io/gorm"
)

// CleanupService 负责周期性清理任务：过期会话、注销账号的到期物理删除、过期重置令牌与高频临时表。
type CleanupService struct {
	db             *gorm.DB
	sessionService *SessionService
	agentService   *AgentService
}

func NewCleanupService(db *gorm.DB, sessionService *SessionService) *CleanupService {
	return &CleanupService{db: db, sessionService: sessionService}
}

// SetAgentService 注入 AgentService，使周期清理同时覆盖设备码与委托记录。
func (s *CleanupService) SetAgentService(as *AgentService) {
	s.agentService = as
}

// DeleteCancelledUser 在单个事务中级联删除已到注销冷静期的用户及其全部关联数据，防止孤儿记录。
func (s *CleanupService) DeleteCancelledUser(u *database.User) error {
	return s.db.Transaction(func(tx *gorm.DB) error {
		related := []struct {
			model interface{}
			cond  string
		}{
			{&database.UserIdentity{}, "user_id = ?"},
			{&database.Session{}, "user_id = ?"},
			{&database.RefreshToken{}, "user_id = ?"},
			{&database.AuthorizationCode{}, "user_id = ?"},
			{&database.Consent{}, "user_id = ?"},
			{&database.UserPasskey{}, "user_id = ?"},
			{&database.PasswordHistory{}, "user_id = ?"},
			{&database.PasswordResetToken{}, "user_id = ?"},
			{&database.DeviceCode{}, "user_id = ?"},
			{&database.AgentDelegation{}, "user_id = ?"},
			{&database.LoginRelay{}, "user_id = ?"},
		}
		for _, rel := range related {
			if !tx.Migrator().HasTable(rel.model) {
				continue
			}
			if err := tx.Where(rel.cond, u.ID).Delete(rel.model).Error; err != nil {
				return err
			}
		}
		return tx.Delete(u).Error
	})
}

// PurgeExpiredCancelledUsers 删除所有 deletion_scheduled_at 已到期的注销账号。
func (s *CleanupService) PurgeExpiredCancelledUsers() int {
	var expiredUsers []database.User
	if err := s.db.Where("deletion_scheduled_at IS NOT NULL AND deletion_scheduled_at <= ?", time.Now()).Find(&expiredUsers).Error; err != nil {
		log.Printf("Failed to query cancelled users: %v", err)
		return 0
	}
	deleted := 0
	for i := range expiredUsers {
		u := expiredUsers[i]
		if err := s.DeleteCancelledUser(&u); err != nil {
			log.Printf("Failed to permanently delete user %s: %v", u.Username, err)
			continue
		}
		log.Printf("Permanently deleted cancelled user account and all related data: %s", u.Username)
		deleted++
	}
	return deleted
}

// Run 执行一轮完整清理（兼容无参数调用，内部自带 2 分钟超时上下文）。
func (s *CleanupService) Run() {
	s.RunWithContext(context.Background())
}

// RunWithContext 在受控超时上下文内执行一轮完整清理（含高频临时表与过期/吊销令牌）。
func (s *CleanupService) RunWithContext(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, 2*time.Minute)
	defer cancel()
	db := s.db.WithContext(ctx)
	now := time.Now()

	if s.sessionService != nil {
		if err := s.sessionService.CleanExpiredSessions(); err != nil {
			log.Printf("Failed to clean expired sessions: %v", err)
		}
	}
	if ctx.Err() != nil {
		return
	}
	s.PurgeExpiredCancelledUsers()

	// 清理过期或已使用的临时凭据表
	if err := db.Where("expires_at < ? OR used = ?", now, true).Delete(&database.PasswordResetToken{}).Error; err != nil {
		log.Printf("Failed to clean expired password reset tokens: %v", err)
	}
	if err := db.Where("expires_at < ?", now).Delete(&database.LoginRelay{}).Error; err != nil {
		log.Printf("Failed to clean expired login relays: %v", err)
	}
	if err := db.Where("expires_at < ? OR used = ?", now, true).Delete(&database.VerificationCode{}).Error; err != nil {
		log.Printf("Failed to clean expired verification codes: %v", err)
	}
	if err := db.Where("expires_at < ? OR used = ?", now, true).Delete(&database.AuthorizationCode{}).Error; err != nil {
		log.Printf("Failed to clean expired authorization codes: %v", err)
	}
	if err := db.Where("expires_at < ?", now).Delete(&database.TempSocialLogin{}).Error; err != nil {
		log.Printf("Failed to clean expired temp social logins: %v", err)
	}
	if err := db.Where("expires_at < ? OR (is_revoked = ? AND created_at < ?)", now, true, now.Add(-24*time.Hour)).Delete(&database.RefreshToken{}).Error; err != nil {
		log.Printf("Failed to clean expired refresh tokens: %v", err)
	}

	if s.agentService != nil {
		s.agentService.CleanupExpiredAgentRecords()
	}
}
