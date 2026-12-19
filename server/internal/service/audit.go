package service

import (
	"encoding/json"
	"strings"

	"sso-server/internal/database"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// AuditService handles audit log recording.
type AuditService struct {
	db        *gorm.DB
	ipService *IPService
}

// NewAuditService creates a new AuditService.
func NewAuditService(db *gorm.DB, ipService *IPService) *AuditService {
	return &AuditService{
		db:        db,
		ipService: ipService,
	}
}

// LogAudit records an audit log entry with PII masking.
func (s *AuditService) LogAudit(userID, action, ip, userAgent string, metadata map[string]interface{}) {
	// Mask sensitive PII fields in metadata
	maskedMeta := make(map[string]interface{})
	for k, v := range metadata {
		switch k {
		case "email", "old_email", "new_email":
			if str, ok := v.(string); ok {
				maskedMeta[k] = auditMaskEmail(str)
			} else {
				maskedMeta[k] = v
			}
		case "phone", "old_phone", "new_phone":
			if str, ok := v.(string); ok {
				maskedMeta[k] = auditMaskPhone(str)
			} else {
				maskedMeta[k] = v
			}
		default:
			maskedMeta[k] = v
		}
	}

	metaJSON, _ := json.Marshal(maskedMeta)
	var location string
	if s.ipService != nil {
		location = s.ipService.Lookup(ip)
	}
	log := database.AuditLog{
		ID:        uuid.New().String(),
		UserID:    userID,
		Action:    action,
		IPAddress: ip,
		Location:  location,
		UserAgent: userAgent,
		Metadata:  string(metaJSON),
	}
	s.db.Create(&log)
}

// auditMaskEmail masks an email for audit logging, showing only the first 2 characters and domain.
func auditMaskEmail(email string) string {
	parts := strings.Split(email, "@")
	if len(parts) != 2 {
		return "***"
	}
	name := parts[0]
	if len(name) <= 2 {
		if len(name) > 0 {
			return name[:1] + "***@" + parts[1]
		}
		return "***@" + parts[1]
	}
	return name[:2] + "***@" + parts[1]
}

// auditMaskPhone masks a phone number for audit logging, showing only the first 3 and last 4 digits.
func auditMaskPhone(phone string) string {
	if len(phone) < 7 {
		return "***"
	}
	return phone[:3] + "****" + phone[len(phone)-4:]
}
