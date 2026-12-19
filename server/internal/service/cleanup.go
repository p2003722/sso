package service

import (
	"log"
	"time"

	"sso-server/internal/database"

	"gorm.io/gorm"
)

// CleanupService 负责周期性清理任务：过期会话、注销账号的到期物理删除、过期重置令牌。
// 从 main.go 下沉至此，使其可被单元测试覆盖。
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
		}
		for _, rel := range related {
			if err := tx.Where(rel.cond, u.ID).Delete(rel.model).Error; err != nil {
				return err
			}
		}
		return tx.Delete(u).Error
	})
}

// PurgeExpiredCancelledUsers 删除所有 deletion_scheduled_at 已到期的注销账号。
// 返回成功删除的数量；单个用户失败只记录日志，不中断整体清理。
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

// Run 执行一轮完整清理（会话 + 注销账号 + 过期重置令牌）。
func (s *CleanupService) Run() {
	if s.sessionService != nil {
		if err := s.sessionService.CleanExpiredSessions(); err != nil {
			log.Printf("Failed to clean expired sessions: %v", err)
		}
	}
	s.PurgeExpiredCancelledUsers()
	// Clean up expired / used password reset tokens
	if err := s.db.Where("expires_at < ? OR used = ?", time.Now(), true).Delete(&database.PasswordResetToken{}).Error; err != nil {
		log.Printf("Failed to clean expired password reset tokens: %v", err)
	}
	// 清理过期的跨端链接授权记录
	if err := s.db.Where("expires_at < ?", time.Now()).Delete(&database.LoginRelay{}).Error; err != nil {
		log.Printf("Failed to clean expired login relays: %v", err)
	}
	// 过期设备码与 Agent 委托记录
	if s.agentService != nil {
		s.agentService.CleanupExpiredAgentRecords()
	}
}
